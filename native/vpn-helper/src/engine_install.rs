//! Runs only a verified, root-owned copy of the bundled engine.
//!
//! The engine inside the app bundle belongs to whoever installed the app, so
//! that user can replace it at any time. The helper therefore checks the
//! bundled engine's code signature, copies it into a directory only root can
//! write, and executes the copy. Before every start it checks again that the
//! copy and each directory above it are root's and not writable by others,
//! and that the copy's signature is still valid.

use std::fs::{self, DirBuilder, File, OpenOptions};
use std::io;
use std::os::unix::fs::{DirBuilderExt, MetadataExt, OpenOptionsExt, PermissionsExt};
use std::path::{Path, PathBuf};

use crate::engine_path::{EngineError, EnginePath};
use crate::peer::{PeerError, SigningInfo};
use crate::pin::Pins;

/// File name of the installed copy.
pub const INSTALLED_NAME: &str = "openvpn";
const DIR_MODE: u32 = 0o755;
const FILE_MODE: u32 = 0o755;

/// Identifies one exact build of the engine: its code directory hash.
#[derive(Debug, Clone, PartialEq, Eq)]
#[non_exhaustive]
pub struct EngineIdentity(pub Vec<u8>);

impl EngineIdentity {
    pub fn new(cdhash: Vec<u8>) -> Self {
        Self(cdhash)
    }
}

/// Checks a file's code signature against the team and the engine's
/// identifier. The real check is on the Security framework.
pub trait EngineSignature: Send + Sync {
    fn verify(&self, path: &Path) -> Result<EngineIdentity, EngineError>;
}

/// What a signature that validated must also show before the engine runs:
/// hardened runtime, no injection entitlement, and the pinned cdhash when the
/// build has one. Portable, so every platform tests it; the macOS check calls it.
pub fn check_engine_signing(info: &SigningInfo, pins: &Pins) -> Result<(), EngineError> {
    info.check_hardened().map_err(|error| match error {
        PeerError::ForbiddenEntitlement => EngineError::ForbiddenEntitlement,
        _ => EngineError::NotHardened,
    })?;
    if pins.allows(&info.cdhash) {
        Ok(())
    } else {
        Err(EngineError::NotPinned)
    }
}

/// Which owners the helper accepts for the installed copy and its parents.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EnginePolicy {
    trusted_uids: Vec<u32>,
}

impl EnginePolicy {
    /// Production: only root.
    pub fn root_only() -> Self {
        Self {
            trusted_uids: vec![0],
        }
    }

    /// Root and one more user. Used by tests that cannot run as root.
    pub fn trusting(uid: u32) -> Self {
        Self {
            trusted_uids: vec![0, uid],
        }
    }

    fn trusts(&self, uid: u32) -> bool {
        self.trusted_uids.contains(&uid)
    }
}

/// Name of the empty root-owned directory the engine's OpenSSL is pointed at
/// for modules and engines, so it can load nothing from anywhere else.
pub const EMPTY_DIR_NAME: &str = "empty";

/// The engine to run and the directory to give its OpenSSL.
#[derive(Debug, Clone, PartialEq, Eq)]
#[non_exhaustive]
pub struct PreparedEngine {
    engine: EnginePath,
    empty_dir: PathBuf,
}

impl PreparedEngine {
    pub fn as_path(&self) -> &Path {
        self.engine.as_path()
    }

    pub fn empty_dir(&self) -> &Path {
        &self.empty_dir
    }
}

pub struct EngineGuard {
    bundled: EnginePath,
    install_dir: PathBuf,
    policy: EnginePolicy,
    signature: Box<dyn EngineSignature>,
}

impl EngineGuard {
    pub fn new(
        bundled: EnginePath,
        install_dir: PathBuf,
        policy: EnginePolicy,
        signature: Box<dyn EngineSignature>,
    ) -> Self {
        Self {
            bundled,
            install_dir,
            policy,
            signature,
        }
    }

