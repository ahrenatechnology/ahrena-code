//! Who may talk to the helper: decide from the peer's code signature.
//!
//! The only accepted caller is the dedicated `vpn-helper-client` binary. It
//! is signed with the team's Developer ID, the hardened runtime and no
//! entitlements, so nothing can be injected into it, and it does nothing but
//! forward the app's requests. The main app is not trusted directly.

use std::os::unix::net::UnixStream;

use thiserror::Error;

use crate::pin::Pins;

/// Code-signing identifier of the dedicated client binary.
pub const CLIENT_IDENTIFIER: &str = "technology.ahrena.code.vpn-client";

/// `CS_RUNTIME`: the process runs with the hardened runtime.
pub const CS_RUNTIME: u32 = 0x1_0000;

/// Entitlements that let code be injected into a hardened process. A client
/// holding either is refused even when its signature is valid.
pub const FORBIDDEN_ENTITLEMENTS: [&str; 2] = [
    "com.apple.security.cs.disable-library-validation",
    "com.apple.security.cs.allow-dyld-environment-variables",
];

/// The kernel's audit token of the peer process (`audit_token_t`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[non_exhaustive]
pub struct PeerToken(pub [u32; 8]);

impl PeerToken {
    pub fn new(words: [u32; 8]) -> Self {
        Self(words)
    }

    /// The effective uid of the peer, from the audit token.
    pub fn euid(&self) -> u32 {
        self.0[1]
    }
}

/// What the helper reads from a running peer's signature.
#[derive(Debug, Clone, PartialEq, Eq)]
#[non_exhaustive]
pub struct SigningInfo {
    pub code_flags: u32,
    pub entitlement_keys: Vec<String>,
    /// The code directory hash of the running code.
    pub cdhash: Vec<u8>,
}

impl SigningInfo {
    pub fn new(code_flags: u32, entitlement_keys: Vec<String>) -> Self {
        Self {
            code_flags,
            entitlement_keys,
            cdhash: Vec::new(),
        }
    }

    #[must_use]
    pub fn with_cdhash(mut self, cdhash: Vec<u8>) -> Self {
        self.cdhash = cdhash;
        self
    }

    /// The hardened runtime is on and no entitlement allows code injection.
    /// Shared by the client check and the engine check.
    pub fn check_hardened(&self) -> Result<(), PeerError> {
        if self.code_flags & CS_RUNTIME == 0 {
            return Err(PeerError::NotHardened);
        }
        if self
            .entitlement_keys
            .iter()
            .any(|key| FORBIDDEN_ENTITLEMENTS.contains(&key.as_str()))
        {
            return Err(PeerError::ForbiddenEntitlement);
        }
        Ok(())
    }
}

#[derive(Debug, Clone, Error, PartialEq, Eq)]
#[non_exhaustive]
pub enum PeerError {
    #[error("team id must be 10 upper-case letters or digits")]
    InvalidTeamId,
    #[error("client identifier may hold only letters, digits, dots and hyphens")]
    InvalidClientIdentifier,
    #[error("no team id was configured at build time")]
    NoTeamId,
    #[error("peer's code signature does not satisfy the requirement")]
    NotSigned,
    #[error("peer does not run with the hardened runtime")]
    NotHardened,
    #[error("peer holds an entitlement that allows code injection")]
    ForbiddenEntitlement,
    #[error("peer is not the pinned build of the client")]
    NotPinned,
    #[error("peer does not run as the user logged in at the console")]
    NotConsoleUser,
    #[error("could not read the peer's identity: {0}")]
    Unavailable(String),
}

/// The platform calls that read and check a peer. The real implementation
/// uses the Security and SystemConfiguration frameworks; tests use a fake.
pub trait CodeSignature: Send + Sync {
    fn peer_token(&self, stream: &UnixStream) -> Result<PeerToken, PeerError>;
    fn satisfies(&self, token: &PeerToken, requirement: &str) -> Result<bool, PeerError>;
    fn signing_info(&self, token: &PeerToken) -> Result<SigningInfo, PeerError>;
    /// The uid of the user logged in at the console, if there is one.
    fn console_user_uid(&self) -> Result<u32, PeerError>;
}

const TEAM_ID_LEN: usize = 10;

fn is_team_id(text: &str) -> bool {
    text.len() == TEAM_ID_LEN
        && text
            .bytes()
            .all(|b| b.is_ascii_uppercase() || b.is_ascii_digit())
}

fn is_identifier(text: &str) -> bool {
    !text.is_empty()
        && text.len() <= 128
        && text
            .bytes()
            .all(|b| b.is_ascii_alphanumeric() || b == b'.' || b == b'-')
}

