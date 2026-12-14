use super::{Result, Terminal, Verifier};
use crate::hosts::{Host, HostStore};
use russh::MethodKind;
use russh::client::{AuthResult, Handle, KeyboardInteractiveAuthResponse};
use russh::keys::{self, HashAlg, PrivateKeyWithHashAlg};
use std::path::Path;
use std::sync::Arc;

impl Terminal {
    pub(super) async fn read_line(&mut self, prompt: &str, echo: bool) -> Result<String> {
        self.output.write(prompt.as_bytes()).await?;
        let mut line = Vec::new();
        while let Some(input) = self.input.recv().await {
            let mut display = Vec::new();
            for b in input {
                match b {
                    b'\r' | b'\n' => {
                        display.extend_from_slice(b"\r\n");
                        self.output.write(&display).await?;
                        return Ok(String::from_utf8(line)?);
                    }
                    3 | 4 => return Err("登录已取消。".into()),
                    8 | 127 => {
                        if !line.is_empty() {
                            while line.pop().is_some_and(|c| c & 0xC0 == 0x80) {}
                            if echo {
                                display.extend_from_slice(b"\x08 \x08");
                            }
                        }
                    }
                    0..=31 => {}
                    _ => {
                        if line.len() >= 4096 {
                            return Err("登录输入过长。".into());
                        }
                        line.push(b);
                        if echo {
                            display.push(b);
                        }
                    }
                }
            }
            if !display.is_empty() {
                self.output.write(&display).await?;
            }
        }
        Err("终端输入已关闭。".into())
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
    let mut response = client
        .authenticate_keyboard_interactive_start(&host.username, None)
        .await?;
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
                for text in [name, instructions] {
                    if !text.is_empty() {
                        term.output
                            .write(format!("{}\r\n", display(&text)).as_bytes())
                            .await?;
                    }
                }
                let mut answers = Vec::with_capacity(prompts.len());
                for prompt in prompts {
                    answers.push(
                        term.read_line(&display(&prompt.prompt), prompt.echo)
                            .await?,
                    );
                }
                response = client
                    .authenticate_keyboard_interactive_respond(answers)
                    .await?;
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
    let mut result = client.authenticate_none(&host.username).await?;
    if let Some(path) = &host.identity_file
        && offers(&result, MethodKind::PublicKey)
    {
        let pem = HostStore::read_imported_key(dir, path)?;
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
                let passphrase = term.read_line("私钥口令：", false).await?;
                keys::decode_secret_key(&pem, Some(&passphrase))?
            }
            other => other?,
        };
        // Servers without server-sig-algs may still support RSA/SHA-256 (RFC 8332).
        let hash = if key.algorithm().is_rsa() {
            let advertised = client.best_supported_rsa_hash().await?;
            if advertised == Some(None) {
                term.output
                    .write(
                        "服务器为 RSA 密钥仅声明了旧版 SHA-1 签名。ShellX 将尝试 SHA-256。\r\n"
                            .as_bytes(),
                    )
                    .await?;
            }
            Some(advertised.flatten().unwrap_or(HashAlg::Sha256))
        } else {
            None
        };
        result = client
            .authenticate_publickey(
                &host.username,
                PrivateKeyWithHashAlg::new(Arc::new(key), hash),
            )
            .await?;
    }
    if offers(&result, MethodKind::KeyboardInteractive) {
        result = keyboard_interactive(client, host, term).await?;
    }
    for _ in 0..3 {
        if !offers(&result, MethodKind::Password) {
            break;
        }
        let password = term
            .read_line(
                &format!("{}@{} Password: ", host.username, host.address),
                false,
            )
            .await?;
        result = client
            .authenticate_password(&host.username, password)
            .await?;
    }
    if !result.success() {
        return Err("SSH 身份验证失败，请检查用户名和凭据。".into());
    }
    Ok(())
}
