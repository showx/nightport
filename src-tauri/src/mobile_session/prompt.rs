use super::Result;
use serde::Serialize;
use std::sync::{Arc, Mutex};
use tokio::sync::oneshot;
use zeroize::Zeroizing;

#[derive(Clone, Serialize)]
pub struct LoginPrompt {
    pub id: u32,
    #[serde(flatten)]
    pub kind: PromptKind,
}

#[derive(Clone, Serialize)]
#[serde(tag = "kind", rename_all = "camelCase")]
pub enum PromptKind {
    HostKey {
        endpoint: String,
        algorithm: String,
        fingerprint: String,
    },
    Password {
        username: String,
        address: String,
    },
    Passphrase,
    Interactive {
        prompt: String,
        echo: bool,
        context: String,
    },
    Ready,
}

type Reply = oneshot::Sender<Option<Zeroizing<String>>>;

// A reply belongs to exactly one challenge. It can never enter the shell's
// byte stream, including on cancellation, double taps or delayed IPC.
#[derive(Default)]
pub(super) enum InputMode {
    #[default]
    Connecting,
    Waiting {
        id: u32,
        reply: Reply,
    },
    Shell,
}

impl InputMode {
    pub(super) fn answer(
        &mut self,
        prompt_id: u32,
        answer: Option<Zeroizing<String>>,
    ) -> std::result::Result<(), String> {
        if let Some(value) = &answer {
            if value.len() > 4096 {
                return Err("登录输入最多为 4096 字节。".into());
            }
            if value.contains(['\0', '\r', '\n']) {
                return Err("登录输入不能包含空字符或换行符。".into());
            }
        }
        match std::mem::take(self) {
            Self::Waiting { id, reply } if id == prompt_id => {
                reply.send(answer).map_err(|_| "登录提示已失效。".into())
            }
            current => {
                *self = current;
                Err("登录提示已失效。".into())
            }
        }
    }
}

pub(super) struct Prompts {
    mode: Arc<Mutex<InputMode>>,
    emit: Box<dyn Fn(LoginPrompt) -> bool + Send>,
    id: u32,
}

impl Prompts {
    pub(super) fn new(
        mode: Arc<Mutex<InputMode>>,
        emit: impl Fn(LoginPrompt) -> bool + Send + 'static,
    ) -> Self {
        Self {
            mode,
            emit: Box::new(emit),
            id: 0,
        }
    }

    fn send(&mut self, kind: PromptKind, reply: Option<Reply>) -> Result<()> {
        let id = self.id.checked_add(1).ok_or("登录提示次数过多。")?;
        self.id = id;
        *self.mode.lock().unwrap() = match reply {
            Some(reply) => InputMode::Waiting { id, reply },
            None => InputMode::Shell,
        };
        if !(self.emit)(LoginPrompt { id, kind }) {
            return Err("终端已关闭。".into());
        }
        Ok(())
    }

    pub(super) async fn ask(&mut self, kind: PromptKind) -> Result<Zeroizing<String>> {
        let (tx, rx) = oneshot::channel();
        self.send(kind, Some(tx))?;
        rx.await?.ok_or_else(|| "登录已取消。".into())
    }

    pub(super) fn ready(&mut self) -> Result<()> {
        self.send(PromptKind::Ready, None)
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[tokio::test]
    async fn replies_are_single_use_and_bound_to_a_prompt() {
        let mode = Arc::new(Mutex::new(InputMode::default()));
        let pending = mode.clone();
        let mut prompts = Prompts::new(mode.clone(), move |event| {
            let mut state = pending.lock().unwrap();
            if matches!(event.kind, PromptKind::Ready) {
                assert!(matches!(*state, InputMode::Shell));
                assert!(state.answer(event.id, None).is_err());
            } else {
                assert!(state.answer(event.id - 1, None).is_err());
                for invalid in [
                    "a\rb".to_owned(),
                    "a\nb".into(),
                    "\0".into(),
                    "密".repeat(1366),
                ] {
                    assert!(
                        state
                            .answer(event.id, Some(Zeroizing::new(invalid)))
                            .is_err()
                    );
                }
                let answer = (event.id == 1).then(|| Zeroizing::new("  密码  ".to_string()));
                state.answer(event.id, answer).unwrap();
                assert!(state.answer(event.id, None).is_err());
                assert!(matches!(*state, InputMode::Connecting));
            }
            true
        });
        let answer = prompts.ask(PromptKind::Passphrase).await.unwrap();
        assert_eq!(answer.as_str(), "  密码  ");
        assert_eq!(
            prompts
                .ask(PromptKind::Passphrase)
                .await
                .unwrap_err()
                .to_string(),
            "登录已取消。"
        );
        assert_eq!(prompts.id, 2);
        prompts.ready().unwrap();
        assert_eq!(prompts.id, 3);
    }

    #[test]
    fn prompt_serialization_matches_the_mobile_dialog() {
        let event = LoginPrompt {
            id: 7,
            kind: PromptKind::HostKey {
                endpoint: "[host]:2222".into(),
                algorithm: "ssh-ed25519".into(),
                fingerprint: "SHA256:example".into(),
            },
        };
        assert_eq!(
            serde_json::to_value(event).unwrap(),
            json!({
                "id": 7, "kind": "hostKey", "endpoint": "[host]:2222",
                "algorithm": "ssh-ed25519", "fingerprint": "SHA256:example"
            })
        );
        assert_eq!(
            serde_json::to_value(LoginPrompt {
                id: 8,
                kind: PromptKind::Ready
            })
            .unwrap(),
            json!({"id": 8, "kind": "ready"})
        );
    }
}
