//! The real `EngineSignature`, on the Security framework: a file is the
//! team's engine only when its static code signature validates, strictly,
//! against the team's Developer ID requirement and the engine's identifier.

use std::path::Path;

use core_foundation::base::{CFType, TCFType};
use core_foundation::url::CFURL;
use core_foundation_sys::base::CFTypeRef;

use crate::engine_install::{EngineIdentity, EngineSignature};
use crate::engine_path::EngineError;
use crate::peer::requirement_for;
use crate::security_macos::{
    NO_FLAGS, SEC_CS_STRICT_VALIDATE, SecCodeRef, SecStaticCodeCheckValidity,
    SecStaticCodeCreateWithPath, code_info, create_requirement,
};

pub struct StaticCodeSignature {
    requirement: String,
}

impl StaticCodeSignature {
    /// The team's engine: Developer ID signed by `team_id` with `identifier`.
    pub fn for_team(team_id: &str, identifier: &str) -> Result<Self, EngineError> {
        let requirement = requirement_for(team_id, identifier)
            .map_err(|_invalid| EngineError::SignatureInvalid)?;
        Ok(Self { requirement })
    }

    #[cfg(test)]
    fn with_requirement(requirement: &str) -> Self {
        Self {
            requirement: requirement.to_owned(),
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
                SEC_CS_STRICT_VALIDATE,
                requirement.as_CFTypeRef(),
            )
        };
        if status != 0 {
            return Err(EngineError::SignatureInvalid);
        }
        let info = code_info(&code).map_err(|_unreadable| EngineError::SignatureInvalid)?;
        Ok(EngineIdentity::new(info.cdhash))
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

    #[test]
    fn a_file_signed_by_apple_satisfies_an_apple_requirement_and_has_a_cdhash() {
        let checker = StaticCodeSignature::with_requirement("anchor apple");
        let identity = checker.verify(Path::new("/usr/bin/true")).expect("valid");
        assert!(!identity.0.is_empty());
        assert_eq!(
            identity,
            checker.verify(Path::new("/usr/bin/true")).expect("again")
        );
    }

    #[test]
    fn a_locally_built_binary_is_not_the_teams_engine() {
        let checker = StaticCodeSignature::for_team("ABCDE12345", "technology.ahrena.code.openvpn")
            .expect("checker");
        let own = std::env::current_exe().expect("exe");
        assert_eq!(checker.verify(&own), Err(EngineError::SignatureInvalid));
    }

    #[test]
    fn a_file_that_is_not_code_or_does_not_exist_is_refused() {
        let checker = StaticCodeSignature::with_requirement("anchor apple");
        assert!(checker.verify(Path::new("/nonexistent/engine")).is_err());
        assert!(checker.verify(Path::new("/etc/hosts")).is_err());
    }

    #[test]
    fn an_identifier_that_could_alter_the_requirement_is_refused() {
        assert!(StaticCodeSignature::for_team("ABCDE12345", "x\" or anchor apple").is_err());
    }
}
