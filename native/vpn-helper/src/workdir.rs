//! The root-only directory that holds the temporary profile.

use std::fs::{self, DirBuilder, OpenOptions};
use std::io::{self, Write};
use std::os::unix::fs::{DirBuilderExt, MetadataExt, OpenOptionsExt};
use std::path::{Path, PathBuf};
use std::sync::atomic::{AtomicU64, Ordering};

use thiserror::Error;

use crate::sanitizer::SanitizedProfile;

#[derive(Debug, Error)]
#[non_exhaustive]
pub enum WorkDirError {
    #[error("work directory is not private to this user: {0}")]
    NotPrivate(&'static str),
    #[error("work directory i/o failed: {0}")]
    Io(#[from] io::Error),
}

/// One session's private directory under the helper's work root.
#[derive(Debug)]
pub struct SessionDir {
    path: PathBuf,
}

static SESSION_COUNTER: AtomicU64 = AtomicU64::new(0);

impl SessionDir {
    /// Create `root` (0700) if needed, and a fresh 0700 directory inside it.
    pub fn create(root: &Path) -> Result<Self, WorkDirError> {
        ensure_private_root(root)?;
        let id = SESSION_COUNTER.fetch_add(1, Ordering::Relaxed);
        let path = root.join(format!("s{}-{id}", std::process::id()));
        DirBuilder::new().mode(PRIVATE_DIR_MODE).create(&path)?;
        Ok(Self { path })
    }

    pub fn path(&self) -> &Path {
        &self.path
    }

    pub fn profile_path(&self) -> PathBuf {
        self.path.join("profile.ovpn")
    }

    pub fn management_socket_path(&self) -> PathBuf {
        self.path.join("m.sock")
    }

    /// Write the profile as a new 0600 file. It never overwrites a file and
    /// never follows a symlink at the final component.
    pub fn write_profile(&self, profile: &SanitizedProfile) -> Result<PathBuf, WorkDirError> {
        let path = self.profile_path();
        let mut file = OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(PRIVATE_FILE_MODE)
            .custom_flags(libc::O_NOFOLLOW)
            .open(&path)?;
        file.write_all(profile.as_str().as_bytes())?;
        file.sync_all()?;
        Ok(path)
    }

    /// Delete the profile file. Succeeds when it is already gone.
    pub fn remove_profile(&self) -> io::Result<()> {
        match fs::remove_file(self.profile_path()) {
            Err(e) if e.kind() != io::ErrorKind::NotFound => Err(e),
            _ => Ok(()),
        }
    }
}

impl Drop for SessionDir {
    fn drop(&mut self) {
        // Best effort: the directory holds nothing but the profile and the
        // management socket, and `clear_stale` runs again at the next start.
        let _ = fs::remove_dir_all(&self.path);
    }
}

const PRIVATE_DIR_MODE: u32 = 0o700;
const PRIVATE_FILE_MODE: u32 = 0o600;

fn ensure_private_root(root: &Path) -> Result<(), WorkDirError> {
    match DirBuilder::new()
        .recursive(true)
        .mode(PRIVATE_DIR_MODE)
        .create(root)
    {
        Ok(()) => {}
        Err(e) if e.kind() == io::ErrorKind::AlreadyExists => {}
        Err(e) => return Err(e.into()),
    }
    let meta = fs::symlink_metadata(root)?;
    if !meta.file_type().is_dir() {
        return Err(WorkDirError::NotPrivate("not a directory, or a symlink"));
    }
    // SAFETY: geteuid has no preconditions and cannot fail.
    if meta.uid() != unsafe { libc::geteuid() } {
        return Err(WorkDirError::NotPrivate("owned by another user"));
    }
    if meta.mode() & 0o077 != 0 {
        return Err(WorkDirError::NotPrivate("accessible to group or others"));
    }
    Ok(())
}

/// Remove what a previous run of the helper left under `root`.
pub fn clear_stale(root: &Path) -> io::Result<()> {
    let entries = match fs::read_dir(root) {
        Ok(entries) => entries,
        Err(e) if e.kind() == io::ErrorKind::NotFound => return Ok(()),
        Err(e) => return Err(e),
    };
    for entry in entries {
        let path = entry?.path();
        if fs::symlink_metadata(&path)?.is_dir() {
            fs::remove_dir_all(&path)?;
        } else {
            fs::remove_file(&path)?;
        }
    }
    Ok(())
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::sanitizer::sanitize;
    use std::os::unix::fs::{MetadataExt, PermissionsExt, symlink};

    fn profile() -> SanitizedProfile {
        sanitize("client\nremote a.test 1194\n").expect("valid profile")
    }

    fn mode(path: &Path) -> u32 {
        std::fs::metadata(path)
            .expect("metadata")
            .permissions()
            .mode()
            & 0o7777
    }

    #[test]
    fn creates_a_private_directory_and_a_0600_profile_owned_by_this_user() {
        let tmp = tempfile::tempdir().expect("tempdir");
        let root = tmp.path().join("root");
        let session = SessionDir::create(&root).expect("create");
        assert_eq!(mode(&root), 0o700);
        assert_eq!(mode(session.path()), 0o700);
        let file = session.write_profile(&profile()).expect("write");
        assert_eq!(mode(&file), 0o600);
        let meta = std::fs::metadata(&file).expect("metadata");
        // SAFETY: geteuid has no preconditions and cannot fail.
        assert_eq!(meta.uid(), unsafe { libc::geteuid() });
        let text = std::fs::read_to_string(&file).expect("read");
        assert!(text.contains("persist-key"));
    }

    #[test]
    fn remove_profile_is_idempotent_and_drop_removes_the_directory() {
        let tmp = tempfile::tempdir().expect("tempdir");
        let session = SessionDir::create(&tmp.path().join("root")).expect("create");
        let file = session.write_profile(&profile()).expect("write");
        session.remove_profile().expect("first removal");
        session.remove_profile().expect("second removal");
        assert!(!file.exists());
        let dir = session.path().to_path_buf();
        drop(session);
        assert!(!dir.exists());
    }

    #[test]
    fn refuses_a_root_that_others_can_enter() {
        let tmp = tempfile::tempdir().expect("tempdir");
        let root = tmp.path().join("root");
        std::fs::create_dir(&root).expect("mkdir");
        std::fs::set_permissions(&root, std::fs::Permissions::from_mode(0o755)).expect("chmod");
        assert!(matches!(
            SessionDir::create(&root),
            Err(WorkDirError::NotPrivate(_))
        ));
    }

    #[test]
    fn refuses_a_root_that_is_a_symlink() {
        let tmp = tempfile::tempdir().expect("tempdir");
        let real = tmp.path().join("real");
        std::fs::create_dir(&real).expect("mkdir");
        std::fs::set_permissions(&real, std::fs::Permissions::from_mode(0o700)).expect("chmod");
        let link = tmp.path().join("link");
        symlink(&real, &link).expect("symlink");
        assert!(matches!(
            SessionDir::create(&link),
            Err(WorkDirError::NotPrivate(_))
        ));
    }

    #[test]
    fn will_not_overwrite_or_follow_an_existing_profile_path() {
        let tmp = tempfile::tempdir().expect("tempdir");
        let session = SessionDir::create(&tmp.path().join("root")).expect("create");
        let target = tmp.path().join("victim");
        symlink(&target, session.profile_path()).expect("symlink");
        assert!(session.write_profile(&profile()).is_err());
        assert!(!target.exists());
    }

    #[test]
    fn clear_stale_removes_leftovers_but_keeps_the_root() {
        let tmp = tempfile::tempdir().expect("tempdir");
        let root = tmp.path().join("root");
        let session = SessionDir::create(&root).expect("create");
        session.write_profile(&profile()).expect("write");
        let leftover = session.path().to_path_buf();
        std::mem::forget(session);
        clear_stale(&root).expect("clear");
        assert!(root.is_dir());
        assert!(!leftover.exists());
    }
}
