//! Reads the Apple Developer Team ID the helper trusts, at build time.
//!
//! `AHRENA_VPN_HELPER_TEAM_ID` wins; `T3CODE_APPLE_TEAM_ID`, which the desktop
//! packaging already uses, is the fallback. A team id is public (it is in every
//! signed app's certificate), so it is not a secret. Left empty, the helper
//! builds but refuses to start.

fn main() {
    let names = ["AHRENA_VPN_HELPER_TEAM_ID", "T3CODE_APPLE_TEAM_ID"];
    for name in names {
        println!("cargo:rerun-if-env-changed={name}");
    }
    let team_id = names
        .iter()
        .find_map(|name| std::env::var(name).ok().filter(|v| !v.trim().is_empty()))
        .unwrap_or_default();
    println!(
        "cargo:rustc-env=AHRENA_VPN_HELPER_TEAM_ID_BUILT={}",
        team_id.trim()
    );
    // Optional pins, hex cdhashes. Unset in development and test builds.
    for (name, built) in [
        ("AHRENA_VPN_ENGINE_CDHASH", "AHRENA_VPN_ENGINE_CDHASH_BUILT"),
        ("AHRENA_VPN_CLIENT_CDHASH", "AHRENA_VPN_CLIENT_CDHASH_BUILT"),
    ] {
        println!("cargo:rerun-if-env-changed={name}");
        let value = std::env::var(name).unwrap_or_default();
        println!("cargo:rustc-env={built}={}", value.trim());
    }
}
