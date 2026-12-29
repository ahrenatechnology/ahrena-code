//! Notice that an app update replaced this helper's executable, and leave so
//! launchd starts the current one.
//!
//! The running process keeps the engine pins of the build it came from, so
//! after an update it would refuse the engine the new bundle ships.

use std::fs;
use std::io;
use std::os::unix::fs::MetadataExt;
use std::path::{Path, PathBuf};
use std::sync::{Arc, Mutex, MutexGuard};
use std::thread;
use std::time::Duration;

use crate::log::Logger;
use crate::supervisor::{Supervisor, SupervisorError};

/// Whether the executable this process runs was replaced on disk.
pub trait ExecutableImage: Send + Sync {
    fn is_replaced(&self) -> bool;
}

/// How the process ends. Injected so the decision can be tested.
pub trait ProcessExit: Send + Sync {
    fn exit(&self);
}

/// What tells one file at a path from the next. A replaced app bundle brings
/// a new inode; size and modification time cover a rewrite in place.
#[derive(Debug, PartialEq, Eq)]
struct Identity {
    device: u64,
    inode: u64,
    size: u64,
    modified: (i64, i64),
}

impl Identity {
    fn of(path: &Path) -> io::Result<Self> {
        let meta = fs::metadata(path)?;
        Ok(Self {
            device: meta.dev(),
            inode: meta.ino(),
            size: meta.size(),
            modified: (meta.mtime(), meta.mtime_nsec()),
        })
    }
}

/// The executable file as it was when the process started.
pub struct FileImage {
    path: PathBuf,
    started: Identity,
}

impl FileImage {
    /// Remember the file at `path`, the running executable.
    pub fn record(path: &Path) -> io::Result<Self> {
        Ok(Self {
            path: path.to_path_buf(),
            started: Identity::of(path)?,
        })
    }
}

impl ExecutableImage for FileImage {
    /// A path with nothing readable at it is not a replacement: launchd would
    /// have nothing to start, so the helper stays until a file appears.
    fn is_replaced(&self) -> bool {
        Identity::of(&self.path).is_ok_and(|now| now != self.started)
    }
}

#[derive(Default)]
struct Watch {
    /// Latched: once replaced, the helper does not go back to serving.
    replaced: bool,
    /// Refusals whose reply is still being written.
    unanswered: usize,
}

/// Decides when a replaced helper leaves. Starts and the decision to exit
/// share one lock, so the helper never exits while an engine is being started.
pub struct Retirement {
    image: Box<dyn ExecutableImage>,
    supervisor: Arc<Supervisor>,
    exit: Box<dyn ProcessExit>,
    logger: Logger,
    watch: Mutex<Watch>,
}

/// What became of a start request.
#[non_exhaustive]
pub enum StartOutcome<'a> {
    /// The helper is current and the supervisor answered.
    Ran(Result<(), SupervisorError>),
    /// The helper is replaced. Hold this until the refusal is written.
    Refused(ReplyHold<'a>),
}

/// Keeps the process alive while a refusal is being answered. Dropping the
/// last one lets an idle helper exit.
pub struct ReplyHold<'a> {
    retirement: &'a Retirement,
}

impl Drop for ReplyHold<'_> {
    fn drop(&mut self) {
        let mut watch = self.retirement.lock();
        watch.unanswered = watch.unanswered.saturating_sub(1);
        self.retirement.exit_when_idle(&mut watch);
    }
}

impl Retirement {
    pub fn new(
        image: Box<dyn ExecutableImage>,
        supervisor: Arc<Supervisor>,
        exit: Box<dyn ProcessExit>,
        logger: Logger,
    ) -> Self {
        Self {
            image,
            supervisor,
            exit,
            logger,
            watch: Mutex::default(),
        }
    }

    /// Start a session, unless this helper has been replaced. A replaced
    /// helper refuses, and stops an engine that holds no tunnel, since the
    /// caller wants a new session and only the current helper can start it.
    pub fn start(&self, profile: &str) -> StartOutcome<'_> {
        let mut watch = self.lock();
        if self.notice(&mut watch) {
            if self.supervisor.stop_unless_connected() {
                self.logger.info(
                    "stopping an engine that is not connected so the current helper can start",
                );
            }
            watch.unanswered += 1;
            return StartOutcome::Refused(ReplyHold { retirement: self });
        }
        StartOutcome::Ran(self.supervisor.start(profile))
    }

    /// Ask to exit if the helper is replaced and has nothing left to do.
    /// Returns whether it asked.
    pub fn exit_if_due(&self) -> bool {
        self.exit_when_idle(&mut self.lock())
    }

    /// Check on a background thread every `every`, until the exit is due.
    pub fn watch(self: Arc<Self>, every: Duration) {
        thread::spawn(move || {
            loop {
                thread::sleep(every);
                if self.exit_if_due() {
                    return;
                }
            }
        });
    }

    fn lock(&self) -> MutexGuard<'_, Watch> {
        self.watch.lock().unwrap_or_else(|e| e.into_inner())
    }

    fn notice(&self, watch: &mut Watch) -> bool {
        watch.replaced = watch.replaced || self.image.is_replaced();
        watch.replaced
    }

    fn exit_when_idle(&self, watch: &mut Watch) -> bool {
        if !self.notice(watch) || watch.unanswered > 0 || self.supervisor.is_running() {
            return false;
        }
        self.logger
            .info("executable replaced; exiting so launchd starts the current helper");
        self.exit.exit();
        true
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::fs;

    fn installed(dir: &Path) -> (PathBuf, FileImage) {
        let path = dir.join("helper");
        fs::write(&path, b"old build").expect("write");
        let image = FileImage::record(&path).expect("record");
        (path, image)
    }

    /// Put a new file at `path` the way an update does: a new inode.
    fn replace(path: &Path, content: &[u8]) {
        let next = path.with_extension("next");
        fs::write(&next, content).expect("write");
        fs::rename(&next, path).expect("rename");
    }

    #[test]
    fn an_untouched_executable_is_not_replaced() {
        let dir = tempfile::tempdir().expect("tempdir");
        let (_path, image) = installed(dir.path());
        assert!(!image.is_replaced());
    }

    #[test]
    fn a_new_file_of_the_same_size_at_the_path_is_a_replacement() {
        let dir = tempfile::tempdir().expect("tempdir");
        let (path, image) = installed(dir.path());
        replace(&path, b"new build");
        assert!(image.is_replaced());
    }

    #[test]
    fn an_executable_rewritten_in_place_is_a_replacement() {
        let dir = tempfile::tempdir().expect("tempdir");
        let (path, image) = installed(dir.path());
        fs::write(&path, b"a longer new build").expect("write");
        assert!(image.is_replaced());
    }

    #[test]
    fn a_missing_executable_counts_only_once_another_appears() {
        let dir = tempfile::tempdir().expect("tempdir");
        let (path, image) = installed(dir.path());
        fs::rename(&path, path.with_extension("old")).expect("move away");
        assert!(!image.is_replaced(), "there is nothing to start yet");
        fs::write(&path, b"the new build").expect("write");
        assert!(image.is_replaced());
    }
}
