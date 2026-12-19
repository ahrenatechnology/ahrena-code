//! The real `CodeSignature`, on the Security framework. It reads the peer's
//! audit token from the socket and asks the system whether the process that
//! owns that token satisfies a code-signing requirement.

use std::ffi::c_void;
use std::mem::size_of;
use std::os::fd::AsRawFd;
use std::os::unix::net::UnixStream;

use core_foundation::base::{CFType, TCFType};
use core_foundation::data::CFData;
use core_foundation::dictionary::CFDictionary;
use core_foundation::string::CFString;
use core_foundation_sys::base::CFTypeRef;
use core_foundation_sys::dictionary::CFDictionaryRef;
use core_foundation_sys::string::CFStringRef;

use crate::peer::{CodeSignature, PeerError, PeerToken};

type OsStatus = i32;
type SecCodeRef = *const c_void;
type SecRequirementRef = *const c_void;

/// `getsockopt` level and option that return the peer's `audit_token_t`.
const SOL_LOCAL: libc::c_int = 0;
const LOCAL_PEERTOKEN: libc::c_int = 0x006;
const NO_FLAGS: u32 = 0;
/// `kSecCSStrictValidate`: also fail on a signature that is only loosely valid.
const SEC_CS_STRICT_VALIDATE: u32 = 1 << 1;

#[link(name = "Security", kind = "framework")]
unsafe extern "C" {
    static kSecGuestAttributeAudit: CFStringRef;

    fn SecCodeCopyGuestWithAttributes(
        host: SecCodeRef,
        attributes: CFDictionaryRef,
        flags: u32,
        guest: *mut SecCodeRef,
    ) -> OsStatus;
    fn SecRequirementCreateWithString(
        text: CFStringRef,
        flags: u32,
        requirement: *mut SecRequirementRef,
    ) -> OsStatus;
    fn SecCodeCheckValidity(
        code: SecCodeRef,
        flags: u32,
        requirement: SecRequirementRef,
    ) -> OsStatus;
}

pub struct SystemCodeSignature;

impl CodeSignature for SystemCodeSignature {
    fn peer_token(&self, stream: &UnixStream) -> Result<PeerToken, PeerError> {
        let mut token = [0u32; 8];
        let mut len = size_of::<[u32; 8]>() as libc::socklen_t;
        // SAFETY: `token` is a writable buffer of exactly `len` bytes, the
        // size of an audit_token_t, and the descriptor is open for as long
        // as `stream` is borrowed.
        let rc = unsafe {
            libc::getsockopt(
                stream.as_raw_fd(),
                SOL_LOCAL,
                LOCAL_PEERTOKEN,
                token.as_mut_ptr().cast(),
                &mut len,
            )
        };
        if rc != 0 || len as usize != size_of::<[u32; 8]>() {
            return Err(PeerError::Unavailable("no audit token for the peer".into()));
        }
        Ok(PeerToken(token))
    }

    fn satisfies(&self, token: &PeerToken, requirement: &str) -> Result<bool, PeerError> {
        let requirement = create_requirement(requirement)?;
        let code = guest_code(token)?;
        // SAFETY: both references are live, owned CF objects created above.
        let status = unsafe {
            SecCodeCheckValidity(
                code.as_CFTypeRef(),
                SEC_CS_STRICT_VALIDATE,
                requirement.as_CFTypeRef(),
            )
        };
        // Zero is "valid and satisfies". Every other status (unsigned,
        // modified, wrong team) is a refusal, so none of them is an error
        // the caller could mistake for a pass.
        Ok(status == 0)
    }
}

fn create_requirement(text: &str) -> Result<CFType, PeerError> {
    let text = CFString::new(text);
    let mut requirement: SecRequirementRef = std::ptr::null();
    // SAFETY: `text` is a live CFString and `requirement` is a valid out pointer.
    let status = unsafe {
        SecRequirementCreateWithString(text.as_concrete_TypeRef(), NO_FLAGS, &mut requirement)
    };
    if status != 0 || requirement.is_null() {
        return Err(PeerError::Unavailable(
            "the requirement could not be built".into(),
        ));
    }
    // SAFETY: the Create function returned an owned reference, released by CFType's Drop.
    Ok(unsafe { CFType::wrap_under_create_rule(requirement as CFTypeRef) })
}

/// The running code identified by the audit token, never by a pid.
fn guest_code(token: &PeerToken) -> Result<CFType, PeerError> {
    let bytes: Vec<u8> = token.0.iter().flat_map(|word| word.to_ne_bytes()).collect();
    let data = CFData::from_buffer(&bytes);
    // SAFETY: `kSecGuestAttributeAudit` is an immutable constant CFString provided by Security.framework.
    let key = unsafe { CFString::wrap_under_get_rule(kSecGuestAttributeAudit) };
    let attributes = CFDictionary::from_CFType_pairs(&[(key.as_CFType(), data.as_CFType())]);
    let mut code: SecCodeRef = std::ptr::null();
    // SAFETY: a null host means the system's default host; `attributes` is a
    // live dictionary and `code` is a valid out pointer.
    let status = unsafe {
        SecCodeCopyGuestWithAttributes(
            std::ptr::null(),
            attributes.as_concrete_TypeRef(),
            NO_FLAGS,
            &mut code,
        )
    };
    if status != 0 || code.is_null() {
        return Err(PeerError::Unavailable(
            "the peer's code could not be found".into(),
        ));
    }
    // SAFETY: the Copy function returned an owned reference, released by CFType's Drop.
    Ok(unsafe { CFType::wrap_under_create_rule(code as CFTypeRef) })
}

#[cfg(test)]
mod tests {
    use super::*;
    use crate::peer::requirement_for_team;

    fn own_token() -> PeerToken {
        let (a, _b) = UnixStream::pair().expect("pair");
        SystemCodeSignature.peer_token(&a).expect("audit token")
    }

    #[test]
    fn the_audit_token_of_a_socketpair_peer_is_this_process() {
        let token = own_token();
        // audit_token_t: [auid, euid, egid, ruid, rgid, pid, asid, pidversion]
        assert_eq!(token.0[5], std::process::id());
        // SAFETY: geteuid has no preconditions and cannot fail.
        assert_eq!(token.0[1], unsafe { libc::geteuid() });
    }

    #[test]
    fn a_locally_built_binary_does_not_satisfy_a_team_requirement() {
        let requirement = requirement_for_team("ABCDE12345").expect("requirement");
        assert_eq!(
            SystemCodeSignature.satisfies(&own_token(), &requirement),
            Ok(false)
        );
    }

    #[test]
    fn an_unparsable_requirement_is_an_error_not_a_pass() {
        let result = SystemCodeSignature.satisfies(&own_token(), "this is not a requirement");
        assert!(matches!(result, Err(PeerError::Unavailable(_))));
    }

    #[test]
    fn a_token_that_names_no_process_is_not_a_pass() {
        let requirement = requirement_for_team("ABCDE12345").expect("requirement");
        let result = SystemCodeSignature.satisfies(&PeerToken([0; 8]), &requirement);
        assert_ne!(result, Ok(true));
    }
}
