use std::fs;

use ahrena_vpn_helper::bundle_version::{bundle_version, version_in_plist};

const PLIST: &str = r#"<?xml version="1.0" encoding="UTF-8"?>
<plist version="1.0">
<dict>
  <key>CFBundleIdentifier</key>
  <string>technology.ahrena.code</string>
  <key>CFBundleShortVersionString</key>
  <string>0.14.0</string>
  <key>CFBundleVersion</key>
  <string>0.14.0.123</string>
</dict>
</plist>
"#;

#[test]
fn reads_the_short_version_of_the_bundle_the_helper_sits_in() {
    let tmp = tempfile::tempdir().expect("tmp");
    let contents = tmp.path().join("Ahrena Code.app/Contents");
    fs::create_dir_all(contents.join("MacOS")).expect("bundle");
    fs::write(contents.join("Info.plist"), PLIST).expect("plist");
    let helper = contents.join("MacOS/ahrena-vpn-helper");
    assert_eq!(bundle_version(&helper).as_deref(), Some("0.14.0"));
}

#[test]
fn a_helper_outside_a_bundle_has_no_version() {
    let tmp = tempfile::tempdir().expect("tmp");
    let helper = tmp.path().join("target/debug/ahrena-vpn-helper");
    assert_eq!(bundle_version(&helper), None);
}

#[test]
fn a_plist_without_the_key_or_with_odd_text_has_no_version() {
    assert_eq!(version_in_plist("<dict></dict>"), None);
    let odd = "<key>CFBundleShortVersionString</key><string>1.0\"<x></string>";
    assert_eq!(version_in_plist(odd), None);
    let blank = "<key>CFBundleShortVersionString</key>\n<string> </string>";
    assert_eq!(version_in_plist(blank), None);
}