/// The requirement the client must satisfy: Apple-anchored, the client's
/// identifier, a Developer ID Application certificate (the two marker
/// extensions), and the team's id as the certificate's organizational unit.
///
/// Both values are checked before they are placed in the requirement text,
/// so neither can add clauses to it.
pub fn requirement_for(team_id: &str, client_identifier: &str) -> Result<String, PeerError> {
    if !is_team_id(team_id) {
        return Err(PeerError::InvalidTeamId);
    }
    if !is_identifier(client_identifier) {
        return Err(PeerError::InvalidClientIdentifier);
    }
    Ok(format!(
        "anchor apple generic and identifier \"{client_identifier}\" \
         and certificate 1[field.1.2.840.113635.100.6.2.6] exists \
         and certificate leaf[field.1.2.840.113635.100.6.1.13] exists \
         and certificate leaf[subject.OU] = \"{team_id}\""
    ))
}

/// Accepts a peer only when it is the team's client, hardened, free of the
/// injection entitlements, and running as the console user.
pub struct PeerPolicy {
    requirement: String,
    checker: Box<dyn CodeSignature>,
    pins: Pins,
}

impl PeerPolicy {
    pub fn for_team(
        team_id: &str,
        client_identifier: &str,
        checker: Box<dyn CodeSignature>,
    ) -> Result<Self, PeerError> {
        Ok(Self {
            requirement: requirement_for(team_id, client_identifier)?,
            checker,
            pins: Pins::default(),
        })
    }

    /// Accept only a client whose cdhash is one of `pins`.
    #[must_use]
    pub fn with_pins(mut self, pins: Pins) -> Self {
        self.pins = pins;
        self
    }

    pub fn pins(&self) -> &Pins {
        &self.pins
    }

    pub fn requirement(&self) -> &str {
        &self.requirement
    }

    /// `Ok` only when every check passes. Each failure, including a check
    /// that could not run, refuses.
    pub fn authorize(&self, stream: &UnixStream) -> Result<(), PeerError> {
        let token = self.checker.peer_token(stream)?;
        if !self.checker.satisfies(&token, &self.requirement)? {
            return Err(PeerError::NotSigned);
        }
        let info = self.checker.signing_info(&token)?;
        info.check_hardened()?;
        if !self.pins.allows(&info.cdhash) {
            return Err(PeerError::NotPinned);
        }
        let console = self.checker.console_user_uid()?;
        if console == 0 || console != token.euid() {
            return Err(PeerError::NotConsoleUser);
        }
        Ok(())
    }
}

#[cfg(test)]
mod tests {
    use super::*;
    use std::sync::{Arc, Mutex};

    const TEAM: &str = "ABCDE12345";
    const CONSOLE_UID: u32 = 501;

    struct Fake {
        token: Result<PeerToken, PeerError>,
        satisfied: Result<bool, PeerError>,
        info: Result<SigningInfo, PeerError>,
        console: Result<u32, PeerError>,
        asked: Mutex<Vec<String>>,
    }

    impl Fake {
        /// A peer that passes every check.
        fn good() -> Self {
            let mut token = [0u32; 8];
            token[1] = CONSOLE_UID;
            Self {
                token: Ok(PeerToken(token)),
                satisfied: Ok(true),
                info: Ok(SigningInfo::new(CS_RUNTIME | 0x2, vec![])),
                console: Ok(CONSOLE_UID),
                asked: Mutex::default(),
            }
        }
    }

    impl CodeSignature for Arc<Fake> {
        fn peer_token(&self, _: &UnixStream) -> Result<PeerToken, PeerError> {
            self.token.clone()
        }
        fn satisfies(&self, _: &PeerToken, requirement: &str) -> Result<bool, PeerError> {
            self.asked
                .lock()
                .expect("lock")
                .push(requirement.to_owned());
            self.satisfied.clone()
        }
        fn signing_info(&self, _: &PeerToken) -> Result<SigningInfo, PeerError> {
            self.info.clone()
        }
        fn console_user_uid(&self) -> Result<u32, PeerError> {
            self.console.clone()
        }
    }

    fn verdict(fake: Fake) -> (Result<(), PeerError>, Arc<Fake>) {
        let fake = Arc::new(fake);
        let policy =
            PeerPolicy::for_team(TEAM, CLIENT_IDENTIFIER, Box::new(fake.clone())).expect("policy");
        let (stream, _other) = UnixStream::pair().expect("pair");
        (policy.authorize(&stream), fake)
    }

    #[test]
    fn accepts_the_hardened_client_of_the_team_running_as_the_console_user() {
        let (result, fake) = verdict(Fake::good());
        assert_eq!(result, Ok(()));
        let asked = fake.asked.lock().expect("lock");
        assert_eq!(asked.len(), 1);
        assert!(asked[0].contains("\"ABCDE12345\""));
        assert!(asked[0].contains(CLIENT_IDENTIFIER));
    }

