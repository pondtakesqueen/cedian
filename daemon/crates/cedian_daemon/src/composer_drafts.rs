//! Desktop composers' unsent contents, independent of cedia's threads and settings.

use std::{
    fs::{self, DirBuilder},
    io::ErrorKind,
    os::unix::fs::DirBuilderExt,
    path::{Path, PathBuf},
};

use cedian_wire::ComposerDraft;
use sha2::{Digest, Sha256};

use crate::atomic::replace_json;

pub struct ComposerDrafts(PathBuf);

impl ComposerDrafts {
    pub fn new(state_dir: &Path) -> Self {
        Self(state_dir.join("composer-drafts"))
    }

    pub fn load(&self, cwd: &Path, slot: &str) -> anyhow::Result<Option<ComposerDraft>> {
        match fs::read(self.path(cwd, slot)) {
            Ok(bytes) => Ok(Some(serde_json::from_slice(&bytes)?)),
            Err(error) if error.kind() == ErrorKind::NotFound => Ok(None),
            Err(error) => Err(error.into()),
        }
    }

    pub fn save(&self, cwd: &Path, slot: &str, draft: Option<ComposerDraft>) -> anyhow::Result<()> {
        let path = self.path(cwd, slot);
        if let Some(draft) = draft {
            DirBuilder::new()
                .mode(0o700)
                .recursive(true)
                .create(&self.0)?;
            replace_json(&path, &serde_json::to_vec(&draft)?)?;
        } else if let Err(error) = fs::remove_file(&path)
            && error.kind() != ErrorKind::NotFound
        {
            return Err(error.into());
        }
        Ok(())
    }

    fn path(&self, cwd: &Path, slot: &str) -> PathBuf {
        let mut key = Sha256::new();
        key.update(cwd.as_os_str().as_encoded_bytes());
        key.update([0]);
        key.update(slot.as_bytes());
        self.0.join(format!("{:x}.json", key.finalize()))
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn drafts_survive_reopen_and_stay_separate_by_project_and_slot() -> anyhow::Result<()> {
        let dir = tempfile::tempdir()?;
        let one = Path::new("/project/a-b");
        let two = Path::new("/project/a/b");
        let draft = ComposerDraft {
            text: "Unsaved".into(),
            images: vec!["/tmp/picture.png".into()],
        };
        ComposerDrafts::new(dir.path()).save(one, "project", Some(draft.clone()))?;
        let store = ComposerDrafts::new(dir.path());
        assert_eq!(store.load(one, "project")?, Some(draft));
        assert_eq!(store.load(one, "sidebar")?, None);
        assert_eq!(store.load(two, "project")?, None);
        store.save(one, "project", None)?;
        assert_eq!(store.load(one, "project")?, None);
        Ok(())
    }
}
