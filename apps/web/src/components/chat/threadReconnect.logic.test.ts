import type { DesktopSsmConnectionView, DesktopSsmState } from "@t3tools/contracts";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import {
  latestToolConnectionFailure,
  ssmLinkForEnvironment,
  threadReconnectNeed,
  type ReconnectToolItem,
} from "./threadReconnect.logic";

const NOW = Date.parse("2100-01-01T12:00:00.000Z");

const command = (id: string, output: string, exitCode?: number): ReconnectToolItem => ({
  id,
  type: "command_execution",
  output,
  ...(exitCode === undefined ? {} : { exitCode }),
});

const connection = (
  overrides: Partial<DesktopSsmConnectionView> = {},
  localPort = 3773,
): DesktopSsmConnectionView => ({
  config: {
    id: "workstation",
    label: "Workstation",
    sessionId: "acme" as DesktopSsmConnectionView["config"]["sessionId"],
    region: "us-east-1" as DesktopSsmConnectionView["config"]["region"],
    targetId: "i-0123456789abcdef0",
    kind: "port-forward",
    remotePort: 3773,
  },
  state: "up",
  since: null,
  ports: [{ localPort, remotePort: 3773, label: null, probe: "responding", holder: null }],
  cloud: {
    sessionId: "acme" as DesktopSsmConnectionView["config"]["sessionId"],
    state: "valid",
    expiresAt: "2100-01-01T20:00:00.000Z",
  },
  lastError: null,
  actions: { start: false, stop: true, reconnect: true, loginAndStart: false },
  job: null,
  tunnel: null,
  ...overrides,
});

const ssmState = (connections: DesktopSsmConnectionView[]): DesktopSsmState => ({
  status: "idle",
  connections,
  problem: null,
  storeUnreadable: false,
});

describe("latestToolConnectionFailure", () => {
  it("#880/AC-1 classifies an expired AWS login from any provider's command result", () => {
    const items = [command("a", "ok"), command("b", "Error loading SSO Token: Token has expired")];
    expect(latestToolConnectionFailure(items)).toEqual({ itemId: "b", kind: "aws-login-expired" });
  });

  it("#880/AC-6 reads a dynamic tool's structured output the same way", () => {
    const items: ReconnectToolItem[] = [
      { id: "t", type: "dynamic_tool", output: { stderr: "kex_exchange_identification: closed" } },
    ];
    expect(latestToolConnectionFailure(items)).toEqual({ itemId: "t", kind: "tunnel-down" });
  });

  it("#880/AC-1 a later tool result that worked closes the failure", () => {
    const items = [command("a", "Token has expired"), command("b", "listed 3 buckets")];
    expect(latestToolConnectionFailure(items)).toBeNull();
  });

  it("#880/AC-1 reads ssh's exit 255 beside a proxy line as a dropped tunnel", () => {
    expect(latestToolConnectionFailure([command("a", "ProxyCommand ended", 255)])).toEqual({
      itemId: "a",
      kind: "tunnel-down",
    });
  });
});

describe("ssmLinkForEnvironment", () => {
  it("#880/AC-3 binds a loopback environment to the tunnel forwarding its port", () => {
    const link = ssmLinkForEnvironment(ssmState([connection()]), "http://127.0.0.1:3773");
    expect(link?.id).toBe("workstation");
  });

  it("#880/AC-3 binds nothing for a public URL or another port", () => {
    expect(ssmLinkForEnvironment(ssmState([connection()]), "https://example.test")).toBeNull();
    expect(ssmLinkForEnvironment(ssmState([connection()]), "http://127.0.0.1:9999")).toBeNull();
    expect(ssmLinkForEnvironment(null, "http://127.0.0.1:3773")).toBeNull();
  });
});

describe("threadReconnectNeed", () => {
  const link = (overrides: Partial<DesktopSsmConnectionView> = {}) =>
    ssmLinkForEnvironment(ssmState([connection(overrides)]), "http://localhost:3773");

  afterEach(() => {
    vi.useRealTimers();
  });

  it("#958/AC-1 shows no card while the bound session is expiring and renews silently", () => {
    vi.useFakeTimers();
    vi.setSystemTime(NOW);
    const nearEnd = link({
      cloud: { ...connection().cloud, expiresAt: "2100-01-01T12:10:00.000Z" },
    });
    const readsExpiring = link({ cloud: { ...connection().cloud, state: "expiring" } });
    const starting = link({
      state: "starting",
      cloud: { ...connection().cloud, state: "expiring" },
    });
    expect(threadReconnectNeed({ failure: null, link: nearEnd })).toBeNull();
    expect(threadReconnectNeed({ failure: null, link: readsExpiring })).toBeNull();
    expect(threadReconnectNeed({ failure: null, link: starting })).toBeNull();
  });

  it("#958/AC-2 raises the AWS card once the bound session has expired", () => {
    const expired = link({ cloud: { ...connection().cloud, state: "expired" } });
    expect(threadReconnectNeed({ failure: null, link: expired })).toEqual({
      kind: "aws-login-expired",
      source: "session",
      connectionId: "workstation",
      sessionId: "acme",
      failureId: null,
    });
  });

  it("#958/AC-3 raises the tunnel card while the bound tunnel is down or failing", () => {
    for (const state of ["down", "failing"] as const) {
      expect(threadReconnectNeed({ failure: null, link: link({ state }) })).toMatchObject({
        kind: "tunnel-down",
        source: "session",
      });
    }
  });

  it("#958/AC-3 shows no card while the bound tunnel is starting", () => {
    expect(threadReconnectNeed({ failure: null, link: link({ state: "starting" }) })).toBeNull();
  });

  it("#880/AC-3 shows no card once the session is valid and the tunnel is up", () => {
    const failure = { itemId: "b", kind: "tunnel-down" } as const;
    expect(threadReconnectNeed({ failure, link: link() })).toBeNull();
  });

  it("#880/AC-1 raises the matching card from a tool result with no bound tunnel", () => {
    const failure = { itemId: "b", kind: "aws-login-expired" } as const;
    expect(threadReconnectNeed({ failure, link: null })).toEqual({
      kind: "aws-login-expired",
      source: "tool-result",
      connectionId: null,
      sessionId: null,
      failureId: "b",
    });
  });
});
