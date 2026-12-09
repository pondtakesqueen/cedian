//! Whether `~/.cedia/settings.json` can be read, looked at on each poll (crate::thread_watch).
//! A file that stops parsing is told to every window at once, and again to each window that
//! connects while it stays broken; one that parses again is told too, so the windows drop the
//! warning. cedia fails every run while its settings file is broken, so this is the person's
//! first sign of it rather than a failed run.

use std::{path::Path, time::SystemTime};

use crate::desktop_settings::read_desktop;

/// What changed since the last look.
#[derive(Debug, PartialEq, Eq)]
pub enum Health {
    /// The file can't be read as settings: the reason, naming the file, line and column.
    Broken(String),
    /// It reads again after being broken.
    Fixed,
}

/// The settings file as last looked at.
#[derive(Default)]
pub struct SettingsHealth {
    seen: Option<(u64, Option<SystemTime>)>,
    broken: Option<String>,
}

impl SettingsHealth {
    /// Why the file can't be read, while it can't.
    pub fn broken(&self) -> Option<&str> {
        self.broken.as_deref()
    }

    /// Looks at `path` again: reads it only when its size or time moved, and returns what
    /// changed, if anything. A missing file is healthy (cedia's defaults).
    pub fn look(&mut self, path: &Path) -> Option<Health> {
        let seen = std::fs::metadata(path)
            .ok()
            .map(|meta| (meta.len(), meta.modified().ok()));
        if seen.is_some() && seen == self.seen {
            return None;
        }
        self.seen = seen;
        let problem = read_desktop(path).err().map(|error| format!("{error:#}"));
        match problem {
            Some(problem) if self.broken.as_deref() == Some(problem.as_str()) => None,
            Some(problem) => {
                self.broken = Some(problem.clone());
                Some(Health::Broken(problem))
            }
            None if self.broken.take().is_some() => Some(Health::Fixed),
            None => None,
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn tells_once_when_the_file_breaks_and_once_when_it_reads_again() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.json");
        let mut health = SettingsHealth::default();
        assert_eq!(health.look(&path), None, "no file is cedia's defaults");
        // Each edit changes the size, so a file system's coarse times can't hide it.
        std::fs::write(&path, r#"{"desktop":{"theme":"dark"}}"#).unwrap();
        assert_eq!(health.look(&path), None);
        std::fs::write(&path, r#"{"desktop":{"theme": "#).unwrap();
        let Some(Health::Broken(message)) = health.look(&path) else {
            panic!("not told it broke")
        };
        assert!(
            message.contains("settings.json") && message.contains("line 1"),
            "{message}"
        );
        assert_eq!(health.broken(), Some(message.as_str()));
        assert_eq!(health.look(&path), None, "told once, not on every poll");
        std::fs::write(&path, r#"{"desktop":{"theme":"light"}}"#).unwrap();
        assert_eq!(health.look(&path), Some(Health::Fixed));
        assert_eq!(health.broken(), None);
    }

    #[test]
    fn a_desktop_key_that_is_not_an_object_is_broken_too() {
        let dir = tempfile::tempdir().unwrap();
        let path = dir.path().join("settings.json");
        std::fs::write(&path, r#"{"desktop":3}"#).unwrap();
        assert!(matches!(
            SettingsHealth::default().look(&path),
            Some(Health::Broken(_))
        ));
    }
}