    /// Verify the bundled engine, bring the installed copy up to date, check
    /// the copy and its parents, verify the copy, and return its path. The
    /// only path the helper ever executes.
    pub fn prepare(&self) -> Result<PreparedEngine, EngineError> {
        let wanted = self.signature.verify(self.bundled.as_path())?;
        self.ensure_dir(&self.install_dir)?;
        self.check_directories(&self.install_dir)?;
        let installed = self.install_dir.join(INSTALLED_NAME);
        if self.installed_identity(&installed).as_ref() != Some(&wanted) {
            self.install(&installed)?;
            let identity = self.installed_identity(&installed);
            if identity.as_ref() != Some(&wanted) {
                return Err(EngineError::SignatureInvalid);
            }
        }
        let canonical = installed
            .canonicalize()
            .map_err(|e| EngineError::Install(e.kind()))?;
        let empty_dir = self.prepare_empty_dir()?;
        Ok(PreparedEngine {
            engine: EnginePath::from_checked(canonical),
            empty_dir,
        })
    }

    /// The empty directory, created and checked like the engine's parents.
    fn prepare_empty_dir(&self) -> Result<PathBuf, EngineError> {
        let empty = self.install_dir.join(EMPTY_DIR_NAME);
        self.ensure_dir(&empty)?;
        self.check_directories(&empty)?;
        let mut entries = fs::read_dir(&empty).map_err(|e| EngineError::Install(e.kind()))?;
        if entries.next().is_some() {
            return Err(EngineError::ScratchNotEmpty);
        }
        empty
            .canonicalize()
            .map_err(|e| EngineError::Install(e.kind()))
    }

    /// The copy's identity when it exists, is trusted and verifies.
    fn installed_identity(&self, installed: &Path) -> Option<EngineIdentity> {
        self.check_trusted(installed).ok()?;
        self.signature.verify(installed).ok()
    }

    /// The file and every directory above it belong to a trusted owner and
    /// cannot be written by group or others.
    fn check_trusted(&self, installed: &Path) -> Result<(), EngineError> {
        let meta = fs::symlink_metadata(installed).map_err(|_missing| EngineError::Missing)?;
        if meta.file_type().is_symlink() {
            return Err(EngineError::Symlink);
        }
        if !meta.file_type().is_file() || meta.mode() & 0o111 == 0 {
            return Err(EngineError::Missing);
        }
        self.check_owner_and_mode(&meta, false)?;
        self.check_directories(installed)
    }

    /// `path`, resolved, and every directory above it are trusted.
    fn check_directories(&self, path: &Path) -> Result<(), EngineError> {
        let canonical = path
            .canonicalize()
            .map_err(|_missing| EngineError::Missing)?;
        let start = usize::from(!canonical.is_dir());
        for directory in canonical.ancestors().skip(start) {
            let meta = fs::symlink_metadata(directory).map_err(|_missing| EngineError::Missing)?;
            self.check_owner_and_mode(&meta, true)?;
        }
        Ok(())
    }

    fn check_owner_and_mode(
        &self,
        meta: &fs::Metadata,
        directory: bool,
    ) -> Result<(), EngineError> {
        if !self.policy.trusts(meta.uid()) {
            return Err(EngineError::NotOwned);
        }
        let others_write = meta.mode() & 0o022 != 0;
        // A sticky directory only lets owners replace their own entries.
        let sticky = directory && meta.mode() & 0o1000 != 0;
        if others_write && !sticky {
            return Err(EngineError::UnsafeAncestor);
        }
        Ok(())
    }

    /// Create `dir` and any missing parent as 0755, owned by root when the
    /// helper runs as root. An existing directory is left to `check_trusted`.
    fn ensure_dir(&self, dir: &Path) -> Result<(), EngineError> {
        match fs::symlink_metadata(dir) {
            Ok(meta) if meta.is_dir() => return Ok(()),
            Ok(_) => return Err(EngineError::Install(io::ErrorKind::AlreadyExists)),
            Err(e) if e.kind() == io::ErrorKind::NotFound => {}
            Err(e) => return Err(EngineError::Install(e.kind())),
        }
        if let Some(parent) = dir.parent() {
            self.ensure_dir(parent)?;
        }
        DirBuilder::new()
            .mode(DIR_MODE)
            .create(dir)
            .map_err(|e| EngineError::Install(e.kind()))?;
        fs::set_permissions(dir, fs::Permissions::from_mode(DIR_MODE))
            .map_err(|e| EngineError::Install(e.kind()))?;
        chown_root_if_root(dir).map_err(|e| EngineError::Install(e.kind()))
    }

