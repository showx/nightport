#[cfg(any(mobile, test))]
mod mobile_keys;

use crate::storage::{open_regular, private_dir, write_atomic};
use serde::{Deserialize, Serialize};
use std::collections::HashSet;
use std::fs::{self, File, OpenOptions};
use std::io::{ErrorKind, Read};
use std::net::Ipv6Addr;
use std::path::{Path, PathBuf};
use uuid::Uuid;

const MAX_FILE_BYTES: u64 = 8 * 1024 * 1024;
const MISSING_HOST: &str = "这台主机已被删除，请刷新列表。";

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct Host {
    #[serde(default)]
    pub badge: Badge,
    pub id: String,
    pub name: String,
    pub address: String,
    pub username: String,
    pub port: u16,
    pub identity_file: Option<String>,
    pub group: Option<String>,
    #[serde(default)]
    pub favorite: bool,
}

#[derive(Clone, Debug, Deserialize)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct HostInput {
    #[serde(default)]
    pub badge: Badge,
    pub name: String,
    pub address: String,
    pub username: String,
    pub port: u16,
    pub identity_file: Option<String>,
    pub group: Option<String>,
}

#[derive(Clone, Copy, Debug, Default, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
pub enum Badge {
    #[default]
    Servers,
    Terminal,
    Cloud,
    Database,
    Layers,
    Globe,
}

fn clean_address(value: &str) -> Result<&str, String> {
    let unbracketed = value.strip_prefix('[').and_then(|s| s.strip_suffix(']'));
    let host = unbracketed.unwrap_or(value);
    if host.contains(':') {
        let (ip, scope) = host
            .split_once('%')
            .map_or((host, None), |(ip, s)| (ip, Some(s)));
        let valid_scope = scope.is_none_or(|s| {
            !s.is_empty()
                && s.len() <= 64
                && s.bytes()
                    .all(|c| c.is_ascii_alphanumeric() || b"._-".contains(&c))
        });
        if ip.parse::<Ipv6Addr>().is_ok() && valid_scope {
            return Ok(host);
        }
    } else if unbracketed.is_none() {
        let dns = host.strip_suffix('.').unwrap_or(host);
        let valid = dns.len() <= 253
            && dns.split('.').all(|label| {
                !label.is_empty()
                    && label.len() <= 63
                    && !label.starts_with('-')
                    && !label.ends_with('-')
                    && label
                        .bytes()
                        .all(|c| c.is_ascii_alphanumeric() || b"-_".contains(&c))
            });
        if valid {
            return Ok(host);
        }
    }
    Err("地址须为主机名、IPv4 或 IPv6 地址。".into())
}

impl Host {
    fn normalize(&mut self) -> Result<(), String> {
        if self.name.trim().is_empty()
            || self.name.chars().count() > 128
            || self.name.chars().any(char::is_control)
        {
            return Err("主机名称须为 1–128 个可显示字符。".into());
        }
        self.name = self.name.trim().to_owned();
        if let Some(group) = &self.group {
            if group.chars().any(char::is_control) || group.trim().chars().count() > 64 {
                return Err("分组名称最多可包含 64 个可显示字符。".into());
            }
            let group = group.trim();
            self.group = (!group.is_empty()).then(|| group.to_owned());
        }
        self.address = clean_address(&self.address)?.to_owned();
        if self.username.is_empty()
            || self.username.len() > 255
            || self.username.starts_with('-')
            || !self
                .username
                .chars()
                .all(|c| c.is_alphanumeric() || "._-@\\$".contains(c))
        {
            return Err("请输入有效的 SSH 登录用户名。".into());
        }
        if self.port == 0 {
            return Err("端口范围为 1–65535。".into());
        }
        if let Some(key) = &self.identity_file {
            let path = Path::new(key);
            let valid_location = if cfg!(target_os = "ios") {
                path.parent() == Some(Path::new("keys"))
            } else {
                path.is_absolute()
            };
            if !valid_location
                || key.chars().any(char::is_control)
                || key.contains('%')
                || key.contains("${")
            {
                return Err(
                    "私钥须使用绝对路径，路径中不能含有控制字符或 OpenSSH 展开标记。".into(),
                );
            }
            #[cfg(windows)]
            if !matches!(path.components().next(), Some(std::path::Component::Prefix(p)) if matches!(p.kind(), std::path::Prefix::Disk(_)))
            {
                return Err("请选择本机磁盘上的私钥文件。".into());
            }
        }
        Ok(())
    }

