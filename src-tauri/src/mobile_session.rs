use crate::hosts::Host;
use russh::ChannelMsg;
use russh::client;
use russh::keys::{Algorithm, HashAlg, PublicKeyOrCertificate};
use std::collections::HashMap;
use std::path::Path;
use std::sync::{Arc, Condvar, Mutex};
use std::time::Duration;
use tokio::sync::{Semaphore, mpsc, oneshot, watch};
use tokio::time::timeout;
use uuid::Uuid;

#[path = "mobile_session/login.rs"]
mod login;
#[path = "mobile_session/trust.rs"]
mod trust;

type Result<T> = std::result::Result<T, Box<dyn std::error::Error + Send + Sync>>;
type Size = (u16, u16);
const DEADLINE: Duration = Duration::from_secs(12);
const WINDOW: usize = 128 * 1024;
const MAX_INPUT: usize = 64 * 1024;

pub fn forget_host_key(host: &Host, dir: &Path) -> std::result::Result<(), String> {
    trust::forget(host, dir).map_err(|e| e.to_string())
}

fn size(cols: u16, rows: u16) -> std::result::Result<Size, String> {
    if !(1..=1000).contains(&cols) || !(1..=1000).contains(&rows) {
        return Err("终端行列数须在 1 至 1000 之间。".into());
    }
    Ok((cols, rows))
}

// Credit is returned by xterm's render callback, including for local login prompts.
struct Output {
    credit: Semaphore,
    pending: Mutex<usize>,
    emit: Mutex<Box<dyn Fn(Vec<u8>) -> bool + Send>>,
}

impl Output {
    async fn write(&self, bytes: &[u8]) -> Result<()> {
        for chunk in bytes.chunks(16 * 1024) {
            self.credit.acquire_many(chunk.len() as u32).await?.forget();
            *self.pending.lock().unwrap() += chunk.len();
            if !(self.emit.lock().unwrap())(chunk.to_vec()) {
                return Err("终端已关闭。".into());
            }
        }
        Ok(())
    }

    fn ack(&self, n: usize) -> std::result::Result<(), String> {
        let mut pending = self.pending.lock().unwrap();
        *pending = pending.checked_sub(n).ok_or("无效的终端输出确认。")?;
        self.credit.add_permits(n);
        Ok(())
    }
}

struct Terminal {
    input: mpsc::Receiver<Vec<u8>>,
    size: watch::Receiver<Size>,
    output: Arc<Output>,
}

// Only the first verifier callback can ask for trust. Later callbacks must match it.
struct Verifier {
    first: Option<oneshot::Sender<(russh::keys::PublicKey, oneshot::Sender<bool>)>>,
    accepted: Option<String>,
}

impl client::Handler for Verifier {
    type Error = russh::Error;

    async fn check_server_key(
        &mut self,
        presented: &PublicKeyOrCertificate,
    ) -> std::result::Result<bool, Self::Error> {
        let key = presented.public_key();
        let fingerprint = key.fingerprint(HashAlg::Sha256).to_string();
        let Some(first) = self.first.take() else {
            return Ok(self.accepted.as_ref() == Some(&fingerprint));
        };
        let (reply, answer) = oneshot::channel();
        if first.send((key, reply)).is_ok() && answer.await == Ok(true) {
            self.accepted = Some(fingerprint);
            Ok(true)
        } else {
            Ok(false)
        }
    }
}

fn client_config() -> client::Config {
    let mut config = client::Config {
        keepalive_interval: Some(Duration::from_secs(30)),
        keepalive_max: 3,
        channel_buffer_size: 16,
        ..Default::default()
    };
    config
        .preferred
        .key
        .to_mut()
        .retain(|alg| !matches!(alg, Algorithm::Rsa { hash: None }));
    config
}

async fn connect(host: &Host, dir: &Path, term: &mut Terminal) -> Result<client::Handle<Verifier>> {
    let stream = timeout(
        DEADLINE,
        tokio::net::TcpStream::connect((host.address.as_str(), host.port)),
    )
    .await
    .map_err(|_| "连接服务器超时。")??;
    stream.set_nodelay(true)?;
    let (first, key_rx) = oneshot::channel();
    let handshake = client::connect_stream(
        Arc::new(client_config()),
        stream,
        Verifier {
            first: Some(first),
            accepted: None,
        },
    );
    let verify = async {
        let (key, reply) = timeout(DEADLINE, key_rx)
            .await
            .map_err(|_| "SSH 握手超时。")??;
        trust::verify(host, dir, &key, term).await?;
        reply.send(true).map_err(|_| "SSH 连接已关闭。")?;
        Ok::<(), Box<dyn std::error::Error + Send + Sync>>(())
    };
    let (handle, ()) = tokio::try_join!(async { Ok(handshake.await?) }, verify)?;
    Ok(handle)
}

