mod hosts;
#[cfg(test)]
mod loopback_test;
#[cfg_attr(
    any(mobile, all(test, feature = "mobile-ssh-test")),
    path = "mobile_session.rs"
)]
mod session;
mod storage;
mod terminal_settings;

use base64::{Engine, engine::general_purpose::STANDARD};
use hosts::{Host, HostInput, HostStore};
use serde::Serialize;
use session::Sessions;
use std::path::PathBuf;
use std::sync::atomic::{AtomicU64, Ordering};
use tauri::{AppHandle, Manager, State, Url, ipc::Channel};
use terminal_settings::TerminalPreferences;

struct Workspace {
    data_dir: PathBuf,
    hosts: HostStore,
    sessions: Sessions,
    page: AtomicU64,
}

impl Workspace {
    fn disconnect(&self) {
        self.page.fetch_add(1, Ordering::SeqCst);
        self.sessions.close_all();
    }
}

#[derive(Clone, Serialize)]
#[serde(tag = "type", rename_all = "lowercase")]
enum SessionEvent {
    Output {
        data: String,
    },
    #[cfg(any(mobile, all(test, feature = "mobile-ssh-test")))]
    Prompt {
        prompt: session::LoginPrompt,
    },
    Exit {
        message: String,
    },
}

// Filesystem locks, OS process creation, and a slow terminal write may all block.
async fn on_worker<T: Send + 'static>(
    app: AppHandle,
    operation: impl FnOnce(&Workspace) -> Result<T, String> + Send + 'static,
) -> Result<T, String> {
    tauri::async_runtime::spawn_blocking(move || operation(&app.state::<Workspace>()))
        .await
        .map_err(|_| "后台任务已中断。".to_owned())?
}

#[tauri::command]
async fn load_terminal_settings(app: AppHandle) -> Result<Option<TerminalPreferences>, String> {
    on_worker(app, |w| terminal_settings::load(&w.data_dir)).await
}

#[tauri::command]
async fn save_terminal_settings(
    app: AppHandle,
    settings: TerminalPreferences,
) -> Result<(), String> {
    on_worker(app, move |w| {
        terminal_settings::save(&w.data_dir, &settings)
    })
    .await
}

#[tauri::command]
async fn list_hosts(app: AppHandle) -> Result<Vec<Host>, String> {
    on_worker(app, |w| w.hosts.list()).await
}

#[tauri::command]
async fn save_host(
    app: AppHandle,
    id: Option<String>,
    input: HostInput,
    key_data: Option<String>,
) -> Result<Host, String> {
    on_worker(app, move |w| {
        #[cfg(mobile)]
        {
            let key_data = key_data.map(zeroize::Zeroizing::new);
            w.hosts.save_mobile(
                id.as_deref(),
                input,
                key_data.as_deref().map(String::as_str),
            )
        }
        #[cfg(desktop)]
        {
            if key_data.is_some() {
                return Err("请选择本机私钥文件路径。".into());
            }
            w.hosts.upsert(id.as_deref(), input)
        }
    })
    .await
}

#[tauri::command]
async fn set_host_favorite(app: AppHandle, id: String, favorite: bool) -> Result<(), String> {
    on_worker(app, move |w| w.hosts.set_favorite(&id, favorite)).await
}

#[tauri::command]
async fn delete_host(app: AppHandle, id: String) -> Result<(), String> {
    on_worker(app, move |w| w.hosts.delete(&id)).await
}

#[cfg(mobile)]
#[tauri::command]
async fn forget_host_key(
    app: AppHandle,
    host_id: String,
    address: String,
    port: u16,
) -> Result<(), String> {
    on_worker(app, move |w| {
        let host = w.hosts.profile(&host_id)?;
        if host.address != address || host.port != port {
            return Err("主机地址已更改，请重新打开主机配置后确认。".into());
        }
        session::forget_host_key(&host, &w.data_dir)
    })
    .await
}

#[tauri::command]
async fn open_session(
    app: AppHandle,
    host_id: String,
    target: Host,
    session_id: String,
    cols: u16,
    rows: u16,
    events: Channel<SessionEvent>,
) -> Result<(), String> {
    let page = app.state::<Workspace>().page.load(Ordering::SeqCst);
    on_worker(app, move |w| {
        let host = w.hosts.get(&host_id)?;
        // The address shown by a login prompt must match the saved profile
        // even if another window edited it while this page was open.
        if host.address != target.address
            || host.port != target.port
            || host.username != target.username
            || host.identity_file != target.identity_file
        {
            return Err("主机配置已更改，请重新加载主机库后再连接。".into());
        }
        let exit = events.clone();
        #[cfg(any(mobile, all(test, feature = "mobile-ssh-test")))]
        let prompts = events.clone();
        w.sessions.start(
            &session_id,
            &host,
            &w.data_dir,
            cols,
            rows,
            move |bytes| {
                events
                    .send(SessionEvent::Output {
                        data: STANDARD.encode(bytes),
                    })
                    .is_ok()
            },
            #[cfg(any(mobile, all(test, feature = "mobile-ssh-test")))]
            move |prompt| prompts.send(SessionEvent::Prompt { prompt }).is_ok(),
            move |status| {
                let message = match status {
                    Some(0) => "会话已结束".to_owned(),
                    Some(255) => "SSH 连接已关闭（255），详细原因见终端输出".to_owned(),
                    Some(code) => format!("SSH 已退出，状态码 {code}"),
                    None => "SSH 会话已中断".to_owned(),
                };
                let _ = exit.send(SessionEvent::Exit { message });
            },
        )?;
        if w.page.load(Ordering::SeqCst) != page {
            let _ = w.sessions.close(&session_id);
            return Err("窗口已关闭或重新加载。".into());
        }
        Ok(())
    })
    .await
}

