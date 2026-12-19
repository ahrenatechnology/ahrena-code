//! Security framework calls shared by the peer check and the engine check.

use std::ffi::c_void;

use core_foundation::base::{CFType, TCFType};
use core_foundation::dictionary::CFDictionary;
use core_foundation::number::CFNumber;
use core_foundation::string::CFString;
use core_foundation_sys::base::CFTypeRef;
use core_foundation_sys::dictionary::CFDictionaryRef;
use core_foundation_sys::string::CFStringRef;

pub(crate) type OsStatus = i32;
pub(crate) type SecCodeRef = *const c_void;
pub(crate) type SecRequirementRef = *const c_void;

pub(crate) const NO_FLAGS: u32 = 0;
/// `kSecCSStrictValidate` (1 << 4): also fail on a signature that is only
/// loosely valid. Bit 1 is `kSecCSDoNotValidateExecutable`, which skips the
/// check of the code's own pages, the opposite of what is wanted here.
pub(crate) const SEC_CS_STRICT_VALIDATE: u32 = 1 << 4;
/// `kSecCSCheckAllArchitectures`: every slice of a universal binary, not
/// just the one that would run.
pub(crate) const SEC_CS_CHECK_ALL_ARCHITECTURES: u32 = 1 << 0;
/// `kSecCSSigningInformation` and `kSecCSRequirementInformation`.
const SIGNING_AND_REQUIREMENT_INFO: u32 = (1 << 1) | (1 << 2);

#[link(name = "Security", kind = "framework")]
unsafe extern "C" {
    pub(crate) static kSecGuestAttributeAudit: CFStringRef;
    static kSecCodeInfoFlags: CFStringRef;
    static kSecCodeInfoEntitlementsDict: CFStringRef;
    static kSecCodeInfoUnique: CFStringRef;

    pub(crate) fn SecCodeCopyGuestWithAttributes(
        host: SecCodeRef,
        attributes: CFDictionaryRef,
        flags: u32,
        guest: *mut SecCodeRef,
    ) -> OsStatus;
    pub(crate) fn SecRequirementCreateWithString(
        text: CFStringRef,
        flags: u32,
        requirement: *mut SecRequirementRef,
    ) -> OsStatus;
    pub(crate) fn SecCodeCheckValidity(
        code: SecCodeRef,
        flags: u32,
        requirement: SecRequirementRef,
    ) -> OsStatus;
    pub(crate) fn SecStaticCodeCreateWithPath(
        path: *const c_void,
        flags: u32,
        code: *mut SecCodeRef,
    ) -> OsStatus;
    pub(crate) fn SecStaticCodeCheckValidity(
        code: SecCodeRef,
        flags: u32,
        requirement: SecRequirementRef,
    ) -> OsStatus;
    fn SecCodeCopySigningInformation(
        code: SecCodeRef,
        flags: u32,
        information: *mut CFDictionaryRef,
    ) -> OsStatus;
}

/// Build a requirement from its text. An unparsable text is an error.
pub(crate) fn create_requirement(text: &str) -> Result<CFType, String> {
    let text = CFString::new(text);
    let mut requirement: SecRequirementRef = std::ptr::null();
    // SAFETY: `text` is a live CFString and `requirement` is a valid out pointer.
    let status = unsafe {
        SecRequirementCreateWithString(text.as_concrete_TypeRef(), NO_FLAGS, &mut requirement)
    };
    if status != 0 || requirement.is_null() {
        return Err("the requirement could not be built".into());
    }
    // SAFETY: the Create function returned an owned reference, released by CFType's Drop.
    Ok(unsafe { CFType::wrap_under_create_rule(requirement as CFTypeRef) })
}

/// What a signature says about a piece of code.
pub(crate) struct CodeInfo {
    pub flags: u32,
    pub entitlement_keys: Vec<String>,
    /// The code directory hash, which identifies this exact build.
    pub cdhash: Vec<u8>,
}

/// Read the signing flags, entitlement names and cdhash of `code`, which may
/// be a running guest or a static code object.
pub(crate) fn code_info(code: &CFType) -> Result<CodeInfo, String> {
    let mut raw: CFDictionaryRef = std::ptr::null();
    // SAFETY: `code` is a live code reference and `raw` is a valid out pointer.
    let status = unsafe {
        SecCodeCopySigningInformation(code.as_CFTypeRef(), SIGNING_AND_REQUIREMENT_INFO, &mut raw)
    };
    if status != 0 || raw.is_null() {
        return Err("the signing information could not be read".into());
    }
    // SAFETY: the Copy function returned an owned dictionary.
    let info: CFDictionary<*const c_void, *const c_void> =
        unsafe { CFDictionary::wrap_under_create_rule(raw) };
    // SAFETY: the three keys are immutable constants provided by Security.framework.
    let (flags_key, entitlements_key, unique_key) = unsafe {
        (
            kSecCodeInfoFlags,
            kSecCodeInfoEntitlementsDict,
            kSecCodeInfoUnique,
        )
    };
    let flags = info
        .find(flags_key as *const c_void)
        .and_then(|value| {
            // SAFETY: the "flags" entry is a CFNumber owned by `info`.
            unsafe { CFNumber::wrap_under_get_rule(*value as _) }.to_i64()
        })
        .and_then(|n| u32::try_from(n).ok())
        .ok_or("the signing flags are missing")?;
    let cdhash = info
        .find(unique_key as *const c_void)
        .map(|value| {
            // SAFETY: the "unique" entry is a CFData owned by `info`.
            let data = unsafe { core_foundation::data::CFData::wrap_under_get_rule(*value as _) };
            data.bytes().to_vec()
        })
        .filter(|hash| !hash.is_empty())
        .ok_or("the code directory hash is missing")?;
    let entitlement_keys = info
        .find(entitlements_key as *const c_void)
        .map(|value| {
            // SAFETY: the entitlements entry is a CFDictionary owned by `info`.
            let dict: CFDictionary<*const c_void, *const c_void> =
                unsafe { CFDictionary::wrap_under_get_rule(*value as _) };
            let (keys, _values) = dict.get_keys_and_values();
            keys.into_iter()
                .map(|key| {
                    // SAFETY: entitlement names are CFStrings owned by the dictionary.
                    unsafe { CFString::wrap_under_get_rule(key as CFStringRef) }.to_string()
                })
                .collect()
        })
        .unwrap_or_default();
    Ok(CodeInfo {
        flags,
        entitlement_keys,
        cdhash,
    })
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_flags_are_the_documented_bits() {
        // SecStaticCode.h: CheckAllArchitectures 1<<0, DoNotValidateExecutable
        // 1<<1, StrictValidate 1<<4. Strict must not be the skip-executable bit.
        assert_eq!(SEC_CS_STRICT_VALIDATE, 0x10);
        assert_eq!(SEC_CS_CHECK_ALL_ARCHITECTURES, 0x1);
        assert_eq!(SEC_CS_STRICT_VALIDATE & (1 << 1), 0);
    }

    #[test]
    fn a_valid_requirement_builds_and_an_invalid_one_is_an_error() {
        assert!(create_requirement("anchor apple").is_ok());
        assert!(create_requirement("this is not a requirement").is_err());
    }
}