async fn run(host: &Host, dir: &Path, term: &mut Terminal) -> Result<Option<u32>> {
    let mut client = connect(host, dir, term).await?;
    login::authenticate(&mut client, host, dir, term).await?;
    let channel = client.channel_open_session().await?;
    let (cols, rows) = *term.size.borrow_and_update();
    channel
        .request_pty(true, "xterm-256color", cols.into(), rows.into(), 0, 0, &[])
        .await?;
    channel.request_shell(true).await?;
    let (mut reader, writer) = channel.split();
    let incoming = async {
        let mut code = None;
        while let Some(msg) = reader.wait().await {
            match msg {
                ChannelMsg::Data { data } | ChannelMsg::ExtendedData { data, .. } => {
                    term.output.write(&data).await?
                }
                ChannelMsg::ExitStatus { exit_status } => code = Some(exit_status),
                ChannelMsg::Failure => return Err("服务器拒绝了终端或 Shell 请求。".into()),
                ChannelMsg::Close => break,
                _ => {}
            }
        }
        Ok(code)
    };
    let outgoing = async {
        loop {
            tokio::select! {
                input = term.input.recv() => writer.data_bytes(input.ok_or("终端输入已关闭。")?).await?,
                result = term.size.changed() => {
                    result?;
                    let (cols, rows) = *term.size.borrow_and_update();
                    writer.window_change(cols.into(), rows.into(), 0, 0).await?;
                }
            }
        }
    };
    tokio::select! {
        result = incoming => result,
        result = outgoing => result,
    }
}

struct Session {
    input: mpsc::Sender<Vec<u8>>,
    size: watch::Sender<Size>,
    output: Arc<Output>,
    stop: watch::Sender<()>,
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
    ) -> std::result::Result<(), String> {
        Uuid::parse_str(id).map_err(|_| "会话标识无效。")?;
        let initial_size = size(cols, rows)?;
        let mut items = self.registry.items.lock().unwrap();
        if items.len() >= 16 {
            return Err("最多同时打开 16 个终端。".into());
        }
        if items.contains_key(id) {
            return Err("此会话已经存在。".into());
        }
        let (input, input_rx) = mpsc::channel(8);
        let (size, size_rx) = watch::channel(initial_size);
        let (stop, mut stopped) = watch::channel(());
        let output = Arc::new(Output {
            credit: Semaphore::new(WINDOW),
            pending: Mutex::default(),
            emit: Mutex::new(Box::new(on_output)),
        });
        let mut term = Terminal {
            input: input_rx,
            size: size_rx,
            output: output.clone(),
        };
        let session = Arc::new(Session {
            input,
            size,
            output,
            stop,
        });
        let host = host.clone();
        let dir = data_dir.to_owned();
        let key = id.to_owned();
        let registry = self.registry.clone();
        let runtime = tokio::runtime::Builder::new_current_thread()
            .enable_all()
            .build()
            .map_err(|e| e.to_string())?;
        std::thread::Builder::new().name("mobile-ssh".into()).spawn(move || {
            let code = runtime.block_on(async {
                tokio::select! {
                    _ = stopped.changed() => None,
                    status = async {
                        match run(&host, &dir, &mut term).await {
                            Ok(code) => code,
                            Err(e) => {
                                // Keep local errors and server-supplied descriptions out of the terminal control stream.
                                let description: String = e.to_string().chars().filter(|c| !c.is_control()).collect();
                                let _ = term.output.write(format!("\r\nSSH：{description}\r\n").as_bytes()).await;
                                Some(255)
                            }
                        }
                    } => status
                }
            });
            runtime.shutdown_background();
            registry.items.lock().unwrap().remove(&key);
            registry.finished.notify_all();
            on_exit(code);
        }).map_err(|e| e.to_string())?;
        items.insert(id.to_owned(), session);
        Ok(())
    }

    fn find(&self, id: &str) -> std::result::Result<Arc<Session>, String> {
        self.registry
            .items
            .lock()
            .unwrap()
            .get(id)
            .cloned()
            .ok_or_else(|| "会话已结束。".into())
    }

    pub fn write(&self, id: &str, data: &[u8]) -> std::result::Result<(), String> {
        if data.len() > MAX_INPUT {
            return Err("单次终端输入最多为 64 KiB。".into());
        }
        self.find(id)?
            .input
            .blocking_send(data.to_vec())
            .map_err(|_| "会话已结束。".into())
    }

    pub fn resize(&self, id: &str, cols: u16, rows: u16) -> std::result::Result<(), String> {
        self.find(id)?.size.send_replace(size(cols, rows)?);
        Ok(())
    }

    pub fn ack(&self, id: &str, bytes: usize) -> std::result::Result<(), String> {
        if let Ok(session) = self.find(id) {
            session.output.ack(bytes)?;
        }
        Ok(())
    }

    pub fn close(&self, id: &str) -> std::result::Result<(), String> {
        if let Ok(session) = self.find(id) {
            session.stop.send_replace(());
        }
        Ok(())
    }

    pub fn close_all(&self) {
        let items = self.registry.items.lock().unwrap();
        for session in items.values() {
            session.stop.send_replace(());
        }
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

    #[test]
    fn offers_rsa_sha2_host_signatures() {
        let algorithms = client_config().preferred.key;
        assert!(algorithms.contains(&Algorithm::Rsa {
            hash: Some(HashAlg::Sha256)
        }));
        assert!(algorithms.contains(&Algorithm::Rsa {
            hash: Some(HashAlg::Sha512)
        }));
        assert!(!algorithms.contains(&Algorithm::Rsa { hash: None }));
    }
}
