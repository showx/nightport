use crate::hosts::Host;
use crate::session::Sessions;
#[cfg(any(mobile, feature = "mobile-ssh-test"))]
use crate::session::{LoginPrompt, PromptKind};
use std::fs;
use std::path::Path;
use std::process::{Child, Command, Stdio};
use std::sync::mpsc::{self, Receiver};
use std::thread;
use std::time::{Duration, Instant};
use tempfile::tempdir;
use uuid::Uuid;

const TIMEOUT: Duration = Duration::from_secs(20);

struct Fixture(Child);

impl Drop for Fixture {
    fn drop(&mut self) {
        let _ = self.0.kill();
        let _ = self.0.wait();
    }
}

fn start_fixture(dir: &Path, password: &str) -> (Fixture, u16, String) {
    let python = std::env::var_os("NIGHTPORT_TEST_PYTHON")
        .unwrap_or_else(|| if cfg!(windows) { "python" } else { "python3" }.into());
    let script = Path::new(env!("CARGO_MANIFEST_DIR")).join("../tests/ssh_fixture.py");
    let mut child = Fixture(
        Command::new(python)
            .arg(script)
            .env("NIGHTPORT_FIXTURE_PASSWORD", password)
            .current_dir(dir)
            .stdin(Stdio::null())
            .spawn()
            .expect("start Python with asyncssh installed"),
    );
    let deadline = Instant::now() + TIMEOUT;
    loop {
        if let Ok(ready) = fs::read(dir.join("ready.json")) {
            let (port, fingerprint) = serde_json::from_slice(&ready).unwrap();
            return (child, port, fingerprint);
        }
        assert!(
            child.0.try_wait().unwrap().is_none(),
            "SSH fixture exited before binding"
        );
        assert!(Instant::now() < deadline, "SSH fixture startup timed out");
        thread::sleep(Duration::from_millis(25));
    }
}

enum Event {
    Output(Vec<u8>),
    Exit(Option<u32>),
}

struct Terminal<'a> {
    sessions: &'a Sessions,
    id: String,
    rx: Receiver<Event>,
    #[cfg(any(mobile, feature = "mobile-ssh-test"))]
    prompts: Receiver<LoginPrompt>,
    output: Vec<u8>,
}

impl<'a> Terminal<'a> {
    fn connect(sessions: &'a Sessions, host: &Host, dir: &Path) -> Self {
        let id = Uuid::new_v4().to_string();
        let (output_tx, rx) = mpsc::channel();
        let exit_tx = output_tx.clone();
        #[cfg(any(mobile, feature = "mobile-ssh-test"))]
        let (prompt_tx, prompts) = mpsc::channel();
        sessions
            .start(
                &id,
                host,
                dir,
                180,
                36,
                move |bytes| output_tx.send(Event::Output(bytes)).is_ok(),
                #[cfg(any(mobile, feature = "mobile-ssh-test"))]
                move |prompt| prompt_tx.send(prompt).is_ok(),
                move |status| {
                    let _ = exit_tx.send(Event::Exit(status));
                },
            )
            .unwrap();
        Self {
            sessions,
            id,
            rx,
            #[cfg(any(mobile, feature = "mobile-ssh-test"))]
            prompts,
            output: Vec::new(),
        }
    }

    fn send(&self, bytes: &[u8]) {
        self.sessions.write(&self.id, bytes).unwrap();
    }

    fn collect(&mut self, marker: Option<&str>) -> Option<u32> {
        let deadline = Instant::now() + TIMEOUT;
        loop {
            let left = deadline.saturating_duration_since(Instant::now());
            match self
                .rx
                .recv_timeout(left)
                .expect("timed out waiting for SSH output")
            {
                Event::Output(bytes) => {
                    let start = self.output.len();
                    self.output.extend_from_slice(&bytes);
                    self.sessions.ack(&self.id, bytes.len()).unwrap();
                    // Windows ConPTY asks the terminal for its initial cursor position.
                    if self.output[start.saturating_sub(3)..]
                        .windows(4)
                        .any(|p| p == b"\x1b[6n")
                    {
                        self.send(b"\x1b[1;1R");
                    }
                    if let Some(marker) = marker {
                        let scan = start.saturating_sub(marker.len() - 1);
                        if self.output[scan..]
                            .windows(marker.len())
                            .any(|p| p == marker.as_bytes())
                        {
                            return None;
                        }
                    }
                }
                Event::Exit(code) => {
                    assert!(marker.is_none(), "SSH exited {code:?} before {marker:?}");
                    return code;
                }
            }
        }
    }