    /// Write the copy to a temporary name without following links, then
    /// rename it over the installed name, so a start never sees half a file.
    fn install(&self, installed: &Path) -> Result<(), EngineError> {
        let temp = self
            .install_dir
            .join(format!(".{INSTALLED_NAME}.tmp-{}", std::process::id()));
        let result = self
            .write_copy(&temp)
            .and_then(|()| fs::rename(&temp, installed));
        if let Err(error) = result {
            let _ = fs::remove_file(&temp);
            return Err(EngineError::Install(error.kind()));
        }
        Ok(())
    }

    fn write_copy(&self, temp: &Path) -> io::Result<()> {
        let _ = fs::remove_file(temp);
        let mut source = open_no_follow(self.bundled.as_path())?;
        let mut target = OpenOptions::new()
            .write(true)
            .create_new(true)
            .mode(FILE_MODE)
            .custom_flags(libc::O_NOFOLLOW)
            .open(temp)?;
        io::copy(&mut source, &mut target)?;
        target.set_permissions(fs::Permissions::from_mode(FILE_MODE))?;
        chown_root_if_root(temp)?;
        target.sync_all()
    }
}

fn open_no_follow(path: &Path) -> io::Result<File> {
    OpenOptions::new()
        .read(true)
        .custom_flags(libc::O_NOFOLLOW)
        .open(path)
}

