use super::{Host, HostInput, HostStore};
use crate::storage::{open_regular, private_dir, write_atomic};
use base64::{
    Engine,
    engine::general_purpose::{STANDARD, URL_SAFE_NO_PAD},
};
use sha2::{Digest, Sha256};
use std::collections::HashSet;
use std::fs::{self, OpenOptions};
use std::io::Read;
use std::path::{Path, PathBuf};
use zeroize::{Zeroize, Zeroizing};

const MAX_KEY: usize = 256 * 1024;

impl HostStore {
    fn key_reference_dir(&self) -> PathBuf {
        // iOS can move the app's data container during an update.
        if cfg!(target_os = "ios") {
            PathBuf::from("keys")
        } else {
            self.dir.join("keys")
        }
    }

    pub(super) fn validate_imported_path(&self, key: Option<&str>) -> Result<(), String> {
        if let Some(key) = key {
            let path = Path::new(key);
            let name = path.file_name().and_then(|s| s.to_str()).unwrap_or("");
            if path.parent() != Some(self.key_reference_dir().as_path())
                || name.len() != 43
                || !name
                    .bytes()
                    .all(|c| c.is_ascii_alphanumeric() || c == b'_' || c == b'-')
            {
                return Err("请选择要导入的私钥文件。".into());
            }
        }
        Ok(())
    }

    pub(crate) fn read_imported_key(dir: &Path, key: &str) -> Result<String, String> {
        let store = HostStore::open(dir)?;
        store.validate_imported_path(Some(key))?;
        private_dir(&dir.join("keys")).map_err(|e| e.to_string())?;
        let path = dir.join(key);
        let file = open_regular(&path, OpenOptions::new().read(true)).map_err(|e| e.to_string())?;
        // Reserve once so growing the buffer cannot leave earlier fragments
        // in freed allocations. Wipe partial reads and validation failures.
        let mut bytes = Zeroizing::new(Vec::with_capacity(MAX_KEY + 1));
        file.take(MAX_KEY as u64 + 1)
            .read_to_end(&mut bytes)
            .map_err(|e| e.to_string())?;
        if bytes.is_empty() || bytes.len() > MAX_KEY {
            return Err("私钥不能为空或超过 256 KiB。".into());
        }
        let digest = URL_SAFE_NO_PAD.encode(Sha256::digest(bytes.as_slice()));
        if path.file_name().and_then(|s| s.to_str()) != Some(digest.as_str()) {
            return Err("已导入的私钥内容发生变化，请重新导入。".into());
        }
        String::from_utf8(std::mem::take(&mut *bytes)).map_err(|e| {
            e.into_bytes().zeroize();
            "私钥文件编码无效。".into()
        })
    }

    fn import_key(&self, encoded: &str) -> Result<String, String> {
        if encoded.len() > MAX_KEY.div_ceil(3) * 4 {
            return Err("私钥文件最大为 256 KiB。".into());
        }
        let mut bytes = Zeroizing::new(Vec::new());
        STANDARD
            .decode_vec(encoded, &mut bytes)
            .map_err(|_| "私钥文件编码无效。")?;
        if bytes.is_empty() || bytes.len() > MAX_KEY {
            return Err("私钥不能为空或超过 256 KiB。".into());
        }

        let dir = self.dir.join("keys");
        private_dir(&dir).map_err(|e| e.to_string())?;
        let filename = URL_SAFE_NO_PAD.encode(Sha256::digest(bytes.as_slice()));
        write_atomic(&dir, &filename, &bytes).map_err(|e| e.to_string())?;
        self.key_reference_dir()
            .join(filename)
            .into_os_string()
            .into_string()
            .map_err(|_| "私钥路径无效。".into())
    }

    // Called with hosts.lock held, after the profile update has reached disk.
    // Re-reading the committed list also handles a retry after a partial save.
    pub(super) fn prune_imported_keys(&self, hosts: &[Host]) -> Result<(), String> {
        let dir = self.dir.join("keys");
        private_dir(&dir).map_err(|e| e.to_string())?;
        let entries = fs::read_dir(&dir).map_err(|e| e.to_string())?;
        let active: HashSet<_> = hosts
            .iter()
            .filter_map(|h| h.identity_file.as_deref().map(|key| self.dir.join(key)))
            .collect();
        for entry in entries {
            let entry = entry.map_err(|e| e.to_string())?;
            let path = entry.path();
            if !active.contains(path.as_path())
                && entry.file_type().map_err(|e| e.to_string())?.is_file()
            {
                fs::remove_file(path).map_err(|e| e.to_string())?;
            }
        }
        Ok(())
    }

