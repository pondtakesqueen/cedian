//! Computer use (docs/specs/COMPUTER_USE_SPEC.md): the daemon runs one cua-driver (trycua/cua,
//! MIT) as a sidecar and hands each run its socket, as it hands the Browser block's page. cedia
//! owns the tool calls (`--computer <socket>`, core/tools/computer.ts in cedia); the driver
//! reads windows through the accessibility tree and sends input in the background.
//!
//! Off until the owner turns it on: `desktop.computer.enabled` in ~/.cedia/settings.json. The
//! apps the owner approved (`desktop.computer.apps`, names or bundle ids) reach cedia as allow
//! rules `computer(<app>)`; cedia refuses every other app, and some apps always.

use std::io::ErrorKind;
use std::path::{Path, PathBuf};
use std::process::{Child, Command, Stdio};
use std::time::{Duration, Instant};

/// What the owner set under `desktop.computer`.
#[derive(Debug, Default, PartialEq, Eq)]
pub struct ComputerSettings {
    pub enabled: bool,
    /// Apps approved for the agent, by name or bundle id.
    pub apps: Vec<String>,
    /// The driver to run, in place of the one shipped beside the daemon.
    pub driver: Option<PathBuf>,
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
        driver: c
            .get("driver")
            .and_then(serde_json::Value::as_str)
            .filter(|p| Path::new(p).is_absolute())
            .map(PathBuf::from),
    }
}

/// The allow rules a run gets for the approved apps.
pub fn allow_rules(apps: &[String]) -> Vec<String> {
    apps.iter().map(|a| format!("computer({a})")).collect()
}

/// The driver shipped in the app bundle, beside the daemon (`Contents/MacOS/cua-driver`).
pub fn bundled_driver() -> Option<PathBuf> {
    let exe = std::env::current_exe().ok()?;
    Some(exe.parent()?.join("cua-driver"))
}

/// The one driver process, started on the first run that needs it and kept while the daemon
/// lives. Its stdin is a pipe it watches: when the daemon dies, the pipe closes and the driver
/// exits, so no driver outlives the daemon holding input.
pub struct ComputerDriver {
    socket: PathBuf,
    home: PathBuf,
    child: Option<Child>,
}

const READY_TIMEOUT: Duration = Duration::from_secs(5);

impl ComputerDriver {
    pub fn new(state_dir: &Path) -> Self {
        Self {
            socket: state_dir.join("cua-driver.sock"),
            home: state_dir.join("cua-driver"),
            child: None,
        }
    }

    /// The socket of a running driver, starting `driver` when none runs.
    pub fn ensure(&mut self, driver: &Path) -> Result<&Path, String> {
        if let Some(child) = &mut self.child {
            match child.try_wait() {
                Ok(None) => return Ok(&self.socket),
                Ok(Some(status)) => log::warn!("cua-driver exited ({status}); starting it again"),
                Err(error) => log::warn!("cua-driver: {error}; starting it again"),
            }
            self.child = None;
        }
        if !driver.is_file() {
            return Err(format!(
                "computer use needs cua-driver at {}",
                driver.display()
            ));
        }
        match std::fs::remove_file(&self.socket) {
            Err(error) if error.kind() != ErrorKind::NotFound => {
                return Err(format!("clearing {}: {error}", self.socket.display()));
            }
            _ => {}
        }
        let child = Command::new(driver)
            .arg("serve")
            .arg("--embedded")
            .arg("--socket")
            .arg(&self.socket)
            .env("CUA_DRIVER_EMBEDDED", "1")
            .env("CUA_DRIVER_PERMISSION_MODE", "standard")
            .env("CUA_DRIVER_RS_TELEMETRY_ENABLED", "0")
            .env("CUA_DRIVER_RS_UPDATE_CHECK", "0")
            .env("CUA_DRIVER_PARENT_LIVENESS_STDIN", "1")
            .env(
                "CUA_DRIVER_EMBEDDED_HOST_PID",
                std::process::id().to_string(),
            )
            .env("CUA_DRIVER_RS_HOME", &self.home)
            .stdin(Stdio::piped())
            .stdout(Stdio::null())
            .stderr(Stdio::null())
            .spawn()
            .map_err(|e| format!("starting cua-driver: {e}"))?;
        log::info!("cua-driver started: pid {}", child.id());
        self.child = Some(child);
        let start = Instant::now();
        while !self.socket.exists() {
            if start.elapsed() > READY_TIMEOUT {
                self.stop();
                return Err("cua-driver did not open its socket in 5 s".into());
            }
            std::thread::sleep(Duration::from_millis(20));
        }
        Ok(&self.socket)
    }

    /// Ends the driver: the Stop button, computer use turned off, or the daemon quitting.
    pub fn stop(&mut self) {
        if let Some(mut child) = self.child.take() {
            if let Err(error) = child.kill() {
                log::warn!("ending cua-driver: {error}");
            }
            child.wait().ok();
            log::info!("cua-driver stopped");
        }
        std::fs::remove_file(&self.socket).ok();
    }

    #[cfg(test)]
    pub fn running(&mut self) -> bool {
        self.child
            .as_mut()
            .is_some_and(|c| matches!(c.try_wait(), Ok(None)))
    }
}

impl Drop for ComputerDriver {
    fn drop(&mut self) {
        self.stop();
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
            "driver": "relative/cua-driver",
        }}));
        assert!(s.enabled);
        assert_eq!(s.apps, ["Notes", "com.apple.Maps"]);
        assert_eq!(s.driver, None);
        assert_eq!(
            allow_rules(&s.apps),
            ["computer(Notes)", "computer(com.apple.Maps)"]
        );
    }

    #[cfg(unix)]
    #[test]
    fn starts_once_restarts_after_exit_and_stops() {
        use std::os::unix::fs::PermissionsExt;
        let dir = tempfile::tempdir().unwrap();
        // A fake driver: makes its socket path, then waits on stdin as the real one does.
        let fake = dir.path().join("cua-driver");
        std::fs::write(&fake, "#!/bin/sh\n[ \"$1 $2 $3\" = 'serve --embedded --socket' ] || exit 2\n[ \"$CUA_DRIVER_RS_UPDATE_CHECK\" = 0 ] || exit 3\ntouch \"$4\"\nexec cat >/dev/null\n").unwrap();
        std::fs::set_permissions(&fake, std::fs::Permissions::from_mode(0o755)).unwrap();
        let mut driver = ComputerDriver::new(dir.path());
        let socket = driver.ensure(&fake).unwrap().to_path_buf();
        assert!(socket.exists());
        let pid = driver.child.as_ref().unwrap().id();
        driver.ensure(&fake).unwrap();
        assert_eq!(
            driver.child.as_ref().unwrap().id(),
            pid,
            "a running driver is kept"
        );
        driver.child.as_mut().unwrap().kill().unwrap();
        driver.child.as_mut().unwrap().wait().unwrap();
        driver.ensure(&fake).unwrap();
        assert_ne!(
            driver.child.as_ref().unwrap().id(),
            pid,
            "a dead driver is started again"
        );
        driver.stop();
        assert!(!driver.running());
        assert!(!socket.exists());
        let missing = driver.ensure(&dir.path().join("nope")).unwrap_err();
        assert!(missing.contains("needs cua-driver"), "{missing}");
    }
}