    fn check_key_exists(&self, data_dir: &Path) -> Result<(), String> {
        if let Some(key) = &self.identity_file
            && !fs::metadata(data_dir.join(key)).is_ok_and(|m| m.is_file())
        {
            return Err("无法访问所选私钥文件，请检查路径。".into());
        }
        Ok(())
    }
}

pub struct HostStore {
    dir: PathBuf,
}

impl HostStore {
    /// `dir` is the application's own per-user data directory.
    pub fn open(dir: &Path) -> Result<Self, String> {
        private_dir(dir).map_err(|e| format!("无法打开主机配置目录：{e}"))?;
        Ok(Self { dir: dir.into() })
    }

    // Keep a separate lock file: renaming hosts.json replaces its inode.
    fn lock(&self) -> Result<File, String> {
        let file = open_regular(
            &self.dir.join("hosts.lock"),
            OpenOptions::new().create(true).read(true).write(true),
        )
        .map_err(|e| format!("无法打开主机配置锁：{e}"))?;
        file.lock().map_err(|e| format!("主机配置无法加锁：{e}"))?;
        Ok(file)
    }

    fn read(&self) -> Result<Vec<Host>, String> {
        let file = match open_regular(&self.dir.join("hosts.json"), OpenOptions::new().read(true)) {
            Ok(file) => file,
            Err(e) if e.kind() == ErrorKind::NotFound => return Ok(Vec::new()),
            Err(e) => return Err(format!("无法读取主机配置：{e}")),
        };
        let mut bytes = Vec::new();
        file.take(MAX_FILE_BYTES + 1)
            .read_to_end(&mut bytes)
            .map_err(|e| e.to_string())?;
        if bytes.len() as u64 > MAX_FILE_BYTES {
            return Err("主机配置超过 8 MiB。".into());
        }
        let mut hosts: Vec<Host> =
            serde_json::from_slice(&bytes).map_err(|e| format!("主机配置格式错误：{e}"))?;
        let mut ids = HashSet::new();
        for host in &mut hosts {
            host.normalize()?;
            #[cfg(mobile)]
            self.validate_imported_path(host.identity_file.as_deref())?;
            if Uuid::parse_str(&host.id).is_err() || !ids.insert(host.id.as_str()) {
                return Err("主机配置包含无效或重复的主机标识。".into());
            }
        }
        Ok(hosts)
    }

    fn write(&self, hosts: &[Host]) -> Result<(), String> {
        let bytes = serde_json::to_vec_pretty(hosts).map_err(|e| e.to_string())?;
        if bytes.len() as u64 > MAX_FILE_BYTES {
            return Err("主机配置超过 8 MiB。".into());
        }
        write_atomic(&self.dir, "hosts.json", &bytes).map_err(|e| format!("无法保存主机配置：{e}"))
    }

    pub fn list(&self) -> Result<Vec<Host>, String> {
        let _lock = self.lock()?;
        self.read()
    }

    pub fn profile(&self, id: &str) -> Result<Host, String> {
        self.list()?
            .into_iter()
            .find(|h| h.id == id)
            .ok_or_else(|| MISSING_HOST.to_owned())
    }

    pub fn get(&self, id: &str) -> Result<Host, String> {
        let host = self.profile(id)?;
        host.check_key_exists(&self.dir)?;
        Ok(host)
    }

    #[cfg(any(desktop, test))]
    pub fn upsert(&self, id: Option<&str>, input: HostInput) -> Result<Host, String> {
        let _lock = self.lock()?;
        self.upsert_locked(id, input, self.read()?)
    }