    pub fn save_mobile(
        &self,
        id: Option<&str>,
        mut input: HostInput,
        key_data: Option<&str>,
    ) -> Result<Host, String> {
        let _lock = self.lock()?;
        let hosts = self.read()?;
        if let Some(encoded) = key_data {
            input.identity_file = Some(self.import_key(encoded)?);
        } else if let Some(path) = input.identity_file.as_deref() {
            self.validate_imported_path(Some(path))?;
            if !hosts
                .iter()
                .any(|h| Some(h.id.as_str()) == id && h.identity_file.as_deref() == Some(path))
            {
                return Err("所选私钥已更改，请重新选择。".into());
            }
        }
        let result = self.upsert_locked(id, input, hosts);
        self.prune_imported_keys(&self.read()?)?;
        result
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::hosts::tests::input;

    #[cfg(target_os = "ios")]
    #[test]
    fn imported_key_survives_container_relocation() {
        let parent = tempfile::tempdir().unwrap();
        let old_dir = parent.path().join("old-container");
        let store = HostStore::open(&old_dir).unwrap();
        let host = store
            .save_mobile(None, input("one"), Some(&STANDARD.encode("copy")))
            .unwrap();
        let new_dir = parent.path().join("new-container");
        fs::rename(old_dir, &new_dir).unwrap();

        let store = HostStore::open(&new_dir).unwrap();
        let reopened = store.get(&host.id).unwrap();
        assert_eq!(
            HostStore::read_imported_key(&new_dir, reopened.identity_file.as_deref().unwrap())
                .unwrap(),
            "copy"
        );
        store.delete(&host.id).unwrap();
        assert_eq!(fs::read_dir(new_dir.join("keys")).unwrap().count(), 0);
    }

    #[test]
    fn imports_share_a_private_copy_until_the_last_profile_releases_it() {
        let dir = tempfile::tempdir().unwrap();
        let store = HostStore::open(dir.path()).unwrap();
        let encoded = STANDARD.encode(b"test key");
        let first = store
            .save_mobile(None, input("one"), Some(&encoded))
            .unwrap();
        let retry = store
            .save_mobile(None, input("one"), Some(&encoded))
            .unwrap();
        assert_eq!(first, retry);
        let path = dir.path().join(first.identity_file.as_deref().unwrap());
        assert_eq!(fs::read(&path).unwrap(), b"test key");
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            assert_eq!(fs::metadata(&path).unwrap().permissions().mode() & 0o077, 0);
        }
        let second = store
            .save_mobile(None, input("two"), Some(&encoded))
            .unwrap();
        assert_eq!(first.identity_file, second.identity_file);
        let mut keep = input("renamed");
        keep.identity_file = first.identity_file.clone();
        store.save_mobile(Some(&first.id), keep, None).unwrap();
        store.delete(&first.id).unwrap();
        assert!(path.exists());
        store
            .save_mobile(Some(&second.id), input("two"), None)
            .unwrap();
        assert!(!path.exists());
    }

    #[test]
    fn rejects_external_paths_and_discards_imports_after_failed_saves() {
        let dir = tempfile::tempdir().unwrap();
        let store = HostStore::open(dir.path()).unwrap();
        let mut external = input("one");
        external.identity_file = Some(dir.path().join("hosts.lock").display().to_string());
        assert!(store.save_mobile(None, external, None).is_err());
        assert!(
            store
                .save_mobile(None, input(""), Some(&STANDARD.encode(b"unused")))
                .is_err()
        );
        assert_eq!(fs::read_dir(dir.path().join("keys")).unwrap().count(), 0);
    }

    #[test]
    fn verifies_the_imported_copy_before_use_and_allows_reimport() {
        let dir = tempfile::tempdir().unwrap();
        let store = HostStore::open(dir.path()).unwrap();
        let encoded = STANDARD.encode("original");
        let host = store
            .save_mobile(None, input("one"), Some(&encoded))
            .unwrap();
        let key = host.identity_file.unwrap();
        assert_eq!(
            HostStore::read_imported_key(dir.path(), &key).unwrap(),
            "original"
        );
        fs::write(dir.path().join(&key), "changed").unwrap();
        assert!(HostStore::read_imported_key(dir.path(), &key).is_err());
        store
            .save_mobile(Some(&host.id), input("one"), Some(&encoded))
            .unwrap();
        assert_eq!(
            HostStore::read_imported_key(dir.path(), &key).unwrap(),
            "original"
        );
    }

    #[cfg(unix)]
    #[test]
    fn rejects_linked_key_directories_for_import_login_and_cleanup() {
        use std::os::unix::fs::symlink;
        let dir = tempfile::tempdir().unwrap();
        let other = tempfile::tempdir().unwrap();
        let store = HostStore::open(dir.path()).unwrap();
        let encoded = STANDARD.encode("original");
        let host = store
            .save_mobile(None, input("one"), Some(&encoded))
            .unwrap();
        let key = host.identity_file.unwrap();
        let moved = other.path().join("saved");
        fs::rename(dir.path().join("keys"), &moved).unwrap();
        symlink(&moved, dir.path().join("keys")).unwrap();
        assert!(HostStore::read_imported_key(dir.path(), &key).is_err());
        assert!(
            store
                .save_mobile(None, input("two"), Some(&encoded))
                .is_err()
        );
        assert!(store.prune_imported_keys(&[]).is_err());
        assert_eq!(fs::read(dir.path().join(&key)).unwrap(), b"original");
    }
}