#[cfg(mobile)]
#[tauri::command]
fn reply_prompt(
    state: State<'_, Workspace>,
    session_id: String,
    prompt_id: u32,
    answer: Option<String>,
) -> Result<(), String> {
    state.sessions.reply_prompt(&session_id, prompt_id, answer)
}

#[tauri::command]
async fn write_session(
    app: AppHandle,
    session_id: String,
    data: String,
    binary: Option<bool>,
) -> Result<(), String> {
    on_worker(app, move |w| {
        if binary == Some(true) {
            // xterm encodes legacy mouse reports as one byte per JS character.
            if data.len() > 128 * 1024 {
                return Err("终端输入过长。".into());
            }
            let bytes = data
                .chars()
                .map(|ch| u8::try_from(u32::from(ch)))
                .collect::<Result<Vec<_>, _>>()
                .map_err(|_| "无效的终端字节。")?;
            return w.sessions.write(&session_id, &bytes);
        }
        w.sessions.write(&session_id, data.as_bytes())
    })
    .await
}

#[tauri::command]
fn ack_session(
    state: State<'_, Workspace>,
    session_id: String,
    bytes: usize,
) -> Result<(), String> {
    state.sessions.ack(&session_id, bytes)
}

#[tauri::command]
async fn resize_session(
    app: AppHandle,
    session_id: String,
    cols: u16,
    rows: u16,
) -> Result<(), String> {
    on_worker(app, move |w| w.sessions.resize(&session_id, cols, rows)).await
}

#[tauri::command]
async fn close_session(app: AppHandle, session_id: String) -> Result<(), String> {
    on_worker(app, move |w| w.sessions.close(&session_id)).await
}

fn workspace_url(url: &Url, dev_url: Option<&Url>) -> bool {
    let bundled_origin = if cfg!(target_os = "android") {
        ("https", Some("tauri.localhost"), None)
    } else if cfg!(windows) {
        ("http", Some("tauri.localhost"), None)
    } else {
        ("tauri", Some("localhost"), None)
    };
    let origin = (url.scheme(), url.host_str(), url.port());
    origin == bundled_origin
        || (cfg!(all(dev, desktop)) && origin == ("http", Some("127.0.0.1"), Some(1420)))
        || (cfg!(all(dev, target_os = "ios"))
            && matches!(url.scheme(), "http" | "https")
            && dev_url.is_some_and(|dev| (dev.scheme(), dev.host_str(), dev.port()) == origin))
}

#[cfg_attr(mobile, tauri::mobile_entry_point)]
pub fn run() {
    tauri::Builder::default()
        .plugin(
            tauri::plugin::Builder::<_, ()>::new("navigation")
                .on_navigation(|view, url| workspace_url(url, view.config().build.dev_url.as_ref()))
                .build(),
        )
        .setup(|app| {
            let data_dir = app.path().app_local_data_dir()?;
            #[cfg(target_os = "android")]
            let data_dir = data_dir.join("no_backup").join("nightport");
            let hosts = HostStore::open(&data_dir).map_err(std::io::Error::other)?;
            #[cfg(target_os = "ios")]
            storage::exclude_directory_from_backup(&data_dir)?;
            app.manage(Workspace {
                hosts,
                data_dir,
                sessions: Sessions::default(),
                page: AtomicU64::default(),
            });
            Ok(())
        })
        .on_page_load(|view, load| {
            if matches!(load.event(), tauri::webview::PageLoadEvent::Started)
                && let Some(w) = view.try_state::<Workspace>()
            {
                w.disconnect();
            }
        })
        .on_window_event(|window, event| {
            if matches!(event, tauri::WindowEvent::Destroyed)
                && let Some(w) = window.try_state::<Workspace>()
            {
                w.disconnect();
            }
        })
        .invoke_handler(tauri::generate_handler![
            list_hosts,
            load_terminal_settings,
            save_terminal_settings,
            save_host,
            set_host_favorite,
            delete_host,
            open_session,
            write_session,
            ack_session,
            resize_session,
            close_session,
            #[cfg(mobile)]
            reply_prompt,
            #[cfg(mobile)]
            forget_host_key
        ])
        .build(tauri::generate_context!())
        .expect("无法启动 NightPort")
        .run(|app, event| {
            if matches!(event, tauri::RunEvent::Exit)
                && let Some(w) = app.try_state::<Workspace>()
            {
                w.disconnect();
            }
        });
}

#[cfg(all(test, target_os = "ios"))]
mod navigation_tests {
    use super::*;

    #[test]
    fn ios_allows_its_bundled_origin_and_the_configured_dev_server() {
        let server = Url::parse("http://192.0.2.1:1420").unwrap();
        let allows = |url: &str| workspace_url(&Url::parse(url).unwrap(), Some(&server));
        assert!(allows("tauri://localhost/index.html"));
        assert_eq!(allows("http://192.0.2.1:1420/page"), cfg!(dev));
        for other in [
            "http://192.0.2.2:1420",
            "http://192.0.2.1:8080",
            "https://192.0.2.1:1420",
            "http://127.0.0.1:1420",
            "blob:http://192.0.2.1:1420/anything",
        ] {
            assert!(!allows(other));
        }
        assert!(!workspace_url(&server, None));
    }
}
