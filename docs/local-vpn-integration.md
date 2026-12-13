# Local VPN integration (Labs)

This first increment adds a Connections shortcut beside the sidebar development controls. It opens the existing Environments settings, retaining Map/List, SSH, pairing, Connect, and Sharing & access. There is no second environment catalog.

Enable **Local VPN integration** in Labs on desktop to expose the system menu and the VPN section inside Environments. The system menu opens Environments or Sharing & access and reports the VPN count from the last explicit check. No background discovery occurs.

On macOS, **Check** uses Tunnelblick's documented scripting interface to request profile names and connection states. macOS may request Automation permission. **Open Tunnelblick** launches the installed client for management; its own startup policies apply. Ahrena does not connect, disconnect, install, import profiles, read VPN configuration files, or change routes/DNS. Tunnelblick must already be installed at `/Applications/Tunnelblick.app`. Other platforms show the unavailable capability explicitly.

The setting is local to the desktop device. Disabling Labs removes the menu and panel without changing VPN profiles, network connections, environments, chats, or saved configuration. Quitting Ahrena destroys its tray item, but does not terminate externally owned VPNs. Existing platform window-close behavior remains unchanged.

## Network boundaries

VPN status describes the computer running the desktop client, not the selected remote workstation. Multiple connected profiles do not prove route or DNS isolation. Overlapping networks and full-tunnel configurations require separate network contexts or machines; this release does not adjudicate them. Status is a snapshot, not continuous monitoring. Remote workstation VPN management and cloud account/SSM provisioning are not implemented by this increment.

## Validation

Automated tests mock subprocess and filesystem boundaries, cover gating, multiple profiles, malformed and oversized output, and ensure discovery only follows an explicit action. Browser coverage verifies the panel's explicit check and client-management action. No real VPN credentials or networks are needed by tests.

Before claiming native production validation, manually test a signed macOS build on a disposable machine with preinstalled Tunnelblick and synthetic profiles: Automation allowed/denied, app absent/stopped/running, several states, repeated checks, Labs off/on, window close/reopen, and quit. Verify the menu opens the existing routes. Any real VPN connection or profile import requires separate operator authorization; no such validation has been performed here.

Next increments should validate destination policy and route/DNS conflicts before adding direct connect/disconnect, then add independent platform adapters. AWS identity/instance discovery and SSM transport must reuse the existing environment pairing/server identity contract; they are separate from this local client adapter.

Reference: https://www.tunnelblick.net/cAppleScriptSupport.html
