//! Build-time and fixed run-time configuration.

/// Label of the launchd job; the plist in `launchd/` uses the same one.
pub const LAUNCHD_LABEL: &str = "technology.ahrena.code.vpn-helper";
/// The socket the app connects to.
pub const SOCKET_PATH: &str = "/var/run/technology.ahrena.code.vpn-helper.sock";
/// Root-only directory for temporary profiles and management sockets.
pub const WORK_ROOT: &str = "/var/run/technology.ahrena.code.vpn-helper";
/// Mode of the socket: any local user may connect, the peer check decides.
pub const SOCKET_MODE: u32 = 0o666;

/// Root-owned directory the verified engine is copied to and run from. The
/// copy in the app bundle belongs to the installing user, so it is never run.
pub const ENGINE_INSTALL_DIR: &str = "/Library/Application Support/technology.ahrena.code/vpn";
/// Code-signing identifier the bundled engine must carry. The final value is
/// set when the engine is packaged (#440).
pub const DEFAULT_ENGINE_IDENTIFIER: &str = "technology.ahrena.code.openvpn";

/// Pinned cdhashes of the engine, or `""` when pinning is off.
pub fn built_engine_pins() -> &'static str {
    env!("AHRENA_VPN_ENGINE_CDHASH_BUILT")
}

/// Pinned cdhashes of the client, or `""` when pinning is off.
pub fn built_client_pins() -> &'static str {
    env!("AHRENA_VPN_CLIENT_CDHASH_BUILT")
}

/// The team id baked in at build time, or `""` when none was given.
pub fn built_team_id() -> &'static str {
    env!("AHRENA_VPN_HELPER_TEAM_ID_BUILT")
}

#[cfg(test)]
mod tests {
    use super::*;

    #[test]
    fn the_work_root_and_socket_are_fixed_absolute_paths_that_fit_a_unix_socket() {
        assert!(SOCKET_PATH.starts_with('/') && WORK_ROOT.starts_with('/'));
        // sockaddr_un.sun_path is 104 bytes on macOS, and the management
        // socket sits two levels below the work root.
        assert!(SOCKET_PATH.len() < 104);
        assert!(WORK_ROOT.len() + "/s99999-99/m.sock".len() < 104);
    }

    #[test]
    fn the_built_pins_are_empty_or_well_formed() {
        for text in [built_engine_pins(), built_client_pins()] {
            assert!(crate::pin::Pins::parse(text).is_ok());
        }
    }

    #[test]
    fn the_built_team_id_is_empty_or_well_formed() {
        let id = built_team_id();
        assert!(
            id.is_empty()
                || crate::peer::requirement_for(id, crate::peer::CLIENT_IDENTIFIER).is_ok()
        );
    }
}
