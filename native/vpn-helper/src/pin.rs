//! Optional pins: code directory hashes compiled into the helper.
//!
//! A pin narrows "signed by the team with this identifier" to "this exact
//! build". Packaging (#440) sets `AHRENA_VPN_ENGINE_CDHASH` and
//! `AHRENA_VPN_CLIENT_CDHASH` at build time. Unset, which happens only in
//! development and test builds, nothing is pinned and the team-plus-identifier
//! check stands alone.

use thiserror::Error;

const MAX_CDHASH_BYTES: usize = 64;

#[derive(Debug, Clone, PartialEq, Eq, Error)]
#[non_exhaustive]
pub enum PinError {
    #[error("a pinned cdhash is not hexadecimal of a sensible length")]
    Malformed,
    #[error("this build has a team id but no cdhash pin")]
    Required,
}

/// The cdhashes a build accepts. Empty means pinning is off.
#[derive(Debug, Clone, Default, PartialEq, Eq)]
pub struct Pins(Vec<Vec<u8>>);

impl Pins {
    /// Parse hex values separated by commas or whitespace, one per
    /// architecture or per accepted build. Blank text turns pinning off.
    pub fn parse(text: &str) -> Result<Self, PinError> {
        let mut hashes = Vec::new();
        for item in text.split(|c: char| c == ',' || c.is_whitespace()) {
            if item.is_empty() {
                continue;
            }
            hashes.push(decode_hex(item)?);
        }
        Ok(Self(hashes))
    }

    /// Refuse an empty list in a build that has a team id: a signed build
    /// that does not pin must not start. Without a team id (development and
    /// tests) an empty list is allowed.
    pub fn require_when_signed(&self, team_id: &str) -> Result<(), PinError> {
        if team_id.trim().is_empty() || self.is_enforced() {
            Ok(())
        } else {
            Err(PinError::Required)
        }
    }

    pub fn is_enforced(&self) -> bool {
        !self.0.is_empty()
    }

    /// Whether `cdhash` may run. With no pins, anything does.
    pub fn allows(&self, cdhash: &[u8]) -> bool {
        !self.is_enforced() || self.0.iter().any(|pin| pin == cdhash)
    }
}

fn decode_hex(text: &str) -> Result<Vec<u8>, PinError> {
    if text.is_empty() || text.len() & 1 == 1 || text.len() / 2 > MAX_CDHASH_BYTES {
        return Err(PinError::Malformed);
    }
    text.as_bytes()
        .chunks(2)
        .map(|pair| {
            let digits = std::str::from_utf8(pair).map_err(|_not_utf8| PinError::Malformed)?;
            u8::from_str_radix(digits, 16).map_err(|_not_hex| PinError::Malformed)
        })
        .collect()
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn a_signed_build_refuses_an_empty_pin_list() {
        let none = Pins::parse(" , ").expect("blank");
        assert_eq!(
            none.require_when_signed("ABCDE12345"),
            Err(PinError::Required)
        );
        let some = Pins::parse("ab12").expect("pin");
        assert_eq!(some.require_when_signed("ABCDE12345"), Ok(()));
    }

    #[test]
    fn an_unsigned_build_may_have_no_pins() {
        let none = Pins::default();
        assert_eq!(none.require_when_signed(""), Ok(()));
        assert_eq!(none.require_when_signed("  "), Ok(()));
    }

    #[test]
    fn blank_text_turns_pinning_off_and_anything_is_allowed() {
        for text in ["", "  ", " , ,"] {
            let pins = Pins::parse(text).expect("blank");
            assert!(!pins.is_enforced());
            assert!(pins.allows(b"anything"));
        }
    }

    #[test]
    fn a_list_of_hex_pins_allows_exactly_those_hashes() {
        let pins = Pins::parse("0aff, 10 20").expect("pins");
        assert!(pins.is_enforced());
        assert!(pins.allows(&[0x0a, 0xff]));
        assert!(pins.allows(&[0x10]));
        assert!(pins.allows(&[0x20]));
        assert!(!pins.allows(&[0x0a]));
        assert!(!pins.allows(&[]));
    }

    #[test]
    fn malformed_pins_are_an_error_not_pinning_off() {
        for text in ["zz", "abc", "0g", &"ab".repeat(MAX_CDHASH_BYTES + 1)] {
            assert_eq!(Pins::parse(text), Err(PinError::Malformed), "{text:?}");
        }
    }
}
