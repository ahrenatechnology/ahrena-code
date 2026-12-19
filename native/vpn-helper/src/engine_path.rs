//! Where the bundled engine lives, derived from the helper's own location.

use std::ffi::OsStr;
use std::fs;
use std::os::unix::fs::MetadataExt;
use std::path::{Path, PathBuf};

use thiserror::Error;

/// Engine location relative to the app bundle's `Contents` directory.
pub const ENGINE_RELATIVE_TO_CONTENTS: &str = "Resources/vpn/openvpn";

#[derive(Debug, Error, PartialEq, Eq)]
#[non_exhaustive]
pub enum EngineError {
    #[error("helper is not inside an app bundle (expected Contents/MacOS/<helper>)")]
    NotInBundle,
    #[error("bundled engine is missing or is not a regular file")]
    Missing,
    #[error("bundled engine is a symlink")]
    Symlink,
    #[error("bundled engine is writable by group or others")]
    Writable,
    #[error("the installed engine or one of its directories is not owned by root")]
    NotOwned,
    #[error("the installed engine or one of its directories can be written by others")]
    UnsafeAncestor,
    #[error("the engine's code signature is not valid for this team")]
    SignatureInvalid,
    #[error("the engine's empty directory is not empty")]
    ScratchNotEmpty,
    #[error("the engine does not run with the hardened runtime")]
    NotHardened,
    #[error("the engine holds an entitlement that allows code injection")]
    ForbiddenEntitlement,
    #[error("the engine is not the pinned build")]
    NotPinned,
    #[error("could not install the engine ({0:?})")]
    Install(std::io::ErrorKind),
}

/// The one executable the helper may start.
#[derive(Debug, Clone, PartialEq, Eq)]
pub struct EnginePath(PathBuf);

impl EnginePath {
    /// A path the engine guard has already checked.
    pub(crate) fn from_checked(path: PathBuf) -> Self {
        Self(path)
    }

    pub fn as_path(&self) -> &Path {
        &self.0
    }
}

/// Derive and check the engine path from the helper's own executable path.
///
/// The helper must be `<bundle>/Contents/MacOS/<name>`; the engine is then
/// `<bundle>/Contents/Resources/vpn/openvpn`. Nothing a caller sends takes
/// part in this.
pub fn locate_engine(helper_exe: &Path) -> Result<EnginePath, EngineError> {
    let macos_dir = helper_exe.parent().ok_or(EngineError::NotInBundle)?;
    let contents = macos_dir.parent().ok_or(EngineError::NotInBundle)?;
    if macos_dir.file_name() != Some(OsStr::new("MacOS"))
        || contents.file_name() != Some(OsStr::new("Contents"))
    {
        return Err(EngineError::NotInBundle);
    }
    check_engine_file(&contents.join(ENGINE_RELATIVE_TO_CONTENTS))
}

/// Check a candidate engine file: a regular file, not a symlink, executable
/// and not writable by group or others. Returns its canonical path.
pub fn check_engine_file(candidate: &Path) -> Result<EnginePath, EngineError> {
    let meta = fs::symlink_metadata(candidate).map_err(|_unreadable| EngineError::Missing)?;
    if meta.file_type().is_symlink() {
        return Err(EngineError::Symlink);
    }
    if !meta.file_type().is_file() || meta.mode() & 0o111 == 0 {
        return Err(EngineError::Missing);
    }
    if meta.mode() & 0o022 != 0 {
        return Err(EngineError::Writable);
    }
    let canonical = candidate
        .canonicalize()
        .map_err(|_unreadable| EngineError::Missing)?;
    Ok(EnginePath(canonical))
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::os::unix::fs::{PermissionsExt, symlink};

    struct Bundle {
        _tmp: tempfile::TempDir,
        helper: PathBuf,
        engine: PathBuf,
    }

    fn bundle() -> Bundle {
        let tmp = tempfile::tempdir().expect("tempdir");
        let contents = tmp.path().join("Ahrena.app/Contents");
        let helper = contents.join("MacOS/ahrena-vpn-helper");
        let engine = contents.join(ENGINE_RELATIVE_TO_CONTENTS);
        std::fs::create_dir_all(helper.parent().expect("parent")).expect("mkdir");
        std::fs::create_dir_all(engine.parent().expect("parent")).expect("mkdir");
        std::fs::write(&helper, b"").expect("helper");
        std::fs::write(&engine, b"#!/bin/sh\n").expect("engine");
        std::fs::set_permissions(&engine, std::fs::Permissions::from_mode(0o755)).expect("chmod");
        Bundle {
            _tmp: tmp,
            helper,
            engine,
        }
    }

    #[test]
    fn derives_the_engine_next_to_the_helper_in_the_bundle() {
        let b = bundle();
        let found = locate_engine(&b.helper).expect("engine");
        assert_eq!(
            found.as_path(),
            b.engine.canonicalize().expect("canonical").as_path()
        );
    }

    #[test]
    fn refuses_a_helper_that_is_not_in_contents_macos() {
        let b = bundle();
        let elsewhere = b
            .helper
            .parent()
            .expect("parent")
            .parent()
            .expect("parent")
            .join("helper");
        std::fs::write(&elsewhere, b"").expect("helper");
        assert_eq!(locate_engine(&elsewhere), Err(EngineError::NotInBundle));
        assert_eq!(locate_engine(Path::new("/")), Err(EngineError::NotInBundle));
    }

    #[test]
    fn refuses_a_missing_engine() {
        let b = bundle();
        std::fs::remove_file(&b.engine).expect("rm");
        assert_eq!(locate_engine(&b.helper), Err(EngineError::Missing));
    }

    #[test]
    fn refuses_a_symlinked_engine() {
        let b = bundle();
        let real = b.engine.with_file_name("real");
        std::fs::rename(&b.engine, &real).expect("mv");
        symlink(&real, &b.engine).expect("symlink");
        assert_eq!(locate_engine(&b.helper), Err(EngineError::Symlink));
    }

    #[test]
    fn refuses_an_engine_others_can_write() {
        let b = bundle();
        std::fs::set_permissions(&b.engine, std::fs::Permissions::from_mode(0o775)).expect("chmod");
        assert_eq!(locate_engine(&b.helper), Err(EngineError::Writable));
    }
}