    fn upsert_locked(
        &self,
        id: Option<&str>,
        input: HostInput,
        mut hosts: Vec<Host>,
    ) -> Result<Host, String> {
        let mut host = Host {
            badge: input.badge,
            id: id
                .map(str::to_owned)
                .unwrap_or_else(|| Uuid::new_v4().to_string()),
            name: input.name,
            address: input.address,
            username: input.username,
            port: input.port,
            identity_file: input.identity_file.filter(|s| !s.is_empty()),
            group: input.group,
            favorite: false,
        };
        host.normalize()?;
        host.check_key_exists(&self.dir)?;
        if let Some(id) = id {
            let existing = hosts.iter_mut().find(|h| h.id == id).ok_or(MISSING_HOST)?;
            host.favorite = existing.favorite;
            *existing = host.clone();
        } else {
            if let Some(existing) = hosts.iter().find(|h| {
                h.name == host.name
                    && h.badge == host.badge
                    && h.address == host.address
                    && h.port == host.port
                    && h.username == host.username
                    && h.identity_file == host.identity_file
                    && h.group == host.group
            }) {
                return Ok(existing.clone());
            }
            hosts.push(host.clone());
        }
        self.write(&hosts)?;
        Ok(host)
    }

    pub fn set_favorite(&self, id: &str, favorite: bool) -> Result<(), String> {
        let _lock = self.lock()?;
        let mut hosts = self.read()?;
        let host = hosts.iter_mut().find(|h| h.id == id).ok_or(MISSING_HOST)?;
        if host.favorite != favorite {
            host.favorite = favorite;
            self.write(&hosts)?;
        }
        Ok(())
    }

