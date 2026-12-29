//! Privileged VPN helper for macOS: runs only the bundled OpenVPN engine.
//! See the crate README for the protocol and the trust model.

pub mod bundle_version;
pub mod client;
pub mod config;
pub mod engine_install;
#[cfg(target_os = "macos")]
mod engine_macos;
pub mod engine_path;
pub mod log;
pub mod management;
pub mod peer;
#[cfg(target_os = "macos")]
mod peer_macos;
pub mod pin;
pub mod platform;
pub mod protocol;
pub mod redact;
pub mod release_check;
pub mod replacement;
pub mod sanitizer;
#[cfg(target_os = "macos")]
mod security_macos;
pub mod server;
pub mod supervisor;
pub mod workdir;
