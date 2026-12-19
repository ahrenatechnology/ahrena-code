//! `vpn-helper-client`: the only program the VPN helper accepts as a caller.
//!
//! The app starts it and speaks newline-delimited JSON on stdin and stdout.
//! It has no arguments, no environment switches and one fixed destination.
//!
//! Signing: it must be signed with the team's Developer ID, the hardened
//! runtime (`--options runtime`) and NO entitlements, under the identifier
//! `technology.ahrena.code.vpn-client`. The helper refuses a client that
//! lacks the hardened runtime or holds an entitlement that allows code
//! injection.

use std::io::{self, Write};
use std::path::Path;
use std::process::ExitCode;

use ahrena_vpn_helper::client::forward;
use ahrena_vpn_helper::config::SOCKET_PATH;

fn main() -> ExitCode {
    let input = io::stdin().lock();
    let output = io::stdout().lock();
    match forward(input, output, Path::new(SOCKET_PATH)) {
        Ok(()) => ExitCode::SUCCESS,
        Err(error) => {
            let _ = writeln!(io::stderr(), "vpn-helper-client: {}", error.kind());
            ExitCode::FAILURE
        }
    }
}
