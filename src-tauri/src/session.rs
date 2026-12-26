use crate::hosts::Host;
use crate::storage::open_regular;
use portable_pty::{Child, CommandBuilder, MasterPty, PtySize, native_pty_system};
use std::collections::HashMap;
use std::fs::OpenOptions;
use std::io::{self, Read, Write};
use std::path::{Path, PathBuf};
use std::sync::{Arc, Condvar, Mutex, MutexGuard, mpsc};
use std::thread;
use std::time::Duration;
use uuid::Uuid;

const MAX_SESSIONS: usize = 16;
const OUTPUT_WINDOW: usize = 128 * 1024;
const CHUNK: usize = 16 * 1024;
const MAX_INPUT: usize = 64 * 1024;

fn lock<T>(mutex: &Mutex<T>) -> MutexGuard<'_, T> {
    mutex.lock().unwrap_or_else(|e| e.into_inner())
}

fn terminal_size(cols: u16, rows: u16) -> Result<PtySize, String> {
    if !(1..=1000).contains(&cols) || !(1..=1000).contains(&rows) {
        return Err("终端行列数须在 1 至 1000 之间。".into());
    }
    Ok(PtySize {
        rows,
        cols,
        pixel_width: 0,
        pixel_height: 0,
    })
}

#[cfg(unix)]
fn ssh_executable() -> Result<PathBuf, String> {
    Ok(PathBuf::from("/usr/bin/ssh"))
}

#[cfg(windows)]
fn ssh_executable() -> Result<PathBuf, String> {
    use std::ffi::OsString;
    use std::os::windows::ffi::OsStringExt;
    use windows_sys::Win32::System::LibraryLoader::{
        LOAD_LIBRARY_SEARCH_DEFAULT_DIRS, SetDefaultDllDirectories,
    };
    use windows_sys::Win32::System::SystemInformation::GetSystemDirectoryW;

    // ConPTY may load an optional DLL by name. Exclude PATH and the working
    // directory from the process DLL search order.
    if unsafe { SetDefaultDllDirectories(LOAD_LIBRARY_SEARCH_DEFAULT_DIRS) } == 0 {
        return Err(format!(
            "无法设置系统 DLL 搜索路径：{}",
            io::Error::last_os_error()
        ));
    }
    let mut buffer = vec![0u16; 32768];
    // GetSystemDirectoryW writes at most buffer.len() wide characters.
    let len = unsafe { GetSystemDirectoryW(buffer.as_mut_ptr(), buffer.len() as u32) } as usize;
    if len == 0 || len >= buffer.len() {
        return Err("无法读取 Windows 系统目录。".into());
    }
    Ok(PathBuf::from(OsString::from_wide(&buffer[..len]))
        .join("OpenSSH")
        .join("ssh.exe"))
}

// The directory was created and secured by HostStore::open. Pre-create the
// trust file, so an unwritable store fails before opening a network connection.
fn prepare_known_hosts(dir: &Path) -> Result<(), String> {
    let file = open_regular(
        &dir.join("known_hosts"),
        OpenOptions::new().read(true).append(true).create(true),
    )
    .map_err(|e| format!("无法打开主机指纹文件：{e}"))?;
    #[cfg(unix)]
    {
        use std::os::unix::fs::PermissionsExt;
        file.set_permissions(std::fs::Permissions::from_mode(0o600))
            .map_err(|e| e.to_string())?;
    }
    drop(file);
    Ok(())
}

