import { RegistryContext } from "@effect/atom-react";
import {
  BearerConnectionCredential,
  BearerConnectionProfile,
  BearerConnectionRegistration,
  BearerConnectionTarget,
} from "@t3tools/client-runtime/connection";
import { runAtomCommand } from "@t3tools/client-runtime/state/runtime";
import { EnvironmentId, WS_METHODS, type MachineAwsConnector } from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import { useEffect } from "react";
import { describe, expect, it, vi } from "vite-plus/test";

import { environmentCatalog } from "~/connection/catalog";
import { appAtomRegistry } from "~/rpc/atomRegistry";
import {
  answerRpc,
  disconnectEnvironment,
  installFakeEnvironment,
  type FakeDriver,
} from "../../../test/fakeEnvironment";
import { render } from "../../../test/render";
import type { MachineAwsEnvironmentsSource } from "./machineAwsEnvironments";
import { useMachineAwsEnvironments } from "./useMachineAwsEnvironments";

// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- the socket is the only fake layer; a connected environment needs the in-process driver.
vi.mock(
  "../../../../../packages/client-runtime/src/connection/driver.ts",
  async (importOriginal) => {
    const [actual, { fakeDriver }, Layer] = await Promise.all([
      importOriginal<{
        readonly ConnectionDriver: import("effect/Context").Key<unknown, FakeDriver>;
      }>(),
      import("../../../test/fakeEnvironment"),
      import("effect/Layer"),
    ]);
    return { ...actual, layer: Layer.succeed(actual.ConnectionDriver, fakeDriver) };
  },
);

const FIRST = EnvironmentId.make("environment-first");
const SECOND = EnvironmentId.make("environment-second");
const RETURNING = EnvironmentId.make("environment-returning");
const STEADY = EnvironmentId.make("environment-steady");

const NO_SESSIONS: MachineAwsConnector = {
  state: "valid",
  cli: { found: true, version: 2, deviceCodeSupported: true },
  configFile: { status: "ok" },
  sessions: [],
  outOfScope: [],
};

async function connectEnvironment(environmentId: EnvironmentId) {
  const connectionId = `connection-${environmentId}`;
  const route = { connectionId, environmentId, label: environmentId };
  await runAtomCommand(
    appAtomRegistry,
    environmentCatalog.register,
    new BearerConnectionRegistration({
      target: new BearerConnectionTarget(route),
      profile: new BearerConnectionProfile({
        ...route,
        httpBaseUrl: window.location.origin,
        wsBaseUrl: window.location.origin.replace(/^http/, "ws"),
      }),
      credential: new BearerConnectionCredential({ token: "fixture" }),
    }),
  );
  return {
    [Symbol.asyncDispose]: async () => {
      await runAtomCommand(appAtomRegistry, environmentCatalog.remove, environmentId);
    },
  };
}

function Probe({
  onResult,
}: {
  readonly onResult: (source: MachineAwsEnvironmentsSource) => void;
}) {
  const source = useMachineAwsEnvironments();
  useEffect(() => {
    onResult(source);
  });
  return null;
}

const mount = async () => {
  const hooked: { source: MachineAwsEnvironmentsSource | null } = { source: null };
  const screen = await render(
    <RegistryContext.Provider value={appAtomRegistry}>
      <Probe onResult={(source) => void (hooked.source = source)} />
    </RegistryContext.Provider>,
    { router: false, locale: false },
  );
  const source = (): MachineAwsEnvironmentsSource => {
    if (hooked.source === null) throw new Error("the hook did not render");
    return hooked.source;
  };
  return { source, [Symbol.asyncDispose]: () => screen[Symbol.asyncDispose]() };
};

const readOf = (source: MachineAwsEnvironmentsSource, environmentId: EnvironmentId) =>
  source.environments.find((environment) => environment.environmentId === environmentId)?.read;

