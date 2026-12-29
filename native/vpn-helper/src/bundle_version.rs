//! The version of the app bundle the helper runs from, read from its
//! `Info.plist`, so the app can tell a helper registered by another version.

use std::fs::File;
use std::io::Read;
use std::path::Path;

const VERSION_KEY: &str = "<key>CFBundleShortVersionString</key>";
const MAX_PLIST_BYTES: u64 = 1 << 20;
const MAX_VERSION_LEN: usize = 64;

/// The bundle's short version, for a helper at `<bundle>/Contents/MacOS/<name>`.
/// `None` when it is not in a bundle or the plist names no plain version.
pub fn bundle_version(helper_exe: &Path) -> Option<String> {
    let contents = helper_exe.parent()?.parent()?;
    let mut text = String::new();
    File::open(contents.join("Info.plist"))
        .ok()?
        .take(MAX_PLIST_BYTES)
        .read_to_string(&mut text)
        .ok()?;
    version_in_plist(&text)
}

/// The `CFBundleShortVersionString` of an XML property list.
pub fn version_in_plist(text: &str) -> Option<String> {
    let after_key = &text[text.find(VERSION_KEY)? + VERSION_KEY.len()..];
    let value = after_key.trim_start().strip_prefix("<string>")?;
    let version = value[..value.find("</string>")?].trim();
    let plain = !version.is_empty()
        && version.len() <= MAX_VERSION_LEN
        && version
            .chars()
            .all(|c| c.is_ascii_alphanumeric() || matches!(c, '.' | '-' | '+'));
    plain.then(|| version.to_owned())
}
