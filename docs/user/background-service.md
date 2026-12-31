# Running Ahrena Code in the background

Run Ahrena Code as a background user service on Linux, macOS, or Windows so your host stays reachable without keeping a terminal open.

## Manage the service

Install the `t3` CLI first ([Command line](./install.md#command-line)), then run these commands on the host machine:

| Task                                    | Command                                                                |
| --------------------------------------- | ---------------------------------------------------------------------- |
| Set up access from other devices        | `ahrena up`                                                            |
| Check how other devices reach it        | `ahrena status`                                                        |
| Install and start (or repair)           | `ahrena service install`                                               |
| Check status and log path               | `ahrena service status`                                                |
| Update to a newer release               | `ahrena update`                                                        |
| Restart                                 | `ahrena service restart`                                               |
| Stop and remove from startup            | `ahrena service uninstall`                                             |
| Remove service, launcher, and downloads | `ahrena uninstall` (keeps `~/.ahrena-code/userdata` and `service.env`) |

- Pairing codes are never written to logs; run `ahrena pair` or `ahrena up` on the host to connect a device.
- A host set up before Ahrena Code used `~/.ahrena-code` keeps its data in `~/.t3`. The first start with nothing running there moves everything in it into `~/.ahrena-code`, points the service at the new home, and removes `~/.t3`. While something still runs on `~/.t3`, such as T3 Code, Ahrena Code starts on `~/.ahrena-code`, leaves `~/.t3` alone, and moves it on a later start; only a service set up on `~/.t3` keeps serving from it until then, and a desktop connecting over SSH updates that service instead of starting a server on `~/.ahrena-code`. The move renames the `T3CODE_` entries of `service.env` to `AHRENA_CODE_`, and a service that named no port keeps the one it used, 3773, as `AHRENA_CODE_PORT=3773`. If both folders already hold data, they are merged: where a file exists in both, the one from `~/.t3` is kept and the other is saved under `~/.ahrena-code/.pre-migration`. After that, Ahrena Code never looks at `~/.t3` again, so T3 Code can use it.
- A newer desktop app connecting over SSH updates the service to its own version and restarts it; it never starts a second server beside the service. If that update fails, the desktop connects to the version the service kept.
- `ahrena update` asks before restarting (pass `--yes` in scripts). Pin a version with `ahrena update 0.0.42`, switch tracks with `--channel nightly`, or downgrade with `--allow-downgrade`.

## Local network access

New services bind to localhost only. Run `ahrena up --lan` (sets `AHRENA_CODE_LAN=true` in `service.env`) to listen on LAN and Tailscale addresses for direct desktop/mobile connections, or `ahrena up --no-lan` to disable it. Anyone on that network can reach the port (gated by pairing). `AHRENA_CODE_HOST` overrides `AHRENA_CODE_LAN`. Hosted `app.t3.codes` always uses Ahrena Connect.

## Configure the service environment

Add `KEY=VALUE` entries to `service.env` in your Ahrena home directory (`~/.ahrena-code/service.env` by default). Values are literal (quote spaces or `#`; no shell expansion) and survive installs and updates.

```dotenv
AHRENA_CODE_PORT=3780
AHRENA_CODE_HOST=127.0.0.1
```

- `PATH`, `AHRENA_CODE_HOME`, `T3_BOOT_SERVICE_UNIT`, and `T3_SERVICE_LAUNCHER_CONTEXT` cannot be overridden here.
- Run `ahrena service restart` after editing (and `chmod 600 ~/.ahrena-code/service.env` if it holds secrets).

## Platform support

- **Linux**: Requires systemd user services with lingering enabled so Ahrena Code starts at boot and survives logout.
- **macOS**: Starts at login, stops at logout. Keep the Mac logged in and awake for unattended access. If agents can't read Desktop/Documents/Downloads, grant Full Disk Access to the `ahrena` path in `~/Library/LaunchAgents/technology.ahrena.code.service.plist`. That path stays the same across updates, so the grant carries over; a service installed by an older version moves to it on its next update and needs the grant once more.
- **Windows**: Runs windowless via Task Scheduler (`ahrena-code-<domain>-<user>`) while signed in and auto-restarts on exit. Lock the screen instead of signing out for unattended access.

Ahrena Code installs its service under its own names, so it runs beside a T3 Code background service. A service an older Ahrena Code installed under T3 Code's names (`t3code.service`, `com.t3tools.t3code.service`, `t3code-<domain>-<user>`) moves to the new names on the next `ahrena service install` or `ahrena update`; T3 Code's own service is left alone.

> Note: Signing out of Ahrena Connect does not stop or uninstall the background service.

## Keep the server responsive under memory pressure (Linux)

On Linux, agents run at lower priority than the server, but heavy memory use can still trigger the OOM killer. Run as your normal user:

```sh
ahrena service protect
```

It previews system changes, asks for confirmation and `sudo`, and optionally protects Tailscale and SSH too. Run `ahrena service restart` for OOM-killer protection to take effect, or `ahrena service protect --undo` to remove it.

When the host is in trouble, the sidebar (or a pill at the bottom of the thread
list on mobile) says so: **Low on memory** (this can happen before
memory runs out), **Almost out of disk space** (where Ahrena Code keeps its data and
worktrees), **Machine overloaded** (work waiting for a CPU), or **Disk I/O waits**
(some tasks are waiting for disk reads or writes).
A machine that is merely busy shows nothing. With several machines in trouble,
one notice covers them all. On Linux the warning names the agents using the most
memory or CPU, and you can force stop one there to free the machine for the
rest. Their threads also show a warning icon in the thread list.

You can hide the notice until the problem clears, for an hour, or until tomorrow
(on mobile, swipe the pill away to hide it until the problem clears). Hiding
lasts only on that device, and a different problem always shows. A notice hidden
until the problem clears also shows again if the problem comes back later, or if
no device was connected to that machine for a while. The thread warning icons
stay. A machine running an older Ahrena
Code can't tell when a problem clears, so there only the timed choices are
offered and a swipe hides the pill for an hour.

## Troubleshooting

Run `ahrena service status` on the host to see the log path and health checks:

| Status                                 | Fix                                                                                                                                                 |
| -------------------------------------- | --------------------------------------------------------------------------------------------------------------------------------------------------- |
| `linger-disabled`                      | Run `sudo loginctl enable-linger "$(id -un)"` (or `ssh -t your-server '...'`), then retry setup as your normal user. Never run Ahrena Code as root. |
| `linger-unavailable`                   | Check `loginctl show-user "$(id -un)" --property=Linger` and verify `systemd-logind`.                                                               |
| `user-manager-unavailable`             | Run `systemctl --user status` in a login session to verify systemd user support.                                                                    |
| `service-disabled` / `service-stopped` | Check the log and `systemctl --user status ahrena-code.service`, then run `ahrena service install`.                                                 |
| `restart-pending`                      | Run `ahrena service restart` to switch to the newly installed version.                                                                              |

For Ahrena Connect issues, see [Ahrena Connect troubleshooting](./t3-connect-troubleshooting.md).

## Reclaim database space

Ahrena Code automatically prunes old internal history while keeping conversations. Older databases that still hold freed space show a **Reclaim** button in **Settings → Maintenance** when at least 1 GiB is reclaimable (pauses the server/agents during repair).

For manually started servers (or CLI use), stop any hand-started server or desktop app and run:

```sh
ahrena doctor          # Interactive repair (auto-stops/restarts a background service)
ahrena doctor --dry-run
ahrena doctor --fix    # Non-interactive recommended repairs
```

- Needs free disk space of ~2× active data size (in `TMPDIR`/`/var/tmp` and beside the database). Large databases can take over an hour.
- `ahrena doctor` optionally offers to remove the legacy pre-0.1.0 `state.sqlite` backup only when all active projects and threads exist in the current database (`--fix` never deletes it automatically).
