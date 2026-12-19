//! Who may talk to the helper: decide from the peer's code signature.

use std::os::unix::net::UnixStream;

use thiserror::Error;

/// The kernel's audit token of the peer process (`audit_token_t`).
#[derive(Debug, Clone, Copy, PartialEq, Eq)]
#[non_exhaustive]
pub struct PeerToken(pub [u32; 8]);

impl PeerToken {
    pub fn new(words: [u32; 8]) -> Self {
        Self(words)
    }
}

#[derive(Debug, Clone, Error, PartialEq, Eq)]
#[non_exhaustive]
pub enum PeerError {
    #[error("team id must be 10 upper-case letters or digits")]
    InvalidTeamId,
    #[error("no team id was configured at build time")]
    NoTeamId,
    #[error("peer's code signature does not satisfy the requirement")]
    NotSigned,
    #[error("could not read the peer's identity: {0}")]
    Unavailable(String),
}

/// The platform calls that read and check a peer's signature. The real
/// implementation uses the Security framework; tests use a fake.
pub trait CodeSignature: Send + Sync {
    fn peer_token(&self, stream: &UnixStream) -> Result<PeerToken, PeerError>;
    fn satisfies(&self, token: &PeerToken, requirement: &str) -> Result<bool, PeerError>;
}

/// The code-signing requirement for a team id.
///
/// The id is checked before it is placed in the requirement text, so it
/// cannot add clauses to the requirement.
pub fn requirement_for_team(team_id: &str) -> Result<String, PeerError> {
    let valid = team_id.len() == TEAM_ID_LEN
        && team_id
            .bytes()
            .all(|b| b.is_ascii_uppercase() || b.is_ascii_digit());
    if !valid {
        return Err(PeerError::InvalidTeamId);
    }
    Ok(format!(
        "anchor apple generic and certificate leaf[subject.OU] = \"{team_id}\""
    ))
}

const TEAM_ID_LEN: usize = 10;

/// Accepts a peer only when its signature satisfies the team requirement.
pub struct PeerPolicy {
    requirement: String,
    checker: Box<dyn CodeSignature>,
}

impl PeerPolicy {
    pub fn for_team(team_id: &str, checker: Box<dyn CodeSignature>) -> Result<Self, PeerError> {
        Ok(Self {
            requirement: requirement_for_team(team_id)?,
            checker,
        })
    }

    pub fn requirement(&self) -> &str {
        &self.requirement
    }

    /// `Ok` only when the peer is signed by the team. Every failure refuses.
    pub fn authorize(&self, stream: &UnixStream) -> Result<(), PeerError> {
        let token = self.checker.peer_token(stream)?;
        if self.checker.satisfies(&token, &self.requirement)? {
            Ok(())
        } else {
            Err(PeerError::NotSigned)
        }
    }
}

#[cfg(test)]
mod tests {
    use super::*;

    struct Fake {
        token: Result<PeerToken, PeerError>,
        satisfied: Result<bool, PeerError>,
        asked: std::sync::Mutex<Vec<String>>,
    }

    impl Fake {
        fn new(token: Result<PeerToken, PeerError>, satisfied: Result<bool, PeerError>) -> Self {
            Self {
                token,
                satisfied,
                asked: Default::default(),
            }
        }
    }

    impl CodeSignature for std::sync::Arc<Fake> {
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
    }

    fn policy(fake: &std::sync::Arc<Fake>) -> PeerPolicy {
        PeerPolicy::for_team("ABCDE12345", Box::new(fake.clone())).expect("policy")
    }

    fn stream() -> UnixStream {
        UnixStream::pair().expect("pair").0
    }

    #[test]
    fn accepts_a_peer_signed_by_the_team_and_asks_for_that_team() {
        let fake = std::sync::Arc::new(Fake::new(Ok(PeerToken([1; 8])), Ok(true)));
        assert_eq!(policy(&fake).authorize(&stream()), Ok(()));
        let asked = fake.asked.lock().expect("lock");
        assert_eq!(asked.len(), 1);
        assert!(asked[0].contains("\"ABCDE12345\""));
    }

    #[test]
    fn refuses_a_peer_that_does_not_satisfy_the_requirement() {
        let fake = std::sync::Arc::new(Fake::new(Ok(PeerToken([1; 8])), Ok(false)));
        assert_eq!(
            policy(&fake).authorize(&stream()),
            Err(PeerError::NotSigned)
        );
    }

    #[test]
    fn refuses_when_the_peer_cannot_be_identified_or_checked() {
        let unreadable = PeerError::Unavailable("no token".into());
        let fake = std::sync::Arc::new(Fake::new(Err(unreadable.clone()), Ok(true)));
        assert_eq!(policy(&fake).authorize(&stream()), Err(unreadable));
        let broken = PeerError::Unavailable("security framework".into());
        let fake = std::sync::Arc::new(Fake::new(Ok(PeerToken([1; 8])), Err(broken.clone())));
        assert_eq!(policy(&fake).authorize(&stream()), Err(broken));
    }

    #[test]
    fn requirement_names_the_team_and_apple_anchor() {
        let text = requirement_for_team("ABCDE12345").expect("requirement");
        assert_eq!(
            text,
            "anchor apple generic and certificate leaf[subject.OU] = \"ABCDE12345\""
        );
    }

    #[test]
    fn rejects_a_team_id_that_could_alter_the_requirement() {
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
                requirement_for_team(bad),
                Err(PeerError::InvalidTeamId),
                "{bad:?}"
            );
        }
    }
}
