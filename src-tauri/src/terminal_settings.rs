use crate::storage::{open_regular, write_atomic};
use serde::{Deserialize, Serialize};
use std::fs::OpenOptions;
use std::io::{ErrorKind, Read};
use std::path::Path;

const FILE_NAME: &str = "terminal-settings.json";
const MAX_FILE_BYTES: u64 = 1024;

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "lowercase")]
enum CursorStyle {
    Block,
    Bar,
    Underline,
}

#[derive(Clone, Debug, Deserialize, Serialize, PartialEq, Eq)]
#[serde(rename_all = "camelCase", deny_unknown_fields)]
pub struct TerminalPreferences {
    font_size: u8,
    scrollback: u16,
    cursor_style: CursorStyle,
    cursor_blink: bool,
}

impl TerminalPreferences {
    fn validate(&self) -> Result<(), String> {
        if !matches!(self.font_size, 12 | 14 | 16 | 18 | 20 | 24) {
            return Err("不支持此终端字号。".into());
        }
        if !matches!(self.scrollback, 1000 | 3000 | 5000 | 10000 | 20000) {
            return Err("不支持此终端回滚行数。".into());
        }
        Ok(())
    }
}

pub fn load(dir: &Path) -> Result<Option<TerminalPreferences>, String> {
    let file = match open_regular(&dir.join(FILE_NAME), OpenOptions::new().read(true)) {
        Ok(file) => file,
        Err(e) if e.kind() == ErrorKind::NotFound => return Ok(None),
        Err(e) => return Err(format!("无法读取终端设置：{e}")),
    };
    let mut bytes = Vec::new();
    file.take(MAX_FILE_BYTES + 1)
        .read_to_end(&mut bytes)
        .map_err(|e| format!("无法读取终端设置：{e}"))?;
    if bytes.len() as u64 > MAX_FILE_BYTES {
        return Err("终端设置文件超过 1 KiB。".into());
    }
    let settings: TerminalPreferences =
        serde_json::from_slice(&bytes).map_err(|_| "终端设置文件格式错误。")?;
    settings.validate()?;
    Ok(Some(settings))
}

pub fn save(dir: &Path, settings: &TerminalPreferences) -> Result<(), String> {
    settings.validate()?;
    let bytes = serde_json::to_vec_pretty(settings).map_err(|e| e.to_string())?;
    write_atomic(dir, FILE_NAME, &bytes).map_err(|e| format!("无法保存终端设置：{e}"))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn preferences() -> TerminalPreferences {
        TerminalPreferences {
            font_size: 24,
            scrollback: 20000,
            cursor_style: CursorStyle::Bar,
            cursor_blink: false,
        }
    }

    #[test]
    fn returns_latest_complete_preferences_on_reopen() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(load(dir.path()).unwrap(), None);
        let mut settings = preferences();
        save(dir.path(), &settings).unwrap();
        settings.font_size = 12;
        settings.cursor_style = CursorStyle::Underline;
        settings.cursor_blink = true;
        save(dir.path(), &settings).unwrap();
        assert_eq!(load(dir.path()).unwrap(), Some(settings.clone()));
        for invalid in [
            TerminalPreferences {
                font_size: 15,
                ..settings.clone()
            },
            TerminalPreferences {
                scrollback: 2001,
                ..settings.clone()
            },
        ] {
            assert!(save(dir.path(), &invalid).is_err());
            assert_eq!(load(dir.path()).unwrap(), Some(settings.clone()));
        }
        #[cfg(unix)]
        {
            use std::os::unix::fs::PermissionsExt;
            let metadata = fs::metadata(dir.path().join(FILE_NAME)).unwrap();
            assert_eq!(metadata.permissions().mode() & 0o077, 0);
        }
    }

    #[test]
    fn reports_corrupt_preferences_and_allows_explicit_repair() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join(FILE_NAME);
        let valid = serde_json::to_string(&preferences()).unwrap();
        for invalid in [
            "{".into(),
            " ".repeat(1025),
            valid.replace("24", "25"),
            valid.replace("20000", "999"),
            valid.replace("bar", "other"),
            valid.replace("false", "0"),
            valid.replace("cursorBlink", "unknown"),
        ] {
            fs::write(&path, &invalid).unwrap();
            assert!(load(dir.path()).is_err());
            assert_eq!(fs::read_to_string(&path).unwrap(), invalid);
        }
        let settings = preferences();
        save(dir.path(), &settings).unwrap();
        assert_eq!(load(dir.path()).unwrap(), Some(settings));
    }
}
