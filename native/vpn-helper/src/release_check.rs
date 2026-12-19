//! The rule that a signed build must pin. Standard library only, because
//! `build.rs` includes this file to apply the rule at compile time and the
//! library tests it.
//!
//! A build that bakes in a team id is a release build. In it, an unset or
//! blank cdhash pin would silently drop the "this exact build" check, so the
//! build stops instead. Builds with no team id (development and tests) may
//! leave the pins off.

pub const ENGINE_PIN_VAR: &str = "AHRENA_VPN_ENGINE_CDHASH";
pub const CLIENT_PIN_VAR: &str = "AHRENA_VPN_CLIENT_CDHASH";

/// The pin variables a build with `team_id` must set but did not.
pub fn missing_pins(team_id: &str, engine: &str, client: &str) -> Vec<&'static str> {
    if team_id.trim().is_empty() {
        return Vec::new();
    }
    let blank = |list: &str| list.chars().all(|c| c == ',' || c.is_whitespace());
    let mut missing = Vec::new();
    if blank(engine) {
        missing.push(ENGINE_PIN_VAR);
    }
    if blank(client) {
        missing.push(CLIENT_PIN_VAR);
    }
    missing
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_build_with_a_team_id_must_set_both_pins() {
        assert_eq!(
            missing_pins("ABCDE12345", "", ""),
            [ENGINE_PIN_VAR, CLIENT_PIN_VAR]
        );
        assert_eq!(missing_pins("ABCDE12345", "ab12", ""), [CLIENT_PIN_VAR]);
        assert_eq!(missing_pins("ABCDE12345", "", "cd34"), [ENGINE_PIN_VAR]);
    }

    #[test]
    fn a_blank_pin_counts_as_missing() {
        assert_eq!(
            missing_pins("ABCDE12345", "  ", " , "),
            [ENGINE_PIN_VAR, CLIENT_PIN_VAR]
        );
    }

    #[test]
    fn a_build_with_both_pins_is_complete() {
        assert!(missing_pins("ABCDE12345", "ab12", "cd34 ef56").is_empty());
    }

    #[test]
    fn a_build_with_no_team_id_may_leave_the_pins_off() {
        assert!(missing_pins("", "", "").is_empty());
        assert!(missing_pins("  ", "", "").is_empty());
    }
}
