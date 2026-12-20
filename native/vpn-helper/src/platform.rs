//! Picks the platform's real implementations of the traits the helper
//! owns. Kept apart from `peer` so that module does not depend on the
//! platform code that depends on it.

use crate::engine_install::EngineSignature;
use crate::engine_path::EngineError;
use crate::peer::CodeSignature;
use crate::pin::Pins;

/// The platform's real signature checker, or `None` where there is none.
/// Without one the helper refuses to start rather than accept every caller.
pub fn system_code_signature() -> Option<Box<dyn CodeSignature>> {
    #[cfg(target_os = "macos")]
    {
        Some(Box::new(crate::peer_macos::SystemCodeSignature))
    }
    #[cfg(not(target_os = "macos"))]
    {
        None
    }
}

/// The platform's real check of the engine's signature, or `None` where
/// there is none. Without one the helper refuses to start.
pub fn system_engine_signature(
    team_id: &str,
    engine_identifier: &str,
    pins: Pins,
) -> Option<Result<Box<dyn EngineSignature>, EngineError>> {
    #[cfg(target_os = "macos")]
    {
        Some(
            crate::engine_macos::StaticCodeSignature::for_team(team_id, engine_identifier, pins)
                .map(|checker| Box::new(checker) as Box<dyn EngineSignature>),
        )
    }
    #[cfg(not(target_os = "macos"))]
    {
        let _ = (team_id, engine_identifier, pins);
        None
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_checker_exists_exactly_where_the_security_framework_does() {
        assert_eq!(system_code_signature().is_some(), cfg!(target_os = "macos"));
        assert_eq!(
            system_engine_signature(
                "ABCDE12345",
                "technology.ahrena.code.openvpn",
                Pins::default()
            )
            .is_some(),
            cfg!(target_os = "macos")
        );
    }
}
