import { assert, describe, it } from "@effect/vitest";
import type {
  DesktopVpnAction,
  DesktopVpnConnection,
  DesktopVpnProfileEntry,
  DesktopVpnReason,
  DesktopVpnState,
} from "@t3tools/contracts";
import { vpnTrayItems } from "./VpnTrayMenu.ts";

type Item = {
  label?: string;
  enabled?: boolean;
  type?: string;
  click?: () => void;
  submenu?: Item[];
};

const profile = (
  connection: DesktopVpnConnection,
  overrides: Partial<DesktopVpnProfileEntry> = {},
): DesktopVpnProfileEntry => ({
  id: "atlas",
  name: "atlas",
  fileName: "atlas.ovpn",
  importedAt: "2026-12-19T08:00:00.000Z",
  federated: false,
  needsCredentials: false,
  credentials: "ask",
  credentialsStored: false,
  connection,
  ...overrides,
});

const stateOf = (
  profiles: DesktopVpnProfileEntry[],
  overrides: Partial<DesktopVpnState> = {},
): DesktopVpnState => ({
  status: "ready",
  helper: "approved",
  profiles,
  importRefusal: null,
  problem: null,
  environments: [],
  bindings: [],
  ...overrides,
});

function build(state: DesktopVpnState) {
  const acted: DesktopVpnAction[] = [];
  let opened = 0;
  const items = vpnTrayItems(state, {
    act: (action) => () => {
      acted.push(action);
    },
    openConnections: () => {
      opened += 1;
    },
  }) as Item[];
  return { items, acted, opened: () => opened };
}

const labels = (items: Item[]) => items.map((item) => item.label ?? item.type ?? "");

