import type { PreparedConnection } from "@t3tools/client-runtime/connection";
import {
  BearerConnectionTarget,
  type ConnectionTarget,
  PrimaryConnectionTarget,
  SshConnectionTarget,
} from "@t3tools/client-runtime/connection";
import { EnvironmentId } from "@t3tools/contracts";
import { afterEach, describe, expect, it, vi } from "vite-plus/test";

import { hostEnvironmentIdAtom } from "../../state/primaryEnvironment";
import { appAtomRegistry } from "../../rpc/atomRegistry";
import { isLocalConnection } from "./providerSignInRouting";

const environmentId = EnvironmentId.make("environment");
const loopback = "http://127.0.0.1:23773";
const base = { environmentId, label: "Environment" };

const connection = (target: ConnectionTarget): PreparedConnection => ({
  environmentId,
  label: "Environment",
  httpBaseUrl: loopback,
  socketUrl: "ws://127.0.0.1:23773/ws",
  httpAuthorization: null,
  target,
});

const primary = new PrimaryConnectionTarget({
  ...base,
  httpBaseUrl: loopback,
  wsBaseUrl: "ws://127.0.0.1:23773",
});
const bearer = (connectionId: string) => new BearerConnectionTarget({ ...base, connectionId });

describe("isLocalConnection", () => {
  afterEach(() => {
    vi.unstubAllGlobals();
    appAtomRegistry.set(hostEnvironmentIdAtom, null);
  });

  it.each([
    ["a manual SSH LocalForward", bearer("manual"), true, false],
    ["an SSH environment", new SshConnectionTarget({ ...base, connectionId: "ssh" }), true, false],
    ["a loopback environment added in the browser", bearer("manual"), false, false],
    ["the desktop's primary environment", primary, true, true],
    ["a desktop-managed local backend", bearer("local:wsl"), true, true],
    ["the browser's own server", primary, false, true],
  ])("#811/AC-1 classifies %s", (_name, target, desktop, local) => {
    vi.stubGlobal("window", desktop ? { desktopBridge: {} } : {});

    expect(isLocalConnection(connection(target))).toBe(local);
  });

  it("#811/AC-5 keeps the service sharing the app's home local", () => {
    vi.stubGlobal("window", { desktopBridge: {} });
    appAtomRegistry.set(hostEnvironmentIdAtom, environmentId);

    expect(isLocalConnection(connection(bearer("manual")))).toBe(true);
  });
});
