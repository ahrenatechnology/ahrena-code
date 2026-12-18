# Local VPN integration (Labs)

Enable **Local VPN integration** in desktop Labs. The Connections shortcut beside the development controls opens the existing Environments settings; Map/List, SSH, pairing, Connect and Sharing & access remain the canonical environment workflows.

On macOS, **Check** discovers names and states from an installed Tunnelblick client. Link a profile to an existing saved remote environment, then connect or disconnect from that row or from the system-menu profile submenu. The link is device-local and does not itself change the network. Several environments may use one profile; disconnecting it affects all of them. Removed environments cannot start a VPN, but their active profiles remain available for disconnection.

Tunnelblick owns configuration, credentials and OS privileges. Ahrena does not install it or import/read configuration files. Tunnelblick must already be installed at `/Applications/Tunnelblick.app` and running; macOS may request Automation permission. Credentials and MFA prompts remain in Tunnelblick. Other platforms do not expose a functioning adapter in this increment.

## Network and lifecycle boundaries

A linked VPN runs on the desktop computer, not on the remote workstation. A link does not scope routes, DNS or traffic to an environment. Because the scripting interface does not establish route/DNS isolation, Ahrena refuses a new connection when another Tunnelblick profile is active or has unknown state. It can display and individually disconnect simultaneous profiles started elsewhere. It does not detect every other VPN client or enforce an OS-wide isolation boundary.

Commands initiate attempts. Ahrena observes the resulting state, publishes it to the panel and system menu, and leaves unresolved attempts explicitly unconfirmed. It never automatically replays a command after an uncertain result. A subsequent check can confirm completion. A targeted disconnect is accepted while connecting and runs after the current native command yields control, skipping the remaining observation window. Native commands remain serialized; a slow or unresponsive client can still delay dispatch until the command timeout. Cancelling one profile does not erase uncertain attempts for other profiles. Snapshots may be stale after an external client action, so every command performs a fresh check, including another check inside the scripting request. The system menu also exposes an explicit status check.

Disabling Labs removes the menu and panel without changing VPNs, environment links, profiles or chats. Window-close behavior remains the platform's existing behavior. Quitting Ahrena stops its observers; it does not disconnect Tunnelblick-owned connections. No automatic connect on environment selection or automatic VPN reconnect is introduced.

## Native validation boundary

Automated tests replace subprocess, filesystem, catalog and Electron boundaries; they do not connect VPNs. Before claiming native production validation, use a signed macOS build on a disposable machine with preinstalled Tunnelblick and synthetic profiles. Check Automation allowed/denied, absent/stopped/running client, confirmation and timeout, two-profile refusal, targeted disconnect, environment removal, Labs off/on, window close/reopen and quit. Real profile import or network connection requires separate operator authorization. Native validation has not been performed by this change.

Reference: https://www.tunnelblick.net/cAppleScriptSupport.html
