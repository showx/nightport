use std::fs::{DirBuilder, File, OpenOptions};
use std::io::{self, Write};
use std::path::Path;
use tempfile::NamedTempFile;

#[cfg(unix)]
use rustix::fs::OFlags;
#[cfg(unix)]
use std::os::unix::fs::{DirBuilderExt, MetadataExt, OpenOptionsExt, PermissionsExt};
#[cfg(windows)]
use std::os::windows::fs::{MetadataExt, OpenOptionsExt};
#[cfg(windows)]
use windows_sys::Win32::Storage::FileSystem::{
    BY_HANDLE_FILE_INFORMATION, FILE_ATTRIBUTE_REPARSE_POINT, FILE_FLAG_OPEN_REPARSE_POINT,
    GetFileInformationByHandle,
};

#[cfg(target_os = "ios")]
pub fn exclude_directory_from_backup(path: &Path) -> io::Result<()> {
    use objc2_foundation::{NSNumber, NSURL, NSURLIsExcludedFromBackupKey};
    let url =
        NSURL::from_directory_path(path).ok_or_else(|| io::Error::other("无效的数据目录。"))?;
    // Foundation specifies a Boolean NSNumber for NSURLIsExcludedFromBackupKey.
    unsafe {
        url.setResourceValue_forKey_error(
            Some(&NSNumber::numberWithBool(true)),
            NSURLIsExcludedFromBackupKey,
        )
    }
    .map_err(|error| io::Error::other(error.to_string()))
}

/// The parent is the OS-provided per-user location, or an app-private directory.
pub fn private_dir(path: &Path) -> io::Result<()> {
    let mut builder = DirBuilder::new();
    builder.recursive(true);
    #[cfg(unix)]
    builder.mode(0o700);
    builder.create(path)?;
    #[cfg(unix)]
    {
        let dir = OpenOptions::new()
            .read(true)
            .custom_flags((OFlags::NOFOLLOW | OFlags::DIRECTORY).bits() as i32)
            .open(path)?;
        let meta = dir.metadata()?;
        if meta.uid() != rustix::process::geteuid().as_raw() {
            return Err(io::Error::other("配置目录所有者与当前用户不符。"));
        }
        if meta.mode() & 0o7777 != 0o700 {
            dir.set_permissions(std::fs::Permissions::from_mode(0o700))?;
        }
    }
    #[cfg(windows)]
    {
        let meta = std::fs::symlink_metadata(path)?;
        if !meta.is_dir() || meta.file_attributes() & FILE_ATTRIBUTE_REPARSE_POINT != 0 {
            return Err(io::Error::other("配置目录须为本机普通目录。"));
        }
    }
    Ok(())
}

/// Open an app-owned file without following its final path component. Check the
/// opened handle before any data access or permission changes.
pub fn open_regular(path: &Path, options: &mut OpenOptions) -> io::Result<File> {
    options.truncate(false);
    #[cfg(unix)]
    options
        .mode(0o600)
        .custom_flags((OFlags::NOFOLLOW | OFlags::NONBLOCK).bits() as i32);
    #[cfg(windows)]
    options.custom_flags(FILE_FLAG_OPEN_REPARSE_POINT);
    let file = options.open(path)?;
    let meta = file.metadata()?;
    if !meta.is_file() {
        return Err(io::Error::other("配置文件须为普通文件。"));
    }
    #[cfg(unix)]
    if meta.uid() != rustix::process::geteuid().as_raw() || meta.nlink() > 1 {
        return Err(io::Error::other("配置文件须由当前用户拥有且不能有硬链接。"));
    }
    #[cfg(windows)]
    {
        use std::os::windows::io::AsRawHandle;
        let mut info = BY_HANDLE_FILE_INFORMATION::default();
        // The live File owns the handle, and info is writable for the entire call.
        if unsafe { GetFileInformationByHandle(file.as_raw_handle(), &mut info) } == 0 {
            return Err(io::Error::last_os_error());
        }
        if info.dwFileAttributes & FILE_ATTRIBUTE_REPARSE_POINT != 0 || info.nNumberOfLinks > 1 {
            return Err(io::Error::other("配置文件不能是链接或重解析点。"));
        }
    }
    Ok(file)
}

pub fn write_atomic(dir: &Path, filename: &str, bytes: &[u8]) -> io::Result<()> {
    let mut file = NamedTempFile::new_in(dir)?;
    file.write_all(bytes)?;
    file.as_file().sync_all()?;
    file.persist(dir.join(filename))?;
    #[cfg(unix)]
    std::fs::File::open(dir)?.sync_all()?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    #[test]
    fn refuses_hard_links_without_changing_the_other_file() {
        let dir = tempfile::tempdir().unwrap();
        let original = dir.path().join("original");
        fs::write(&original, b"preserve").unwrap();
        let alias = dir.path().join("alias");
        fs::hard_link(&original, &alias).unwrap();
        assert!(open_regular(&alias, OpenOptions::new().read(true).write(true)).is_err());
        assert_eq!(fs::read(original).unwrap(), b"preserve");
    }

    #[cfg(unix)]
    #[test]
    fn refuses_symbolic_links_and_preserves_directory_permissions_on_the_target() {
        use std::os::unix::fs::symlink;
        let dir = tempfile::tempdir().unwrap();
        let target = dir.path().join("target");
        fs::create_dir(&target).unwrap();
        fs::set_permissions(&target, fs::Permissions::from_mode(0o750)).unwrap();
        let alias = dir.path().join("alias");
        symlink(&target, &alias).unwrap();
        assert!(private_dir(&alias).is_err());
        assert_eq!(fs::metadata(&target).unwrap().mode() & 0o777, 0o750);
        private_dir(&target).unwrap();
        assert_eq!(fs::metadata(&target).unwrap().mode() & 0o777, 0o700);

        let link = target.join("settings");
        let absent = dir.path().join("absent");
        symlink(&absent, &link).unwrap();
        assert!(open_regular(&link, OpenOptions::new().write(true).create(true)).is_err());
        assert!(!absent.exists());
        assert!(open_regular(&target, OpenOptions::new().read(true)).is_err());
    }
}
