//! Reads the Apple Developer Team ID the helper trusts, at build time.
//!
//! `AHRENA_VPN_HELPER_TEAM_ID` wins; `AHRENA_CODE_APPLE_TEAM_ID`, which the desktop
//! packaging already uses, is the fallback. A team id is public (it is in every
//! signed app's certificate), so it is not a secret. Left empty, the helper
//! builds but refuses to start. With a team id, the cdhash pins are required.

#[path = "src/release_check.rs"]
mod release_check;

fn main() {
    let names = ["AHRENA_VPN_HELPER_TEAM_ID", "AHRENA_CODE_APPLE_TEAM_ID"];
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
    // Pins, hex cdhashes. A build with a team id is a release build and must
    // set both; only builds with no team id (development, tests) may omit them.
    let mut values = Vec::new();
    for (name, built) in [
        (
            release_check::ENGINE_PIN_VAR,
            "AHRENA_VPN_ENGINE_CDHASH_BUILT",
        ),
        (
            release_check::CLIENT_PIN_VAR,
            "AHRENA_VPN_CLIENT_CDHASH_BUILT",
        ),
    ] {
        println!("cargo:rerun-if-env-changed={name}");
        let value = std::env::var(name).unwrap_or_default();
        println!("cargo:rustc-env={built}={}", value.trim());
        values.push(value);
    }
    let missing = release_check::missing_pins(&team_id, &values[0], &values[1]);
    if !missing.is_empty() {
        // `cargo::error` fails the build once this script ends.
        println!(
            "cargo::error=a build with a team id must pin the engine and the client; set {}",
            missing.join(" and ")
        );
    }
}
