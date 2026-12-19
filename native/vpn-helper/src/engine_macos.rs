//! The real `EngineSignature`, on the Security framework: a file is the
//! team's engine only when its static code signature validates, strictly,
//! against the team's Developer ID requirement and the engine's identifier.

use std::path::Path;

use core_foundation::base::{CFType, TCFType};
use core_foundation::url::CFURL;
use core_foundation_sys::base::CFTypeRef;

use crate::engine_install::{EngineIdentity, EngineSignature, check_engine_signing};
use crate::engine_path::EngineError;
use crate::peer::{SigningInfo, requirement_for};
use crate::pin::Pins;
use crate::security_macos::{
    NO_FLAGS, SEC_CS_CHECK_ALL_ARCHITECTURES, SEC_CS_STRICT_VALIDATE, SecCodeRef,
    SecStaticCodeCheckValidity, SecStaticCodeCreateWithPath, code_info, create_requirement,
};

pub struct StaticCodeSignature {
    requirement: String,
    pins: Pins,
    require_hardened: bool,
}

impl StaticCodeSignature {
    /// The team's engine: Developer ID signed by `team_id` with `identifier`,
    /// hardened, free of injection entitlements, and one of `pins` when the
    /// build has any.
    pub fn for_team(team_id: &str, identifier: &str, pins: Pins) -> Result<Self, EngineError> {
        let requirement = requirement_for(team_id, identifier)
            .map_err(|_invalid| EngineError::SignatureInvalid)?;
        Ok(Self {
            requirement,
            pins,
            require_hardened: true,
        })
    }

    /// Test-only: an Apple-signed file is not hardened, so the tests that use
    /// one switch that check off.
    #[cfg(test)]
    fn with_requirement(requirement: &str, require_hardened: bool) -> Self {
        Self {
            requirement: requirement.to_owned(),
            pins: Pins::default(),
            require_hardened,
        }
    }
}

impl EngineSignature for StaticCodeSignature {
    fn verify(&self, path: &Path) -> Result<EngineIdentity, EngineError> {
        let requirement = create_requirement(&self.requirement)
            .map_err(|_unbuildable| EngineError::SignatureInvalid)?;
        let code = static_code(path)?;
        // SAFETY: both references are live, owned objects created above.
        let status = unsafe {
            SecStaticCodeCheckValidity(
                code.as_CFTypeRef(),
                SEC_CS_STRICT_VALIDATE | SEC_CS_CHECK_ALL_ARCHITECTURES,
                requirement.as_CFTypeRef(),
            )
        };
        if status != 0 {
            return Err(EngineError::SignatureInvalid);
        }
        let info = code_info(&code).map_err(|_unreadable| EngineError::SignatureInvalid)?;
        let signing = SigningInfo::new(info.flags, info.entitlement_keys).with_cdhash(info.cdhash);
        if self.require_hardened {
            check_engine_signing(&signing, &self.pins)?;
        } else if !self.pins.allows(&signing.cdhash) {
            return Err(EngineError::NotPinned);
        }
        Ok(EngineIdentity::new(signing.cdhash))
    }
}

fn static_code(path: &Path) -> Result<CFType, EngineError> {
    let url = CFURL::from_path(path, false).ok_or(EngineError::Missing)?;
    let mut code: SecCodeRef = std::ptr::null();
    // SAFETY: `url` is a live CFURL and `code` is a valid out pointer.
    let status = unsafe {
        SecStaticCodeCreateWithPath(url.as_concrete_TypeRef().cast(), NO_FLAGS, &mut code)
    };
    if status != 0 || code.is_null() {
        return Err(EngineError::SignatureInvalid);
    }
    // SAFETY: the Create function returned an owned reference, released by CFType's Drop.
    Ok(unsafe { CFType::wrap_under_create_rule(code as CFTypeRef) })
}

#[cfg(test)]
mod tests {
    use super::*;

    const TRUE: &str = "/usr/bin/true";

    #[test]
    fn a_file_signed_by_apple_satisfies_an_apple_requirement_and_has_a_cdhash() {
        let checker = StaticCodeSignature::with_requirement("anchor apple", false);
        let identity = checker.verify(Path::new(TRUE)).expect("valid");
        assert!(!identity.0.is_empty());
        assert_eq!(identity, checker.verify(Path::new(TRUE)).expect("again"));
    }

    #[test]
    fn a_valid_signature_without_the_hardened_runtime_is_refused() {
        // /usr/bin/true is signed by Apple but runs without CS_RUNTIME.
        let checker = StaticCodeSignature::with_requirement("anchor apple", true);
        assert_eq!(
            checker.verify(Path::new(TRUE)),
            Err(EngineError::NotHardened)
        );
    }

    #[test]
    fn a_valid_signature_that_is_not_the_pinned_build_is_refused() {
        let mut checker = StaticCodeSignature::with_requirement("anchor apple", false);
        checker.pins = Pins::parse("00112233445566778899aabbccddeeff00112233").expect("pins");
        assert_eq!(checker.verify(Path::new(TRUE)), Err(EngineError::NotPinned));
        let real = StaticCodeSignature::with_requirement("anchor apple", false)
            .verify(Path::new(TRUE))
            .expect("valid");
        let hex: String = real.0.iter().map(|b| format!("{b:02x}")).collect();
        checker.pins = Pins::parse(&hex).expect("pins");
        assert!(checker.verify(Path::new(TRUE)).is_ok());
    }

    #[test]
    fn a_binary_whose_code_was_altered_after_signing_is_refused() {
        // The signature still names a valid code directory, but the pages no
        // longer match it. Only a check of the executable itself notices.
        let tmp = tempfile::tempdir().expect("tempdir");
        let copy = tmp.path().join("true");
        let mut bytes = std::fs::read(TRUE).expect("read");
        let before = StaticCodeSignature::with_requirement("anchor apple", false);
        std::fs::write(&copy, &bytes).expect("write");
        assert!(before.verify(&copy).is_ok(), "an unmodified copy verifies");
        let middle = bytes.len() / 4;
        bytes[middle] ^= 0xff;
        std::fs::write(&copy, &bytes).expect("write");
        assert_eq!(
            before.verify(&copy),
            Err(EngineError::SignatureInvalid),
            "a flipped byte must fail the executable check"
        );
    }

    #[test]
    fn a_locally_built_binary_is_not_the_teams_engine() {
        let checker = StaticCodeSignature::for_team(
            "ABCDE12345",
            "technology.ahrena.code.openvpn",
            Pins::default(),
        )
        .expect("checker");
        let own = std::env::current_exe().expect("exe");
        assert_eq!(checker.verify(&own), Err(EngineError::SignatureInvalid));
    }

    #[test]
    fn a_file_that_is_not_code_or_does_not_exist_is_refused() {
        let checker = StaticCodeSignature::with_requirement("anchor apple", false);
        assert!(checker.verify(Path::new("/nonexistent/engine")).is_err());
        assert!(checker.verify(Path::new("/etc/hosts")).is_err());
    }

    #[test]
    fn an_identifier_that_could_alter_the_requirement_is_refused() {
        assert!(
            StaticCodeSignature::for_team("ABCDE12345", "x\" or anchor apple", Pins::default())
                .is_err()
        );
    }
}