describe("vpnTrayItems", () => {
  it("shows a disconnected profile with Connect and runs it from the menu", () => {
    const { items, acted } = build(stateOf([profile({ phase: "disconnected" })]));
    assert.deepStrictEqual(labels(items).slice(0, 2), ["VPN: disconnected", "atlas: Disconnected"]);
    const connect = items[1]?.submenu?.find((item) => item.label === "Connect…");
    connect?.click?.();
    assert.deepStrictEqual(acted, [{ action: "connect", profileId: "atlas" }]);
  });

  it("opens the app, and does not connect, when credentials are still to be typed", () => {
    const { items, acted, opened } = build(
      stateOf([profile({ phase: "disconnected" }, { needsCredentials: true })]),
    );
    items[1]?.submenu?.find((item) => item.label === "Connect…")?.click?.();
    assert.deepStrictEqual(acted, []);
    assert.equal(opened(), 1);
  });

  it("connects without opening the window when the credentials are stored", () => {
    const { items, acted, opened } = build(
      stateOf([
        profile(
          { phase: "disconnected" },
          { needsCredentials: true, credentials: "stored", credentialsStored: true },
        ),
      ]),
    );
    items[1]?.submenu?.find((item) => item.label === "Connect…")?.click?.();
    assert.deepStrictEqual(acted, [{ action: "connect", profileId: "atlas" }]);
    assert.equal(opened(), 0);
  });

  it("connects a federated profile from the menu, without opening the window", () => {
    const { items, acted, opened } = build(
      stateOf([profile({ phase: "disconnected" }, { federated: true })]),
    );
    items[1]?.submenu?.find((item) => item.label === "Connect…")?.click?.();
    assert.deepStrictEqual(acted, [{ action: "connect", profileId: "atlas" }]);
    assert.equal(opened(), 0);
  });

  it("shows the address and the time of a connected profile, then Disconnect", () => {
    const { items, acted } = build(
      stateOf([profile({ phase: "connected", ip: "10.8.0.6", since: "2026-12-19T13:05:00.000Z" })]),
    );
    assert.equal(items[0]?.label, "VPN: connected");
    assert.equal(items[1]?.label, "atlas: Connected");
    const submenu = items[1]?.submenu ?? [];
    assert.match(submenu[0]?.label ?? "", /^IP 10\.8\.0\.6 · since \d{1,2}:\d{2}/);
    assert.equal(submenu[0]?.enabled, false);
    submenu.find((item) => item.label === "Disconnect")?.click?.();
    assert.deepStrictEqual(acted, [{ action: "disconnect", profileId: "atlas" }]);
  });

  it("offers only Disconnect while reconnecting", () => {
    const { items } = build(
      stateOf([profile({ phase: "reconnecting", since: "2026-12-19T13:05:00.000Z" })]),
    );
    assert.equal(items[0]?.label, "VPN: reconnecting");
    assert.deepStrictEqual(labels(items[1]?.submenu ?? []), ["Disconnect"]);
  });

  it("shows the federated wait and a Cancel that runs from the menu", () => {
    const { items, acted } = build(
      stateOf([profile({ phase: "awaiting-browser" }, { federated: true })]),
    );
    assert.equal(items[0]?.label, "VPN: waiting for browser sign-in");
    assert.equal(items[1]?.label, "atlas: Waiting for sign-in");
    assert.deepStrictEqual(labels(items[1]?.submenu ?? []), ["Cancel"]);
    items[1]?.submenu?.[0]?.click?.();
    assert.deepStrictEqual(acted, [{ action: "disconnect", profileId: "atlas" }]);
  });

  it("asks for approval in System Settings and disables the profiles while it is pending", () => {
    const { items, acted } = build(
      stateOf([profile({ phase: "disconnected" })], { helper: "approval-pending" }),
    );
    assert.equal(items[0]?.label, "VPN: approval pending in macOS");
    const settings = items.find((item) => item.label === "Open System Settings…");
    settings?.click?.();
    assert.deepStrictEqual(acted, [{ action: "open-helper-settings" }]);
    const profileItem = items.find((item) => item.label === "atlas: Disconnected");
    assert.equal(profileItem?.enabled, false);
  });

  it("asks for the credentials in the app while a prompt is waiting", () => {
    const { items, opened } = (() => {
      const built = build(
        stateOf([
          profile({
            phase: "awaiting-input",
            prompt: { kind: "auth", challenge: null, echo: false },
          }),
        ]),
      );
      built.items[1]?.submenu?.find((item) => item.label === "Enter credentials…")?.click?.();
      return built;
    })();
    assert.equal(items[1]?.label, "atlas: Waiting for credentials");
    assert.equal(opened(), 1);
  });

  it("ends with Open Connections… and no item of the old VPN client", () => {
    const { items, opened } = build(stateOf([profile({ phase: "disconnected" })]));
    const all = labels(items).join("|");
    assert.notMatch(all, /Check VPN status|Manage VPNs|connected at last check|Pending/);
    const open = items.find((item) => item.label === "Open Connections…");
    open?.click?.();
    assert.equal(opened(), 1);
  });

  it("shows nothing about profiles when there are none, only the header", () => {
    const { items } = build(stateOf([]));
    assert.equal(items[0]?.label, "VPN: disconnected");
    assert.equal(items.filter((item) => item.label?.includes("—")).length, 0);
  });

  it("#1014/AC-2 offers Disconnect beside Connect on a failed profile whose engine still runs", () => {
    const { items, acted } = build(
      stateOf([profile({ phase: "error", reason: "helper_replaced", engineRunning: true })]),
    );
    assert.equal(items[1]?.label, "atlas: Failed");
    const submenu = items[1]?.submenu ?? [];
    assert.deepStrictEqual(labels(submenu), ["Connect…", "Disconnect"]);
    submenu.find((item) => item.label === "Disconnect")?.click?.();
    assert.deepStrictEqual(acted, [{ action: "disconnect", profileId: "atlas" }]);
    const stopped = build(stateOf([profile({ phase: "error", reason: "helper_replaced" })]));
    assert.deepStrictEqual(labels(stopped.items[1]?.submenu ?? []), ["Connect…"]);
  });

  it("shows an unfinished browser sign-in as Disconnected, and a real error as Failed", () => {
    const labelFor = (reason: DesktopVpnReason) =>
      labels(build(stateOf([profile({ phase: "error", reason })])).items)[1];
    for (const reason of [
      "federated_unavailable",
      "sign_in_port_busy",
      "sign_in_timed_out",
      "sign_in_refused",
    ] as const) {
      assert.equal(labelFor(reason), "atlas: Disconnected");
    }
    assert.equal(labelFor("engine_fatal"), "atlas: Failed");
  });
});