fn ssh_command(host: &Host, dir: &Path, executable: &Path) -> CommandBuilder {
    let mut cmd = CommandBuilder::new(executable);
    // Relative known_hosts is resolved by OpenSSH against this private cwd.
    // The app directory itself is never interpolated into SSH configuration.
    cmd.cwd(dir);
    cmd.env("TERM", "xterm-256color");
    cmd.env("SSH_ASKPASS_REQUIRE", "never");
    cmd.env_remove("SSH_ASKPASS");
    #[cfg(unix)]
    cmd.umask(Some(0o077));
    cmd.args(["-F", "none", "-tt", "-e", "none", "-a", "-x"]);
    for setting in [
        "StrictHostKeyChecking=ask",
        "UserKnownHostsFile=known_hosts",
        "GlobalKnownHostsFile=none",
        "HashKnownHosts=yes",
        "UpdateHostKeys=no",
        "VerifyHostKeyDNS=no",
        "HostKeyAlgorithms=-ssh-rsa*",
        // The older option name also works with Windows inbox OpenSSH clients.
        "PubkeyAcceptedKeyTypes=-ssh-rsa*",
        "ClearAllForwardings=yes",
        "PermitLocalCommand=no",
        "ConnectTimeout=12",
        "ServerAliveInterval=30",
        "ServerAliveCountMax=3",
    ] {
        cmd.args(["-o", setting]);
    }
    if let Some(key) = &host.identity_file {
        // Avoid offering default identity files if the selected key disappears
        // between profile validation and the child's file access.
        cmd.args([
            "-o",
            "IdentityFile=none",
            "-o",
            "IdentitiesOnly=yes",
            "-i",
            key,
        ]);
    }
    cmd.args([
        "-p",
        &host.port.to_string(),
        "-l",
        &host.username,
        "--",
        &host.address,
    ]);
    cmd
}

#[derive(Default)]
struct OutputState {
    pending: usize,
    closed: bool,
}

#[derive(Default)]
struct OutputWindow {
    state: Mutex<OutputState>,
    changed: Condvar,
}

impl OutputWindow {
    fn reserve(&self, len: usize) -> bool {
        let mut state = self
            .changed
            .wait_while(lock(&self.state), |s| {
                !s.closed && s.pending > OUTPUT_WINDOW - len
            })
            .unwrap_or_else(|e| e.into_inner());
        if state.closed {
            return false;
        }
        state.pending += len;
        true
    }

    fn ack(&self, bytes: usize) -> Result<(), String> {
        let mut state = lock(&self.state);
        state.pending = state
            .pending
            .checked_sub(bytes)
            .ok_or("无效的终端输出确认。")?;
        self.changed.notify_one();
        Ok(())
    }

    fn cancel(&self) {
        lock(&self.state).closed = true;
        self.changed.notify_all();
    }
}

struct Session {
    master: Mutex<Option<Box<dyn MasterPty + Send>>>,
    writer: Mutex<Option<Box<dyn Write + Send>>>,
    window: OutputWindow,
    stop: mpsc::SyncSender<()>,
}

impl Session {
    fn stop(&self) {
        self.window.cancel();
        let _ = self.stop.try_send(());
    }

    fn release_pty(&self) {
        // Closing input also wakes a ConPTY waiting for its initial cursor
        // report if the window was closed before xterm could answer. When a
        // write is in flight, closing the console releases the pipe instead.
        if let Ok(mut writer) = self.writer.try_lock() {
            writer.take();
        }
        drop(lock(&self.master).take());
    }

    fn read_output(&self, mut reader: Box<dyn Read + Send>, on_output: impl Fn(Vec<u8>) -> bool) {
        let mut buffer = [0; CHUNK];
        loop {
            let count = match reader.read(&mut buffer) {
                Ok(0) => break,
                Ok(n) => n,
                Err(e) if e.kind() == io::ErrorKind::Interrupted => continue,
                Err(_) => break,
            };
            // After cancellation keep draining the OS pipe until EOF; closing a
            // Windows pseudo console can otherwise block on its final output.
            if self.window.reserve(count) && !on_output(buffer[..count].to_vec()) {
                self.stop();
            }
        }
    }
}

// One thread owns and reaps each child. Serializing signal delivery and wait
// avoids signalling a recycled Unix PID when close races with a natural exit.
struct OwnedChild(Option<Box<dyn Child + Send + Sync>>);

impl OwnedChild {
    fn finish(mut self, stop: mpsc::Receiver<()>) -> Option<u32> {
        let child = self.0.as_mut()?;
        loop {
            match child.try_wait() {
                Ok(Some(status)) => {
                    self.0 = None;
                    return Some(status.exit_code());
                }
                Ok(None) => {}
                Err(_) => return None,
            }
            match stop.recv_timeout(Duration::from_millis(150)) {
                Err(mpsc::RecvTimeoutError::Timeout) => continue,
                _ => return None, // Drop terminates and reaps the child.
            }
        }
    }
}