    #[test]
    fn refuses_a_peer_that_does_not_satisfy_the_requirement() {
        let (result, _) = verdict(Fake {
            satisfied: Ok(false),
            ..Fake::good()
        });
        assert_eq!(result, Err(PeerError::NotSigned));
    }

    #[test]
    fn refuses_a_client_without_the_hardened_runtime() {
        let (result, _) = verdict(Fake {
            info: Ok(SigningInfo::new(0x2, vec![])),
            ..Fake::good()
        });
        assert_eq!(result, Err(PeerError::NotHardened));
    }

    #[test]
    fn refuses_each_entitlement_that_allows_code_injection() {
        for key in FORBIDDEN_ENTITLEMENTS {
            let (result, _) = verdict(Fake {
                info: Ok(SigningInfo::new(
                    CS_RUNTIME,
                    vec!["com.apple.security.app-sandbox".into(), key.into()],
                )),
                ..Fake::good()
            });
            assert_eq!(result, Err(PeerError::ForbiddenEntitlement), "{key}");
        }
    }

    fn verdict_with_pins(info_hash: Vec<u8>, pins: &str) -> Result<(), PeerError> {
        let fake = Arc::new(Fake {
            info: Ok(SigningInfo::new(CS_RUNTIME, vec![]).with_cdhash(info_hash)),
            ..Fake::good()
        });
        let policy = PeerPolicy::for_team(TEAM, CLIENT_IDENTIFIER, Box::new(fake))
            .expect("policy")
            .with_pins(Pins::parse(pins).expect("pins"));
        let (stream, _other) = UnixStream::pair().expect("pair");
        policy.authorize(&stream)
    }

    #[test]
    fn a_pinned_client_must_carry_one_of_the_pinned_cdhashes() {
        assert_eq!(verdict_with_pins(vec![0xab, 0xcd], "abcd,0102"), Ok(()));
        assert_eq!(verdict_with_pins(vec![1, 2], "abcd,0102"), Ok(()));
        assert_eq!(
            verdict_with_pins(vec![9, 9], "abcd,0102"),
            Err(PeerError::NotPinned)
        );
        assert_eq!(verdict_with_pins(vec![], "abcd"), Err(PeerError::NotPinned));
    }

    #[test]
    fn without_pins_any_cdhash_passes() {
        assert_eq!(verdict_with_pins(vec![9, 9], ""), Ok(()));
    }

    #[test]
    fn refuses_a_peer_that_is_not_the_console_user() {
        let mut token = [0u32; 8];
        token[1] = 502;
        let (result, _) = verdict(Fake {
            token: Ok(PeerToken(token)),
            ..Fake::good()
        });
        assert_eq!(result, Err(PeerError::NotConsoleUser));
    }

    #[test]
    fn refuses_a_root_console_session_even_when_the_peer_is_root() {
        let (result, _) = verdict(Fake {
            token: Ok(PeerToken([0; 8])),
            console: Ok(0),
            ..Fake::good()
        });
        assert_eq!(result, Err(PeerError::NotConsoleUser));
    }

    #[test]
    fn refuses_when_any_check_cannot_run() {
        let broken = PeerError::Unavailable("security framework".into());
        let cases = [
            Fake {
                token: Err(broken.clone()),
                ..Fake::good()
            },
            Fake {
                satisfied: Err(broken.clone()),
                ..Fake::good()
            },
            Fake {
                info: Err(broken.clone()),
                ..Fake::good()
            },
            Fake {
                console: Err(broken.clone()),
                ..Fake::good()
            },
        ];
        for fake in cases {
            assert_eq!(verdict(fake).0, Err(broken.clone()));
        }
    }

    #[test]
    fn the_requirement_pins_the_client_the_apple_anchor_and_the_team() {
        assert_eq!(
            requirement_for(TEAM, CLIENT_IDENTIFIER).expect("requirement"),
            "anchor apple generic and identifier \"technology.ahrena.code.vpn-client\" \
             and certificate 1[field.1.2.840.113635.100.6.2.6] exists \
             and certificate leaf[field.1.2.840.113635.100.6.1.13] exists \
             and certificate leaf[subject.OU] = \"ABCDE12345\""
        );
    }

    #[test]
    fn rejects_values_that_could_alter_the_requirement() {
        for bad in [
            "",
            "abcde12345",
            "ABCDE1234",
            "ABCDE123456",
            "ABCDE\" or 1",
            "ABCDE 1234",
            "ÅBCDE12345",
        ] {
            assert_eq!(
                requirement_for(bad, CLIENT_IDENTIFIER),
                Err(PeerError::InvalidTeamId),
                "{bad:?}"
            );
        }
        for bad in ["", "a\" or anchor apple", "a b", "a;b", "ä"] {
            assert_eq!(
                requirement_for(TEAM, bad),
                Err(PeerError::InvalidClientIdentifier),
                "{bad:?}"
            );
        }
    }
}