    fn until(&mut self, marker: &str) {
        self.collect(Some(marker));
    }

    #[cfg(any(mobile, feature = "mobile-ssh-test"))]
    fn answer(&self, expected: impl FnOnce(&PromptKind) -> bool, answer: Option<&str>) {
        let event = self.prompts.recv_timeout(TIMEOUT).unwrap();
        assert!(expected(&event.kind));
        assert!(self.sessions.write(&self.id, b"ignored").is_err());
        self.sessions
            .reply_prompt(&self.id, event.id, answer.map(str::to_owned))
            .unwrap();
        assert!(
            self.sessions
                .reply_prompt(&self.id, event.id, Some("stale".into()))
                .is_err()
        );
    }

    #[cfg(any(mobile, feature = "mobile-ssh-test"))]
    fn ready(&mut self) {
        let event = self.prompts.recv_timeout(TIMEOUT).unwrap();
        assert!(matches!(event.kind, PromptKind::Ready));
        self.until("FIXTURE READY");
    }

    #[cfg(any(mobile, feature = "mobile-ssh-test"))]
    fn login(&mut self, password: &str) {
        self.answer(
            |kind| matches!(kind, PromptKind::Password { .. }),
            Some(password),
        );
        self.ready();
        assert!(!String::from_utf8_lossy(&self.output).contains(password));
    }

    #[cfg(not(any(mobile, feature = "mobile-ssh-test")))]
    fn login(&mut self, password: &str) {
        self.until("assword:");
        self.send(format!("{password}\r").as_bytes());
        self.until("FIXTURE READY");
        assert!(!String::from_utf8_lossy(&self.output).contains(password));
    }
}

fn fixture_host(port: u16) -> Host {
    Host {
        badge: Default::default(),
        id: Uuid::new_v4().to_string(),
        name: "loopback".into(),
        address: "127.0.0.1".into(),
        username: "nightport-test".into(),
        port,
        identity_file: None,
        group: None,
        favorite: false,
    }
}

#[test]
#[ignore = "requires Python with asyncssh and the system OpenSSH client"]
fn openssh_roundtrip() {
    let fixture_dir = tempdir().unwrap();
    let data_dir = tempdir().unwrap();
    let password = Uuid::new_v4().to_string();
    let (_fixture, port, fingerprint) = start_fixture(fixture_dir.path(), &password);
    let host = fixture_host(port);
    let sessions = Sessions::default();
    let mut first = Terminal::connect(&sessions, &host, data_dir.path());
    #[cfg(any(mobile, feature = "mobile-ssh-test"))]
    first.answer(
        |kind| matches!(kind, PromptKind::HostKey {fingerprint: key, ..} if key == &fingerprint),
        Some("yes"),
    );
    #[cfg(not(any(mobile, feature = "mobile-ssh-test")))]
    {
        first.until("yes/no");
        assert!(String::from_utf8_lossy(&first.output).contains(&fingerprint));
        first.send(b"yes\r");
    }
    first.login(&password);
    assert!(String::from_utf8_lossy(&first.output).contains(&fingerprint));
    sessions.resize(&first.id, 96, 32).unwrap();
    first.until("SIZE 96x32");
    first.send(b"burst\r");
    first.until("BURST COMPLETE");
    first.send(b"quit\r");
    assert_eq!(first.collect(None), Some(0));
    let known_hosts = fs::read(data_dir.path().join("known_hosts")).unwrap();
    assert!(!known_hosts.is_empty());

    let mut reconnect = Terminal::connect(&sessions, &host, data_dir.path());
    #[cfg(any(mobile, feature = "mobile-ssh-test"))]
    reconnect.answer(
        |kind| matches!(kind, PromptKind::Password { .. }),
        Some("wrong-password"),
    );
    reconnect.login(&password);
    #[cfg(any(mobile, feature = "mobile-ssh-test"))]
    {
        let output = String::from_utf8_lossy(&reconnect.output);
        assert!(output.contains("密码验证未通过"));
        assert!(!output.contains("wrong-password"));
        assert!(!output.contains(&fingerprint));
    }
    assert!(!String::from_utf8_lossy(&reconnect.output).contains("yes/no"));
    reconnect.send(b"rotate\r");
    assert_eq!(reconnect.collect(None), Some(0));

    let auth_count = fixture_dir.path().join("auth.count");
    let before = fs::read(&auth_count).unwrap();
    let mut changed = Terminal::connect(&sessions, &host, data_dir.path());
    assert_eq!(changed.collect(None), Some(255));
    assert!(String::from_utf8_lossy(&changed.output).contains("IDENTIFICATION HAS CHANGED"));
    assert_eq!(fs::read(auth_count).unwrap(), before);
    assert_eq!(
        fs::read(data_dir.path().join("known_hosts")).unwrap(),
        known_hosts
    );
}