describe("useMachineAwsEnvironments refresh", () => {
  it("re-reads every listed environment, or only the one it is given", async () => {
    using _fake = installFakeEnvironment([]);
    const asked = vi.fn();
    using _sessions = answerRpc(WS_METHODS.machineAwsSessions, () =>
      Effect.sync(() => {
        asked();
        return NO_SESSIONS;
      }),
    );
    await using _first = await connectEnvironment(FIRST);
    await using _second = await connectEnvironment(SECOND);
    await using mounted = await mount();
    const bothRead = () => {
      expect(mounted.source().environments).toHaveLength(2);
      expect(readOf(mounted.source(), FIRST)?.status).toBe("ready");
      expect(readOf(mounted.source(), SECOND)?.status).toBe("ready");
    };
    await vi.waitFor(bothRead);

    const initial = {
      first: readOf(mounted.source(), FIRST),
      second: readOf(mounted.source(), SECOND),
    };
    asked.mockClear();
    mounted.source().refresh();
    await vi.waitFor(() => {
      expect(readOf(mounted.source(), FIRST)).not.toBe(initial.first);
      expect(readOf(mounted.source(), SECOND)).not.toBe(initial.second);
    });
    expect(asked).toHaveBeenCalledTimes(2);

    const afterAll = {
      first: readOf(mounted.source(), FIRST),
      second: readOf(mounted.source(), SECOND),
    };
    asked.mockClear();
    mounted.source().refresh(SECOND);
    await vi.waitFor(() => expect(readOf(mounted.source(), SECOND)).not.toBe(afterAll.second));
    expect(readOf(mounted.source(), FIRST)).toBe(afterAll.first);
    expect(asked).toHaveBeenCalledOnce();
  });
});

describe("useMachineAwsEnvironments reconnect", () => {
  it("#960/AC-1 #960/AC-2 re-reads an environment's sessions once when it reconnects, and not while it stays connected", async () => {
    using _fake = installFakeEnvironment([]);
    const asked = vi.fn();
    using _sessions = answerRpc(WS_METHODS.machineAwsSessions, () =>
      Effect.sync(() => {
        asked();
        return NO_SESSIONS;
      }),
    );
    await using _returning = await connectEnvironment(RETURNING);
    await using mounted = await mount();
    const connectedOf = (environmentId: EnvironmentId) =>
      mounted
        .source()
        .environments.find((environment) => environment.environmentId === environmentId)?.connected;
    await vi.waitFor(() => expect(readOf(mounted.source(), RETURNING)?.status).toBe("ready"));
    const returningRead = readOf(mounted.source(), RETURNING);

    asked.mockClear();
    await using _steady = await connectEnvironment(STEADY);
    await vi.waitFor(() => expect(readOf(mounted.source(), STEADY)?.status).toBe("ready"));
    expect(readOf(mounted.source(), RETURNING)).toBe(returningRead);
    expect(asked).toHaveBeenCalledOnce();

    const dropped = await disconnectEnvironment(RETURNING);
    await vi.waitFor(() => expect(connectedOf(RETURNING)).toBe(false));
    asked.mockClear();
    dropped.reconnect();
    await vi.waitFor(() => {
      expect(connectedOf(RETURNING)).toBe(true);
      expect(readOf(mounted.source(), RETURNING)).not.toBe(returningRead);
      expect(readOf(mounted.source(), RETURNING)?.status).toBe("ready");
    });
    const steadyRead = readOf(mounted.source(), STEADY);
    mounted.source().refresh(STEADY);
    await vi.waitFor(() => expect(readOf(mounted.source(), STEADY)).not.toBe(steadyRead));
    expect(asked).toHaveBeenCalledTimes(2);
  });
});

describe("useMachineAwsEnvironments sign-in commands", () => {
  it("rejects with the failure itself when the command fails", async () => {
    using _fake = installFakeEnvironment([]);
    const failure = new Error("the sign-in did not start");
    using _sessions = answerRpc(WS_METHODS.machineAwsSessions, () => Effect.succeed(NO_SESSIONS));
    using _start = answerRpc(WS_METHODS.machineAwsSignInStart, () => Effect.die(failure));
    await using _environment = await connectEnvironment(FIRST);
    await using mounted = await mount();
    await vi.waitFor(() => expect(readOf(mounted.source(), FIRST)?.status).toBe("ready"));

    await expect(mounted.source().signIn(FIRST, "acme")).rejects.toBe(failure);
  });
});