/// Give `path` to root:wheel. Only root can, and only root needs to: when the
/// helper does not run as root the owner check refuses the result.
fn chown_root_if_root(path: &Path) -> io::Result<()> {
    // SAFETY: geteuid has no preconditions and cannot fail.
    if unsafe { libc::geteuid() } != 0 {
        return Ok(());
    }
    std::os::unix::fs::chown(path, Some(0), Some(0))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::collections::hash_map::DefaultHasher;
    use std::hash::{Hash, Hasher};
    use std::sync::atomic::{AtomicBool, Ordering};
    use std::sync::{Arc, Mutex};

    /// Identity is a hash of the file's content; `reject` makes every
    /// verification fail.
    #[derive(Default)]
    struct FakeSignature {
        reject: AtomicBool,
        verified: Mutex<Vec<PathBuf>>,
    }

    impl EngineSignature for Arc<FakeSignature> {
        fn verify(&self, path: &Path) -> Result<EngineIdentity, EngineError> {
            self.verified.lock().expect("lock").push(path.to_owned());
            if self.reject.load(Ordering::SeqCst) {
                return Err(EngineError::SignatureInvalid);
            }
            let bytes = fs::read(path).map_err(|e| EngineError::Install(e.kind()))?;
            let mut hasher = DefaultHasher::new();
            bytes.hash(&mut hasher);
            Ok(EngineIdentity::new(hasher.finish().to_be_bytes().to_vec()))
        }
    }

    struct Fixture {
        _tmp: tempfile::TempDir,
        bundled: PathBuf,
        install_dir: PathBuf,
        signature: Arc<FakeSignature>,
        guard: EngineGuard,
    }

    fn me() -> u32 {
        // SAFETY: geteuid has no preconditions and cannot fail.
        unsafe { libc::geteuid() }
    }

    fn fixture_with(policy: EnginePolicy) -> Fixture {
        let tmp = tempfile::tempdir().expect("tempdir");
        let bundled = tmp.path().join("bundled-openvpn");
        fs::write(&bundled, b"#!/bin/sh\nexit 0\n").expect("write");
        fs::set_permissions(&bundled, fs::Permissions::from_mode(0o755)).expect("chmod");
        let install_dir = tmp.path().join("Library/vpn");
        let signature = Arc::new(FakeSignature::default());
        let engine = crate::engine_path::check_engine_file(&bundled).expect("engine");
        let guard = EngineGuard::new(
            engine,
            install_dir.clone(),
            policy,
            Box::new(signature.clone()),
        );
        Fixture {
            _tmp: tmp,
            bundled,
            install_dir,
            signature,
            guard,
        }
    }

    fn fixture() -> Fixture {
        fixture_with(EnginePolicy::trusting(me()))
    }

    fn times_verified(f: &Fixture, path: &Path) -> usize {
        f.signature
            .verified
            .lock()
            .expect("lock")
            .iter()
            .filter(|p| p.as_path() == path)
            .count()
    }

    #[test]
    fn an_engine_without_the_hardened_runtime_is_refused() {
        let info = SigningInfo::new(0x2, vec![]).with_cdhash(vec![1]);
        assert_eq!(
            check_engine_signing(&info, &Pins::default()),
            Err(EngineError::NotHardened)
        );
    }

    #[test]
    fn an_engine_with_an_injection_entitlement_is_refused() {
        for key in crate::peer::FORBIDDEN_ENTITLEMENTS {
            let info = SigningInfo::new(crate::peer::CS_RUNTIME, vec![key.into()]);
            assert_eq!(
                check_engine_signing(&info, &Pins::default()),
                Err(EngineError::ForbiddenEntitlement),
                "{key}"
            );
        }
    }

    #[test]
    fn a_pinned_build_accepts_only_its_cdhash() {
        let info = SigningInfo::new(crate::peer::CS_RUNTIME, vec![]).with_cdhash(vec![0xab]);
        let pins = Pins::parse("ab").expect("pins");
        assert_eq!(check_engine_signing(&info, &pins), Ok(()));
        let other = Pins::parse("cd").expect("pins");
        assert_eq!(
            check_engine_signing(&info, &other),
            Err(EngineError::NotPinned)
        );
        assert_eq!(check_engine_signing(&info, &Pins::default()), Ok(()));
    }

    #[test]
    fn hands_back_an_empty_directory_next_to_the_copy_that_is_checked_like_it() {
        let f = fixture();
        let prepared = f.guard.prepare().expect("prepare");
        let empty = prepared.empty_dir();
        assert_eq!(
            empty,
            f.install_dir
                .join(EMPTY_DIR_NAME)
                .canonicalize()
                .expect("canonical")
        );
        assert_eq!(fs::read_dir(empty).expect("dir").count(), 0);
        let mode = fs::metadata(empty).expect("meta").permissions().mode() & 0o7777;
        assert_eq!(mode, DIR_MODE);
    }

    #[test]
    fn refuses_an_empty_directory_that_has_something_in_it() {
        let f = fixture();
        f.guard.prepare().expect("first");
        fs::write(f.install_dir.join(EMPTY_DIR_NAME).join("evil.so"), b"x").expect("write");
        assert_eq!(f.guard.prepare(), Err(EngineError::ScratchNotEmpty));
    }

    #[test]
    fn refuses_an_empty_directory_others_can_write() {
        let f = fixture();
        f.guard.prepare().expect("first");
        let empty = f.install_dir.join(EMPTY_DIR_NAME);
        fs::set_permissions(&empty, fs::Permissions::from_mode(0o777)).expect("chmod");
        assert_eq!(f.guard.prepare(), Err(EngineError::UnsafeAncestor));
    }

    #[test]
    fn copies_the_engine_and_returns_the_copy_never_the_bundled_file() {
        let f = fixture();
        let path = f.guard.prepare().expect("prepare");
        let installed = f
            .install_dir
            .join(INSTALLED_NAME)
            .canonicalize()
            .expect("canonical");
        assert_eq!(path.as_path(), installed);
        assert_ne!(path.as_path(), f.bundled.canonicalize().expect("canonical"));
        assert_eq!(
            fs::read(&installed).expect("read"),
            fs::read(&f.bundled).expect("read")
        );
        let mode = fs::metadata(&installed).expect("meta").permissions().mode() & 0o7777;
        assert_eq!(mode, FILE_MODE);
        let dir_mode = fs::metadata(&f.install_dir)
            .expect("meta")
            .permissions()
            .mode()
            & 0o7777;
        assert_eq!(dir_mode, DIR_MODE);
    }

    #[test]
    fn verifies_the_bundled_engine_and_the_copy_before_every_start() {
        let f = fixture();
        let installed = f.install_dir.join(INSTALLED_NAME);
        f.guard.prepare().expect("first");
        f.guard.prepare().expect("second");
        // Two prepares, each looks at the bundled file and at the copy.
        assert!(times_verified(&f, f.guard.bundled.as_path()) >= 2);
        assert!(times_verified(&f, &installed) >= 2);
    }

    #[test]
    fn a_signature_that_stops_verifying_blocks_the_next_start() {
        let f = fixture();
        f.guard.prepare().expect("first");
        f.signature.reject.store(true, Ordering::SeqCst);
        assert_eq!(f.guard.prepare(), Err(EngineError::SignatureInvalid));
    }

    #[test]
    fn nothing_is_installed_when_the_bundled_signature_is_invalid() {
        let f = fixture();
        f.signature.reject.store(true, Ordering::SeqCst);
        assert_eq!(f.guard.prepare(), Err(EngineError::SignatureInvalid));
        assert!(!f.install_dir.join(INSTALLED_NAME).exists());
    }

    #[test]
    fn replaces_the_copy_when_the_bundled_engine_changes() {
        let f = fixture();
        f.guard.prepare().expect("first");
        fs::write(&f.bundled, b"#!/bin/sh\nexit 7\n").expect("update");
        let path = f.guard.prepare().expect("second");
        assert_eq!(
            fs::read(path.as_path()).expect("read"),
            b"#!/bin/sh\nexit 7\n"
        );
    }

    #[test]
    fn repairs_a_copy_that_was_tampered_with() {
        let f = fixture();
        let path = f.guard.prepare().expect("first");
        fs::write(path.as_path(), b"#!/bin/sh\necho owned\n").expect("tamper");
        let again = f.guard.prepare().expect("second");
        assert_eq!(
            fs::read(again.as_path()).expect("read"),
            fs::read(&f.bundled).expect("read")
        );
    }

    #[test]
    fn replaces_a_symlink_at_the_installed_name_without_touching_its_target() {
        let f = fixture();
        fs::create_dir_all(&f.install_dir).expect("mkdir");
        let victim = f.install_dir.join("victim");
        fs::write(&victim, b"keep me").expect("write");
        std::os::unix::fs::symlink(&victim, f.install_dir.join(INSTALLED_NAME)).expect("symlink");
        let path = f.guard.prepare().expect("prepare");
        assert_eq!(fs::read(&victim).expect("read"), b"keep me");
        assert_eq!(
            fs::read(path.as_path()).expect("read"),
            fs::read(&f.bundled).expect("read")
        );
    }

    #[test]
    fn refuses_a_copy_in_a_directory_others_can_write() {
        let f = fixture();
        f.guard.prepare().expect("first");
        fs::set_permissions(&f.install_dir, fs::Permissions::from_mode(0o777)).expect("chmod");
        assert_eq!(f.guard.prepare(), Err(EngineError::UnsafeAncestor));
    }

    #[test]
    fn refuses_a_copy_whose_ancestor_is_group_writable() {
        let f = fixture();
        f.guard.prepare().expect("first");
        let parent = f.install_dir.parent().expect("parent");
        fs::set_permissions(parent, fs::Permissions::from_mode(0o775)).expect("chmod");
        assert_eq!(f.guard.prepare(), Err(EngineError::UnsafeAncestor));
    }

    #[test]
    fn a_root_only_policy_refuses_files_that_belong_to_the_user() {
        if me() == 0 {
            return;
        }
        let f = fixture_with(EnginePolicy::root_only());
        assert!(f.guard.prepare().is_err());
    }
}