    pub fn delete(&self, id: &str) -> Result<(), String> {
        let _lock = self.lock()?;
        let mut hosts = self.read()?;
        if let Some(index) = hosts.iter().position(|h| h.id == id) {
            hosts.remove(index);
            self.write(&hosts)?;
        }
        #[cfg(any(mobile, test))]
        self.prune_imported_keys(&hosts)?;
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use tempfile::tempdir;

    pub(super) fn input(name: &str) -> HostInput {
        HostInput {
            badge: Badge::default(),
            name: name.into(),
            username: "test".into(),
            address: "[::1]".into(),
            port: 2222,
            identity_file: None,
            group: None,
        }
    }

    #[test]
    fn crud_and_retries_survive_reopening() {
        let dir = tempdir().unwrap();
        let store = HostStore::open(dir.path()).unwrap();
        let host = store.upsert(None, input("开发机")).unwrap();
        assert_eq!(host.address, "::1");
        assert_eq!(store.upsert(None, input("开发机")).unwrap(), host);
        let store = HostStore::open(dir.path()).unwrap();
        assert_eq!(store.get(&host.id).unwrap(), host);
        store.upsert(Some(&host.id), input("已修改")).unwrap();
        assert_eq!(store.list().unwrap()[0].name, "已修改");
        store.delete(&host.id).unwrap();
        store.delete(&host.id).unwrap();
        assert!(store.upsert(Some(&host.id), input("已删除")).is_err());
        assert!(store.list().unwrap().is_empty());
    }

    #[test]
    fn legacy_hosts_can_be_grouped_and_favorited() {
        let dir = tempdir().unwrap();
        let id = Uuid::new_v4().to_string();
        let legacy = serde_json::json!([{
            "id": id, "name": "旧主机", "address": "::1", "port": 2222,
            "username": "test", "identityFile": null
        }]);
        fs::write(dir.path().join("hosts.json"), legacy.to_string()).unwrap();
        let store = HostStore::open(dir.path()).unwrap();
        let host = store.profile(&id).unwrap();
        assert_eq!(host.group, None);
        assert_eq!(host.badge, Badge::Servers);
        assert!(!host.favorite);
        store.set_favorite(&id, true).unwrap();
        store.set_favorite(&id, true).unwrap();
        let mut updated = input("已归类");
        updated.group = Some("  生产环境  ".into());
        updated.badge = Badge::Cloud;
        let saved = store.upsert(Some(&id), updated.clone()).unwrap();
        assert_eq!(saved.group.as_deref(), Some("生产环境"));
        assert!(saved.favorite);
        assert_eq!(saved.badge, Badge::Cloud);
        assert_eq!(store.upsert(None, updated).unwrap(), saved);
        assert_eq!(
            HostStore::open(dir.path()).unwrap().get(&id).unwrap(),
            saved
        );
        store.set_favorite(&id, false).unwrap();
        assert!(!store.profile(&id).unwrap().favorite);
        store.delete(&id).unwrap();
        assert!(store.set_favorite(&id, true).is_err());
    }

    #[test]
    fn validates_groups_and_treats_blank_as_ungrouped() {
        let dir = tempdir().unwrap();
        let store = HostStore::open(dir.path()).unwrap();
        let mut item = input("测试");
        item.group = Some("环境".repeat(32));
        let host = store.upsert(None, item.clone()).unwrap();
        for invalid in ["环".repeat(65), "开发\n测试".into()] {
            item.group = Some(invalid);
            assert!(store.upsert(Some(&host.id), item.clone()).is_err());
            assert_eq!(store.profile(&host.id).unwrap(), host);
        }
        item.group = Some("  ".into());
        assert_eq!(store.upsert(Some(&host.id), item).unwrap().group, None);
    }

    #[test]
    fn rejects_invalid_addresses_and_credentials() {
        let dir = tempdir().unwrap();
        let store = HostStore::open(dir.path()).unwrap();
        for address in [
            "-V",
            "a\nb",
            "ssh://example.org",
            "foo..bar",
            "[host]",
            "host:22",
        ] {
            let mut item = input("test");
            item.address = address.into();
            assert!(store.upsert(None, item).is_err());
        }
        for username in ["-v", "user name", "bad\nname"] {
            let mut item = input("test");
            item.username = username.into();
            assert!(store.upsert(None, item).is_err());
        }
        let mut item = input("test");
        item.identity_file = Some("relative/key".into());
        assert!(store.upsert(None, item).is_err());
    }

    #[cfg(desktop)]
    #[test]
    fn unavailable_key_can_still_be_edited() {
        let dir = tempdir().unwrap();
        let key = tempfile::NamedTempFile::new_in(dir.path()).unwrap();
        let store = HostStore::open(dir.path()).unwrap();
        let mut item = input("test");
        item.identity_file = Some(key.path().to_str().unwrap().into());
        let host = store.upsert(None, item).unwrap();
        drop(key);
        assert!(store.get(&host.id).is_err());
        assert_eq!(store.list().unwrap(), vec![host.clone()]);
        store.set_favorite(&host.id, true).unwrap();
        assert!(store.profile(&host.id).unwrap().favorite);
        store.upsert(Some(&host.id), input("test")).unwrap();
        assert!(store.get(&host.id).is_ok());
    }

    #[test]
    fn corrupt_data_is_preserved() {
        let dir = tempdir().unwrap();
        let path = dir.path().join("hosts.json");
        fs::write(&path, "invalid json").unwrap();
        let store = HostStore::open(dir.path()).unwrap();
        assert!(store.upsert(None, input("test")).is_err());
        assert_eq!(fs::read_to_string(path).unwrap(), "invalid json");
    }

    #[cfg(unix)]
    #[test]
    fn refuses_linked_host_database_and_lock() {
        use std::os::unix::fs::symlink;
        let other = tempfile::NamedTempFile::new().unwrap();
        fs::write(other.path(), "[]").unwrap();
        for name in ["hosts.json", "hosts.lock"] {
            let dir = tempdir().unwrap();
            let store = HostStore::open(dir.path()).unwrap();
            let path = dir.path().join(name);
            symlink(other.path(), &path).unwrap();
            assert!(store.upsert(None, input("开发机")).is_err());
            assert!(path.is_symlink());
            assert_eq!(fs::read_to_string(other.path()).unwrap(), "[]");
        }
    }

    #[test]
    fn separate_instances_do_not_lose_concurrent_writes() {
        let dir = tempdir().unwrap();
        std::thread::scope(|s| {
            for n in 0..8 {
                let store = HostStore::open(dir.path()).unwrap();
                s.spawn(move || store.upsert(None, input(&n.to_string())).unwrap());
            }
        });
        let store = HostStore::open(dir.path()).unwrap();
        assert_eq!(store.list().unwrap().len(), 8);
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            for path in [
                dir.path().to_owned(),
                dir.path().join("hosts.json"),
                dir.path().join("hosts.lock"),
            ] {
                assert_eq!(fs::metadata(path).unwrap().permissions().mode() & 0o077, 0);
            }
        }
    }
}
