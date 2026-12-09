//! Computer use (docs/specs/COMPUTER_USE_SPEC.md): the app runs one cua-driver (trycua/cua, MIT)
//! and the daemon hands each run its socket, as it hands the Browser block's page. cedia owns the
//! tool calls (`--computer <socket>`, core/tools/computer.ts in cedia); the driver reads windows
//! through the accessibility tree and sends input in the background.
//!
//! Off until the owner turns it on: `desktop.computer.enabled` in ~/.cedia/settings.json. The
//! apps the owner approved (`desktop.computer.apps`, names or bundle ids) reach cedia as allow
//! rules `computer(<app>)`; cedia refuses every other app, and some apps always.

use std::path::{Path, PathBuf};

/// What the owner set under `desktop.computer`.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct ComputerSettings {
    pub enabled: bool,
    /// Apps approved for the agent, by name or bundle id.
    pub apps: Vec<String>,
}

pub fn computer_settings(desktop: &serde_json::Value) -> ComputerSettings {
    let Some(c) = desktop.get("computer") else {
        return ComputerSettings::default();
    };
    ComputerSettings {
        enabled: c.get("enabled").and_then(serde_json::Value::as_bool) == Some(true),
        apps: c
            .get("apps")
            .and_then(serde_json::Value::as_array)
            .map(|apps| {
                apps.iter()
                    .filter_map(serde_json::Value::as_str)
                    .map(str::trim)
                    // A name with a parenthesis would end the allow rule early.
                    .filter(|a| !a.is_empty() && !a.contains(['(', ')']))
                    .map(str::to_owned)
                    .collect()
            })
            .unwrap_or_default(),
    }
}

/// The allow rules a run gets for the approved apps.
pub fn allow_rules(apps: &[String]) -> Vec<String> {
    apps.iter().map(|a| format!("computer({a})")).collect()
}

/// The socket of the driver the app started (vscode/contrib/cedian/electron-main/computerDriver.ts),
/// when one answers there. The app starts it, not the daemon, so macOS asks for Cedian's
/// Accessibility and Screen Recording grants alone; with no app open there is no computer use.
pub fn driver_socket(state_dir: &Path) -> Option<PathBuf> {
    let socket = state_dir.join("cua-driver.sock");
    #[cfg(unix)]
    {
        std::os::unix::net::UnixStream::connect(&socket).ok()?;
        Some(socket)
    }
    #[cfg(not(unix))]
    {
        let _ = socket;
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use serde_json::json;

    #[test]
    fn off_unless_turned_on() {
        assert_eq!(computer_settings(&json!({})), ComputerSettings::default());
        assert!(!computer_settings(&json!({"computer": {"enabled": "yes"}})).enabled);
        let s = computer_settings(&json!({"computer": {
            "enabled": true,
            "apps": ["Notes", " com.apple.Maps ", "", "x(y)", 3],
        }}));
        assert!(s.enabled);
        assert_eq!(s.apps, ["Notes", "com.apple.Maps"]);
        assert_eq!(
            allow_rules(&s.apps),
            ["computer(Notes)", "computer(com.apple.Maps)"]
        );
    }

    #[cfg(unix)]
    #[test]
    fn finds_the_socket_only_while_a_driver_answers_on_it() {
        let dir = tempfile::tempdir().unwrap();
        assert_eq!(driver_socket(dir.path()), None);
        let listener =
            std::os::unix::net::UnixListener::bind(dir.path().join("cua-driver.sock")).unwrap();
        assert_eq!(
            driver_socket(dir.path()),
            Some(dir.path().join("cua-driver.sock"))
        );
        drop(listener);
        // On macOS a socket is made, then marked close-on-exec: a child another test spawns in
        // between keeps the listener open until it exits (CI, 2026-12-09). Wait that out.
        let stale = (0..100).any(|_| {
            let gone = driver_socket(dir.path()).is_none();
            if !gone {
                std::thread::sleep(std::time::Duration::from_millis(50));
            }
            gone
        });
        assert!(stale, "a stale socket file is no driver");
    }
}