impl Drop for OwnedChild {
    fn drop(&mut self) {
        if let Some(mut child) = self.0.take() {
            let _ = child.kill();
            let _ = child.wait();
        }
    }
}

#[derive(Default)]
struct Registry {
    items: Mutex<HashMap<String, Arc<Session>>>,
    finished: Condvar,
}

#[derive(Default)]
pub struct Sessions {
    registry: Arc<Registry>,
}

impl Sessions {
    #[allow(clippy::too_many_arguments)]
    pub fn start(
        &self,
        id: &str,
        host: &Host,
        data_dir: &Path,
        cols: u16,
        rows: u16,
        on_output: impl Fn(Vec<u8>) -> bool + Send + 'static,
        on_exit: impl FnOnce(Option<u32>) + Send + 'static,
    ) -> Result<(), String> {
        Uuid::parse_str(id).map_err(|_| "会话标识无效。")?;
        let size = terminal_size(cols, rows)?;
        let executable = ssh_executable()?;
        if !executable.is_file() {
            return Err(
                "找不到系统 OpenSSH 客户端。Windows 可在“可选功能”中安装 OpenSSH 客户端。".into(),
            );
        }
        prepare_known_hosts(data_dir)?;
        let command = ssh_command(host, data_dir, &executable);
        let mut items = lock(&self.registry.items);
        if items.len() >= MAX_SESSIONS {
            return Err(format!("最多同时打开 {MAX_SESSIONS} 个终端。"));
        }
        if items.contains_key(id) {
            return Err("此会话已经存在。".into());
        }
        let pair = native_pty_system()
            .openpty(size)
            .map_err(|e| format!("无法打开系统终端：{e}"))?;
        let reader = pair.master.try_clone_reader().map_err(|e| e.to_string())?;
        let writer = pair.master.take_writer().map_err(|e| e.to_string())?;
        let child = OwnedChild(Some(
            pair.slave
                .spawn_command(command)
                .map_err(|e| format!("无法启动 SSH：{e}"))?,
        ));
        drop(pair.slave);
        let (stop, stop_rx) = mpsc::sync_channel(1);
        let session = Arc::new(Session {
            master: Mutex::new(Some(pair.master)),
            writer: Mutex::new(Some(writer)),
            window: OutputWindow::default(),
            stop,
        });

        let output_session = Arc::clone(&session);
        let output = thread::Builder::new()
            .name("ssh-output".into())
            .spawn(move || {
                output_session.read_output(reader, on_output);
            })
            .map_err(|e| format!("无法启动终端输出：{e}"))?;

        let registry = Arc::clone(&self.registry);
        let tracked = Arc::clone(&session);
        let key = id.to_owned();
        if let Err(e) = thread::Builder::new()
            .name("ssh-process".into())
            .spawn(move || {
                let status = child.finish(stop_rx);
                // Close the ConPTY to make its reader reach EOF. Drain the last
                // bytes before emitting exit, including a failed login's reason.
                tracked.release_pty();
                let _ = output.join();
                lock(&registry.items).remove(&key);
                registry.finished.notify_all();
                on_exit(status);
            })
        {
            session.stop();
            session.release_pty();
            return Err(format!("无法启动会话监控：{e}"));
        }
        items.insert(id.to_owned(), session);
        Ok(())
    }

    fn find(&self, id: &str) -> Result<Arc<Session>, String> {
        lock(&self.registry.items)
            .get(id)
            .cloned()
            .ok_or_else(|| "会话已结束。".into())
    }

    pub fn write(&self, id: &str, data: &[u8]) -> Result<(), String> {
        if data.len() > MAX_INPUT {
            return Err("单次终端输入最多为 64 KiB。".into());
        }
        let session = self.find(id)?;
        lock(&session.writer)
            .as_mut()
            .ok_or("会话已结束。")?
            .write_all(data)
            .map_err(|e| format!("终端输入失败：{e}"))
    }

