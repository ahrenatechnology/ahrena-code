//! Picks the platform's real implementations of the traits the helper
//! owns. Kept apart from `peer` so that module does not depend on the
//! platform code that depends on it.

use crate::peer::CodeSignature;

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

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_checker_exists_exactly_where_the_security_framework_does() {
        assert_eq!(system_code_signature().is_some(), cfg!(target_os = "macos"));
    }
}
