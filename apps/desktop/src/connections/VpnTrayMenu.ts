import {
  isSignInNotFinished,
  type DesktopVpnAction,
  type DesktopVpnProfileEntry,
  type DesktopVpnState,
} from "@t3tools/contracts";
import type { MenuItemConstructorOptions } from "electron";
import * as DateTime from "effect/DateTime";
import * as Option from "effect/Option";
import { msg } from "gt-i18n";
import { m } from "../i18n/messages.ts";

export interface VpnTrayHandlers {
  /** Runs a plain action from the menu: one that needs nothing more from the person. */
  readonly act: (action: DesktopVpnAction) => () => void;
  /** Opens the app on Settings > Connections, for anything that needs input. */
  readonly openConnections: () => void;
}

const MAX_PROFILES = 20;

const stateLabel = (profile: DesktopVpnProfileEntry): string => {
  switch (profile.connection.phase) {
    case "disconnected":
      return m(msg("Disconnected"));
    case "connecting":
      return m(msg("Connecting"));
    case "awaiting-input":
      return m(msg("Waiting for credentials"));
    case "awaiting-browser":
      return m(msg("Waiting for sign-in"));
    case "connected":
      return m(msg("Connected"));
    case "reconnecting":
      return m(msg("Reconnecting"));
    case "disconnecting":
      return m(msg("Disconnecting"));
    case "error":
      return isSignInNotFinished(profile.connection.reason)
        ? m(msg("Disconnected"))
        : m(msg("Failed"));
  }
};

const headerFor = (state: DesktopVpnState): string => {
  const phases = state.profiles.map((profile) => profile.connection.phase);
  if (state.helper === "approval-pending") return m(msg("VPN: approval pending in macOS"));
  if (state.helper === "outside-applications")
    return m(msg("VPN: open Ahrena Code from Applications"));
  if (phases.includes("awaiting-browser")) return m(msg("VPN: waiting for browser sign-in"));
  if (phases.includes("reconnecting")) return m(msg("VPN: reconnecting"));
  if (phases.includes("connected")) return m(msg("VPN: connected"));
  return m(msg("VPN: disconnected"));
};

const timeOf = (iso: string): string => {
  const date = DateTime.make(iso);
  return Option.isNone(date)
    ? ""
    : DateTime.formatLocal(date.value, { hour: "numeric", minute: "2-digit" });
};

// A connect that still needs the person (a username and password they have not stored) opens the
// app, as a tray item that ends with "…" does. A federated profile signs in through the browser.
const needsTheApp = (profile: DesktopVpnProfileEntry): boolean =>
  profile.needsCredentials &&
  !profile.federated &&
  !(profile.credentials === "stored" && profile.credentialsStored);

function submenuFor(
  profile: DesktopVpnProfileEntry,
  handlers: VpnTrayHandlers,
): MenuItemConstructorOptions[] {
  const connect: MenuItemConstructorOptions = {
    label: m(msg("Connect…")),
    click: needsTheApp(profile)
      ? handlers.openConnections
      : handlers.act({ action: "connect", profileId: profile.id }),
  };
  const stop = (label: string): MenuItemConstructorOptions => ({
    label,
    click: handlers.act({ action: "disconnect", profileId: profile.id }),
  });
  const { connection } = profile;
  switch (connection.phase) {
    case "disconnected":
      return [connect];
    case "error":
      return connection.engineRunning === true ? [connect, stop(m(msg("Disconnect")))] : [connect];
    case "connected":
      return [
        {
          label: m(
            msg`IP ${{ ip: connection.ip ?? "" }} · since ${{ time: timeOf(connection.since) }}`,
          ),
          enabled: false,
        },
        stop(m(msg("Disconnect"))),
      ];
    case "reconnecting":
      return [stop(m(msg("Disconnect")))];
    case "awaiting-input":
      return [
        { label: m(msg("Enter credentials…")), click: handlers.openConnections },
        stop(m(msg("Cancel"))),
      ];
    case "connecting":
    case "awaiting-browser":
      return [stop(m(msg("Cancel")))];
    case "disconnecting":
      return [];
  }
}

function profileItem(
  profile: DesktopVpnProfileEntry,
  state: DesktopVpnState,
  handlers: VpnTrayHandlers,
): MenuItemConstructorOptions {
  const label =
    profile.connection.phase === "awaiting-browser"
      ? m(msg`${{ profile: profile.name }}: Waiting for sign-in`)
      : `${profile.name}: ${stateLabel(profile)}`;
  const submenu = submenuFor(profile, handlers);
  const usable = state.helper !== "approval-pending" && state.helper !== "outside-applications";
  return { label, enabled: usable && submenu.length > 0, submenu };
}

/** The VPN block of the tray menu, then the shortcut to the Connections screen. */
export function vpnTrayItems(
  state: DesktopVpnState,
  handlers: VpnTrayHandlers,
): MenuItemConstructorOptions[] {
  const pending = state.helper === "approval-pending";
  return [
    { label: headerFor(state), enabled: false },
    ...(pending
      ? [
          {
            label: m(msg("Open System Settings…")),
            click: handlers.act({ action: "open-helper-settings" }),
          },
        ]
      : []),
    ...state.profiles
      .slice(0, MAX_PROFILES)
      .map((profile) => profileItem(profile, state, handlers)),
    { type: "separator" },
    { label: m(msg("Open Connections…")), click: handlers.openConnections },
  ];
}