    pub fn resize(&self, id: &str, cols: u16, rows: u16) -> Result<(), String> {
        let size = terminal_size(cols, rows)?;
        let session = self.find(id)?;
        lock(&session.master)
            .as_ref()
            .ok_or("会话已结束。")?
            .resize(size)
            .map_err(|e| e.to_string())
    }

    pub fn ack(&self, id: &str, bytes: usize) -> Result<(), String> {
        // A final render acknowledgement can arrive after process exit.
        if let Ok(session) = self.find(id) {
            session.window.ack(bytes)?;
        }
        Ok(())
    }

    pub fn close(&self, id: &str) -> Result<(), String> {
        if let Ok(session) = self.find(id) {
            session.stop();
        }
        Ok(())
    }

    pub fn close_all(&self) {
        let items = lock(&self.registry.items);
        for session in items.values() {
            session.stop();
        }
        // Give SSH processes time to terminate before the app drops its runtime.
        drop(
            self.registry
                .finished
                .wait_timeout_while(items, Duration::from_secs(3), |m| !m.is_empty()),
        );
    }
}

impl Drop for Sessions {
    fn drop(&mut self) {
        self.close_all();
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::ffi::OsString;

    #[cfg(unix)]
    #[test]
    fn refuses_linked_trust_file_before_starting_ssh() {
        use std::os::unix::fs::{PermissionsExt, symlink};
        let data = tempfile::tempdir().unwrap();
        let other = tempfile::NamedTempFile::new().unwrap();
        other
            .as_file()
            .set_permissions(std::fs::Permissions::from_mode(0o644))
            .unwrap();
        let mode = other.as_file().metadata().unwrap().permissions().mode();
        symlink(other.path(), data.path().join("known_hosts")).unwrap();
        assert!(prepare_known_hosts(data.path()).is_err());
        assert_eq!(
            other.as_file().metadata().unwrap().permissions().mode(),
            mode
        );
    }

    #[test]
    fn ssh_uses_isolated_trust_and_separate_arguments() {
        let host = Host {
            badge: Default::default(),
            id: Uuid::new_v4().to_string(),
            name: "staging".into(),
            address: "::1".into(),
            username: "user@domain".into(),
            port: 2222,
            identity_file: Some("/path with spaces/id_ed25519".into()),
            group: None,
            favorite: false,
        };
        let command = ssh_command(&host, Path::new("/app data/%h"), Path::new("ssh"));
        let args = command.get_argv();
        for setting in [
            "StrictHostKeyChecking=ask",
            "UserKnownHostsFile=known_hosts",
            "HostKeyAlgorithms=-ssh-rsa*",
            "PubkeyAcceptedKeyTypes=-ssh-rsa*",
            "ClearAllForwardings=yes",
        ] {
            assert!(
                args.windows(2)
                    .any(|p| p == [OsString::from("-o"), setting.into()])
            );
        }
        assert!(
            args.windows(2)
                .any(|p| p == [OsString::from("-F"), "none".into()])
        );
        assert!(
            args.windows(2)
                .any(|p| p == [OsString::from("-i"), "/path with spaces/id_ed25519".into()])
        );
        assert!(args.ends_with(&["-l".into(), "user@domain".into(), "--".into(), "::1".into()]));
    }

    #[test]
    fn cancelling_session_releases_blocked_output() {
        let window = Arc::new(OutputWindow::default());
        assert!(window.reserve(OUTPUT_WINDOW));
        assert!(window.ack(OUTPUT_WINDOW + 1).is_err());
        let waiting = Arc::clone(&window);
        let handle = thread::spawn(move || waiting.reserve(1));
        window.cancel();
        assert!(!handle.join().unwrap());
    }

    #[test]
    fn confirming_output_allows_more_data() {
        let window = Arc::new(OutputWindow::default());
        assert!(window.reserve(OUTPUT_WINDOW));
        let waiting = Arc::clone(&window);
        let handle = thread::spawn(move || waiting.reserve(CHUNK));
        window.ack(CHUNK).unwrap();
        assert!(handle.join().unwrap());
    }
}
