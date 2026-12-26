use super::{PromptKind, Result, Terminal, Verifier};
use crate::hosts::{Host, HostStore};
use russh::MethodKind;
use russh::client::{AuthResult, Handle, KeyboardInteractiveAuthResponse};
use russh::keys::{self, HashAlg, PrivateKeyWithHashAlg};
use std::path::Path;
use std::sync::Arc;
use std::time::Duration;
use tokio::time::timeout;
use zeroize::Zeroizing;

// Some servers wait for MFA approval. Apply this deadline only to the
// server's response, never to the user typing in the login dialog.
async fn auth_request<T>(
    request: impl Future<Output = std::result::Result<T, russh::Error>>,
) -> Result<T> {
    Ok(timeout(Duration::from_secs(60), request)
        .await
        .map_err(|_| "服务器验证身份超时，请重新连接。")??)
}

async fn ask(
    client: &mut Handle<Verifier>,
    term: &mut Terminal,
    kind: PromptKind,
) -> Result<Zeroizing<String>> {
    // The server may end its login grace period with the dialog still open.
    tokio::select! {
        biased;
        _ = client => Err("服务器已断开登录连接，请重新连接。".into()),
        answer = term.prompts.ask(kind) => answer,
    }
}

fn display(text: &str) -> String {
    text.chars().filter(|c| !c.is_control()).collect()
}

async fn keyboard_interactive(
    client: &mut Handle<Verifier>,
    host: &Host,
    term: &mut Terminal,
) -> Result<AuthResult> {
    let mut response =
        auth_request(client.authenticate_keyboard_interactive_start(&host.username, None)).await?;
    loop {
        match response {
            KeyboardInteractiveAuthResponse::Success => return Ok(AuthResult::Success),
            KeyboardInteractiveAuthResponse::Failure {
                remaining_methods,
                partial_success,
            } => {
                return Ok(AuthResult::Failure {
                    remaining_methods,
                    partial_success,
                });
            }
            KeyboardInteractiveAuthResponse::InfoRequest {
                name,
                instructions,
                prompts,
            } => {
                let context = name
                    .lines()
                    .chain(instructions.lines())
                    .map(display)
                    .filter(|s| !s.is_empty())
                    .collect::<Vec<_>>()
                    .join("\n");
                if !context.is_empty() {
                    term.output
                        .write(format!("{}\r\n", context.replace('\n', "\r\n")).as_bytes())
                        .await?;
                }
                let mut answers = Vec::with_capacity(prompts.len());
                for prompt in prompts {
                    let text = display(&prompt.prompt);
                    term.output
                        .write(format!("交互式认证：{text}\r\n").as_bytes())
                        .await?;
                    answers.push(
                        ask(
                            client,
                            term,
                            PromptKind::Interactive {
                                prompt: text,
                                echo: prompt.echo,
                                context: context.clone(),
                            },
                        )
                        .await?,
                    );
                }
                // Keep partial answers in zeroizing buffers until every
                // prompt succeeds, then move ownership into russh.
                let answers = answers
                    .into_iter()
                    .map(|mut value| std::mem::take(&mut *value))
                    .collect();
                response =
                    auth_request(client.authenticate_keyboard_interactive_respond(answers)).await?;
            }
        }
    }
}

fn offers(result: &AuthResult, method: MethodKind) -> bool {
    matches!(result, AuthResult::Failure { remaining_methods, .. } if remaining_methods.contains(&method))
}

pub(super) async fn authenticate(
    client: &mut Handle<Verifier>,
    host: &Host,
    dir: &Path,
    term: &mut Terminal,
) -> Result<()> {
    let mut result = auth_request(client.authenticate_none(&host.username)).await?;
    if let Some(path) = &host.identity_file
        && offers(&result, MethodKind::PublicKey)
    {
        let pem = Zeroizing::new(HostStore::read_imported_key(dir, path)?);
        // The PKCS#8 decoder needs the passphrase up front for this PEM header.
        let decoded = if pem
            .trim_start()
            .starts_with("-----BEGIN ENCRYPTED PRIVATE KEY-----")
        {
            Err(keys::Error::KeyIsEncrypted)
        } else {
            keys::decode_secret_key(&pem, None)
        };
        let key = match decoded {
            Err(keys::Error::KeyIsEncrypted) => {
                term.output
                    .write("正在等待解锁私钥。\r\n".as_bytes())
                    .await?;
                let passphrase = ask(client, term, PromptKind::Passphrase).await?;
                keys::decode_secret_key(&pem, Some(&passphrase))
                    .map_err(|_| "无法解锁私钥，请检查私钥文件和口令。")?
            }
            other => other.map_err(|_| "无法读取私钥，请检查文件格式。")?,
        };
        drop(pem);
        // Servers without server-sig-algs may still support RSA/SHA-256 (RFC 8332).
        let hash = if key.algorithm().is_rsa() {
            let advertised = auth_request(client.best_supported_rsa_hash()).await?;
            if advertised == Some(None) {
                term.output
                    .write(
                        "服务器为 RSA 密钥仅声明了旧版 SHA-1 签名。NightPort 将尝试 SHA-256。\r\n"
                            .as_bytes(),
                    )
                    .await?;
            }
            Some(advertised.flatten().unwrap_or(HashAlg::Sha256))
        } else {
            None
        };
        result = auth_request(client.authenticate_publickey(
            &host.username,
            PrivateKeyWithHashAlg::new(Arc::new(key), hash),
        ))
        .await?;
    }
    if offers(&result, MethodKind::KeyboardInteractive) {
        result = keyboard_interactive(client, host, term).await?;
    }
    for attempt in 0..3 {
        if !offers(&result, MethodKind::Password) {
            break;
        }
        let message = if attempt == 0 {
            "正在等待登录密码。\r\n"
        } else {
            "密码验证未通过，请重试。\r\n"
        };
        term.output.write(message.as_bytes()).await?;
        let mut password = ask(
            client,
            term,
            PromptKind::Password {
                username: host.username.clone(),
                address: host.address.clone(),
            },
        )
        .await?;
        // russh takes ownership and wipes its Password value on drop.
        result = auth_request(
            client.authenticate_password(&host.username, std::mem::take(&mut *password)),
        )
        .await?;
    }
    if !result.success() {
        if client.is_closed() {
            return Err("服务器已断开登录连接，请重新连接。".into());
        }
        return Err("SSH 身份验证失败，请检查用户名和凭据。".into());
    }
    Ok(())
}