#[test]
#[cfg(feature = "mobile-ssh-test")]
#[ignore = "requires Python with asyncssh"]
fn mobile_interactive_and_disconnect_during_prompt() {
    let dir = tempdir().unwrap();
    let password = Uuid::new_v4().to_string();
    let (fixture, port, fingerprint) = start_fixture(dir.path(), &password);
    let sessions = Sessions::default();
    let mut host = fixture_host(port);
    host.username = "nightport-interactive".into();
    let mut login = Terminal::connect(&sessions, &host, dir.path());
    login.answer(
        |kind| matches!(kind, PromptKind::HostKey {fingerprint: key, ..} if key == &fingerprint),
        Some("yes"),
    );
    for (label, visible, value) in [
        ("Account", true, "test-account"),
        ("Code", false, password.as_str()),
    ] {
        login.answer(
            |kind| {
                matches!(kind, PromptKind::Interactive { prompt, echo, context }
                if prompt == label && *echo == visible &&
                    context == "Verification\nConfirm your account\nThen enter the code")
            },
            Some(value),
        );
    }
    login.ready();
    let output = String::from_utf8_lossy(&login.output);
    assert!(output.contains("Verification\r\nConfirm your account\r\nThen enter the code"));
    assert!(!output.contains(&password));
    login.send(b"quit\r");
    assert_eq!(login.collect(None), Some(0));

    let mut expired = Terminal::connect(&sessions, &fixture_host(port), dir.path());
    let pending = expired.prompts.recv_timeout(TIMEOUT).unwrap();
    assert!(matches!(pending.kind, PromptKind::Password { .. }));
    drop(fixture);
    assert_eq!(expired.collect(None), Some(255));
    assert!(String::from_utf8_lossy(&expired.output).contains("服务器已断开"));
    assert!(
        sessions
            .reply_prompt(&expired.id, pending.id, Some(password))
            .is_err()
    );
}

#[test]
#[cfg(feature = "mobile-ssh-test")]
#[ignore = "requires Python with asyncssh, and ssh-keygen to create a temporary encrypted identity"]
fn mobile_encrypted_key_and_cancelled_trust() {
    for key_type in ["ed25519", "rsa"] {
        mobile_key_login(key_type);
    }
}

#[cfg(feature = "mobile-ssh-test")]
fn mobile_key_login(key_type: &str) {
    use crate::hosts::{HostInput, HostStore};
    use base64::{Engine, engine::general_purpose::STANDARD};

    let dir = tempdir().unwrap();
    let data = tempdir().unwrap();
    let passphrase = Uuid::new_v4().to_string();
    let key = dir.path().join("client");
    assert!(
        Command::new("ssh-keygen")
            .args(["-q", "-t", key_type, "-a", "1", "-N", &passphrase, "-f"])
            .arg(&key)
            .status()
            .unwrap()
            .success()
    );
    let (_fixture, port, _) = start_fixture(dir.path(), &Uuid::new_v4().to_string());
    let store = HostStore::open(data.path()).unwrap();
    let host = store
        .save_mobile(
            None,
            HostInput {
                badge: Default::default(),
                name: "loopback".into(),
                address: "127.0.0.1".into(),
                username: "nightport-test".into(),
                port,
                identity_file: None,
                group: None,
            },
            Some(&STANDARD.encode(fs::read(key).unwrap())),
        )
        .unwrap();
    let sessions = Sessions::default();
    let mut cancelled = Terminal::connect(&sessions, &host, data.path());
    cancelled.answer(|kind| matches!(kind, PromptKind::HostKey { .. }), None);
    assert_eq!(cancelled.collect(None), Some(255));
    assert!(!data.path().join("known_hosts").exists());
    assert!(!dir.path().join("auth.count").exists());

    let mut keyed = Terminal::connect(&sessions, &host, data.path());
    keyed.answer(
        |kind| matches!(kind, PromptKind::HostKey { .. }),
        Some("yes"),
    );
    keyed.answer(
        |kind| matches!(kind, PromptKind::Passphrase),
        Some(&passphrase),
    );
    keyed.ready();
    assert!(!String::from_utf8_lossy(&keyed.output).contains(&passphrase));
    keyed.send(b"quit\r");
    assert_eq!(keyed.collect(None), Some(0));
}
