use super::{PromptKind, Result, Terminal};
use crate::hosts::Host;
use crate::storage::{open_regular, write_atomic};
use russh::keys::{HashAlg, PublicKey};
use std::fs::{File, OpenOptions};
use std::io::{ErrorKind, Read};
use std::path::Path;

const MAX_KNOWN_HOSTS: usize = 8 * 1024 * 1024;

fn endpoint(host: &Host) -> String {
    let address = host.address.to_ascii_lowercase();
    if host.port == 22 {
        address
    } else {
        format!("[{address}]:{}", host.port)
    }
}

// Keep the separate lock across the read and atomic replacement, including
// the second lookup after a first-use prompt.
fn locked_entries(dir: &Path) -> Result<(File, String)> {
    let lock = open_regular(
        &dir.join("known_hosts.lock"),
        OpenOptions::new().create(true).read(true).write(true),
    )?;
    lock.lock()?;
    let path = dir.join("known_hosts");
    let entries = match open_regular(&path, OpenOptions::new().read(true)) {
        Ok(file) => {
            let mut text = String::new();
            file.take(MAX_KNOWN_HOSTS as u64 + 1)
                .read_to_string(&mut text)?;
            if text.len() > MAX_KNOWN_HOSTS {
                return Err("主机指纹文件超过 8 MiB。".into());
            }
            text
        }
        Err(e) if e.kind() == ErrorKind::NotFound => String::new(),
        Err(e) => return Err(e.into()),
    };
    Ok((lock, entries))
}

pub(super) fn forget(host: &Host, dir: &Path) -> Result<()> {
    let endpoint = endpoint(host);
    let (_lock, entries) = locked_entries(dir)?;
    let retained: String = entries
        .split_inclusive('\n')
        .filter(|line| {
            !line
                .split_once(' ')
                .is_some_and(|(address, _)| address == endpoint)
        })
        .collect();
    if retained.len() != entries.len() {
        write_atomic(dir, "known_hosts", retained.as_bytes())?;
    }
    Ok(())
}

fn check(dir: &Path, endpoint: &str, key: &PublicKey, accept: bool) -> Result<bool> {
    let (_lock, mut entries) = locked_entries(dir)?;
    let mut found = false;
    for line in entries.lines().filter(|l| !l.is_empty()) {
        let (address, recorded) = line.split_once(' ').ok_or("主机指纹文件格式错误。")?;
        if address == endpoint {
            if PublicKey::from_openssh(recorded)?.key_data() != key.key_data() {
                return Err(
                    "主机指纹已更改（REMOTE HOST IDENTIFICATION HAS CHANGED），连接已终止。请向管理员核实新指纹，再到“编辑主机”移除旧指纹。".into(),
                );
            }
            found = true;
        }
    }
    if found {
        return Ok(true);
    }
    if accept {
        if !entries.is_empty() && !entries.ends_with('\n') {
            entries.push('\n');
        }
        entries.push_str(&format!("{endpoint} {}\n", key.to_openssh()?));
        if entries.len() > MAX_KNOWN_HOSTS {
            return Err("主机指纹文件超过 8 MiB。".into());
        }
        write_atomic(dir, "known_hosts", entries.as_bytes())?;
    }
    Ok(accept)
}

pub(super) async fn verify(
    host: &Host,
    dir: &Path,
    key: &PublicKey,
    term: &mut Terminal,
) -> Result<()> {
    let endpoint = endpoint(host);
    if check(dir, &endpoint, key, false)? {
        return Ok(());
    }
    let algorithm = key.algorithm().to_string();
    let fingerprint = key.fingerprint(HashAlg::Sha256).to_string();
    let message = format!("首次连接 {endpoint}\r\n{algorithm} 主机指纹为 {fingerprint}\r\n");
    term.output.write(message.as_bytes()).await?;
    let answer = term
        .prompts
        .ask(PromptKind::HostKey {
            endpoint: endpoint.clone(),
            algorithm,
            fingerprint,
        })
        .await?;
    if answer.as_str() != "yes" {
        return Err("未信任此主机，连接已取消。".into());
    }
    check(dir, &endpoint, key, true)?;
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use russh::keys::parse_public_key_base64;

    #[test]
    fn ambiguous_and_oversized_trust_files_fail_closed() {
        let dir = tempfile::tempdir().unwrap();
        let key = parse_public_key_base64(
            "AAAAC3NzaC1lZDI1NTE5AAAAIJdD7y3aLq454yWBdwLWbieU1ebz9/cu7/QEXn9OIeZJ",
        )
        .unwrap();
        let path = dir.path().join("known_hosts");
        let entries = format!(
            "example.test {}\nexample.test incomplete\n",
            key.to_openssh().unwrap()
        );
        std::fs::write(&path, entries.as_bytes()).unwrap();
        assert!(check(dir.path(), "example.test", &key, true).is_err());
        assert_eq!(std::fs::read_to_string(&path).unwrap(), entries);
        File::options()
            .write(true)
            .open(&path)
            .unwrap()
            .set_len(MAX_KNOWN_HOSTS as u64 + 1)
            .unwrap();
        assert!(locked_entries(dir.path()).is_err());
    }

    #[test]
    fn forgetting_one_endpoint_preserves_other_ports_and_hosts() {
        let dir = tempfile::tempdir().unwrap();
        let host = Host {
            id: uuid::Uuid::new_v4().to_string(),
            name: "test".into(),
            address: "Example.COM".into(),
            port: 2222,
            username: "test".into(),
            identity_file: None,
            group: None,
            favorite: false,
            badge: Default::default(),
        };
        let key = parse_public_key_base64(
            "AAAAC3NzaC1lZDI1NTE5AAAAIJdD7y3aLq454yWBdwLWbieU1ebz9/cu7/QEXn9OIeZJ",
        )
        .unwrap();
        for address in [
            "example.com",
            "[other.example.com]:2222",
            "[example.com]:2222",
        ] {
            assert!(check(dir.path(), address, &key, true).unwrap());
        }
        let path = dir.path().join("known_hosts");
        let before = std::fs::read_to_string(&path).unwrap();
        let expected = before
            .lines()
            .take(2)
            .map(|s| format!("{s}\n"))
            .collect::<String>();
        for _ in 0..2 {
            super::super::forget_host_key(&host, dir.path()).unwrap();
            assert_eq!(std::fs::read_to_string(&path).unwrap(), expected);
            assert!(!check(dir.path(), "[example.com]:2222", &key, false).unwrap());
        }
    }
}
