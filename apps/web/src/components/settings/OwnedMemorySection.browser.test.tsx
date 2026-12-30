import "~/index.css";
import {
  EnvironmentId,
  EnvironmentAuthorizationError,
  AuthSettingsWriteScope,
  AuthOrchestrationReadScope,
  type AuthSessionState,
  type OwnedMemoryStatus,
} from "@t3tools/contracts";
import { Effect } from "effect";
import { RegistryContext } from "@effect/atom-react";
import { AsyncResult, Atom, AtomRegistry } from "effect/reactivity";
import { expect, it, vi } from "vite-plus/test";

import { auditAccessibility } from "../../../test/axe";
import { act, fakeTimers, render } from "../../../test/render";
import { serverEnvironment } from "../../state/server";
import { formatDateTimeTimestamp } from "../../timestampFormat";
import { environmentSession } from "../../state/session";
import {
  MemoryModalEntry,
  ServicesSettingsContent,
  OwnedMemoryState,
  OwnedMemorySection,
  type OwnedMemoryView,
} from "./OwnedMemorySection";

it("keeps focus through memory changes and limits recovery to authorized reads", async () => {
  const disable = vi.fn();
  const enable = vi.fn();
  const refresh = vi.fn();
  const base = { restartCount: 0, actions: { restart: vi.fn(), disable, enable }, refresh };
  const section = (view: OwnedMemoryView) => <OwnedMemorySection view={view} />;
  await using screen = await render(section({ ...base, state: "ready" }), { locale: "pt-BR" });
  const region = screen.getByRole("region", { name: "Memória do Ahrena" });
  await expect.element(region.getByText("0", { exact: true })).toBeVisible();
  const off = region.getByRole("button", { name: "Desligar" });
  await off.click();
  expect(disable).toHaveBeenCalledOnce();
  await screen.rerender(section({ ...base, state: "disabling" }));
  await expect.element(off).toHaveFocus();
  await expect.element(off).toHaveAttribute("aria-disabled", "true");
  await screen.rerender(section({ ...base, state: "disabled" }));
  const on = region.getByRole("button", { name: "Reativar" });
  await expect.element(on).toHaveFocus();
  await on.click();
  await screen.rerender(section({ ...base, state: "unavailable", reason: "restart_limit" }));
  await expect.element(region.getByRole("button", { name: "Reiniciar" })).toHaveFocus();
  await expect
    .element(region.getByRole("alert"))
    .toHaveTextContent("O limite de reinícios foi atingido.");
  await screen.rerender(section({ state: "unknown", refresh }));
  await region.getByRole("button", { name: "Consultar estado" }).click();
  expect(refresh).toHaveBeenCalledOnce();
  expect(enable).toHaveBeenCalledOnce();
  await screen.rerender(section({ ...base, state: "ready", actions: {} }));
  await expect.element(region.getByRole("button")).toHaveTextContent("Atualizar");
  await screen.rerender(section({ state: "denied" }));
  await expect.element(region.getByRole("button")).not.toBeInTheDocument();
  await expect.element(region.getByText("Reinícios")).not.toBeInTheDocument();
});

it("separates failed reads from service failures and prevents repeated changes", async () => {
  const refresh = vi.fn();
  const restart = vi.fn();
  const base = { restartCount: null, actions: { restart }, refresh };
  const section = (view: OwnedMemoryView) => <OwnedMemorySection view={view} />;
  await using screen = await render(section({ state: "noEnvironment" }));
  const region = screen.getByRole("region", { name: "Ahrena memory" });
  await expect.element(region.getByRole("button")).toHaveTextContent("Open Environments");
  await screen.rerender(section({ state: "loading" }));
  await expect.element(region.getByRole("button")).not.toBeInTheDocument();
  for (const state of ["unsupported", "readFailed"] as const) {
    await screen.rerender(section({ state, refresh }));
    await region.getByRole("button").click();
    await expect.element(region.getByText("Failed", { exact: true })).not.toBeInTheDocument();
  }
  expect(refresh).toHaveBeenCalledTimes(2);
  for (const state of ["starting", "restarting", "enabling"] as const) {
    await screen.rerender(section({ ...base, state, actions: { restart, enable: restart } }));
    await expect.element(region.getByRole("button")).toHaveAttribute("aria-disabled", "true");
    await expect
      .element(region.getByRole("group", { name: "Restarts" }))
      .toHaveTextContent("Unavailable");
  }
  await screen.rerender(
    section({ ...base, state: "unavailable", rejected: { action: "restart" } }),
  );
  await expect
    .element(region.getByRole("alert"))
    .toHaveTextContent("Could not restart memory. Reason unavailable.");
  await expect.element(region.getByRole("button")).toHaveTextContent("Restart");
  expect(restart).not.toHaveBeenCalled();
});

it("#699 confirms only a completed restart, scopes controls and recovers by reading", async () => {
  const ready = {
    state: "ready",
    enabled: true,
    restartCount: 0,
    reason: null,
  } satisfies OwnedMemoryStatus;
  const pending = Promise.withResolvers<OwnedMemoryStatus>();
  const restart = vi.fn(() => pending.promise);
  const read = vi
    .fn<() => Promise<OwnedMemoryStatus>>()
    .mockResolvedValueOnce(ready)
    .mockRejectedValueOnce(new Error("private detail"))
    .mockResolvedValue({ ...ready, state: "unavailable", reason: "restart_limit" });
  const controls = {
    read,
    actions: {
      restart,
      disable: async () => ({ ...ready, state: "disabled", enabled: false }) as const,
      enable: async () => ready,
    },
  };
  await using screen = await render(
    <OwnedMemoryState environmentId="remote" controls={controls} />,
    { locale: "pt-BR" },
  );
  const region = screen.getByRole("region", { name: "Memória do Ahrena" });
  const button = (name: string) => region.getByRole("button", { name });
  await button("Reiniciar").click();
  await expect.element(button("Desligar")).toHaveAttribute("aria-disabled", "true");
  const confirmation = region.getByText("Memória reiniciada.");
  await expect.element(confirmation).not.toBeInTheDocument();
  pending.resolve(ready);
  await expect.element(confirmation).toBeVisible();
  await expect.element(region.getByText("0", { exact: true })).toBeVisible();
  await button("Desligar").click();
  await expect.element(confirmation).not.toBeInTheDocument();
  await button("Reativar").click();
  await expect.element(button("Reiniciar")).toBeVisible();
  await screen.rerender(
    <OwnedMemoryState environmentId="local" controls={{ read, actions: {} }} />,
  );
  await expect
    .element(region.getByRole("alert"))
    .toHaveTextContent("Não foi possível consultar a memória deste ambiente.");
  await expect.element(region.getByText(/private detail/)).not.toBeInTheDocument();
  await button("Tentar novamente").click();
  await expect
    .element(region.getByRole("alert"))
    .toHaveTextContent("O limite de reinícios foi atingido.");
  await expect.element(button("Reiniciar")).not.toBeInTheDocument();
  expect(restart).toHaveBeenCalledOnce();
});

it("#699 withdraws controls and ignores an in-flight response across disconnect and access loss", async () => {
  const ready = {
    state: "ready",
    enabled: true,
    restartCount: 17,
    reason: null,
  } satisfies OwnedMemoryStatus;
  const pending = Promise.withResolvers<OwnedMemoryStatus>();
  const restart = vi.fn(() => pending.promise);
  const read = vi.fn(async () => ready);
  const refresh = vi.fn();
  const panel = (
    <OwnedMemoryState environmentId="remote" controls={{ read, actions: { restart } }} />
  );
  await using screen = await render(panel);
  const region = screen.getByRole("region", { name: "Ahrena memory" });
  await region.getByRole("button", { name: "Restart" }).click();
  await screen.rerender(
    <OwnedMemoryState environmentId="remote" controls={{ disconnected: true, refresh }} />,
  );
  await region.getByRole("button", { name: "Try again" }).click();
  expect(refresh).toHaveBeenCalledOnce();
  await screen.rerender(panel);
  await expect.element(region.getByText("17")).toBeVisible();
  await screen.rerender(
    <OwnedMemoryState environmentId="remote" controls={{ read, actions: {} }} />,
  );
  await expect.element(region.getByRole("button", { name: "Refresh" })).toBeVisible();
  await screen.rerender(<OwnedMemoryState environmentId="remote" controls="denied" />);
  pending.resolve(ready);
  await pending.promise;
  await expect
    .element(region.getByRole("alert"))
    .toHaveTextContent("You don't have permission to view memory in this environment.");
  await expect.element(region.getByText("17")).not.toBeInTheDocument();
  await expect.element(region.getByRole("button")).not.toBeInTheDocument();
  expect(restart).toHaveBeenCalledOnce();
});

it("#699 keeps the failure visible and offers only activation after a failed stop", async () => {
  const read = async (): Promise<OwnedMemoryStatus> => ({
    state: "unavailable",
    enabled: false,
    reason: "start_failed",
    restartCount: 2,
  });
  const actions = { restart: read, disable: read, enable: read };
  await using screen = await render(
    <OwnedMemoryState environmentId="remote" controls={{ read, actions }} />,
    { locale: "pt-BR" },
  );
  const region = screen.getByRole("region", { name: "Memória do Ahrena" });
  await expect.element(region.getByText("Falha", { exact: true })).toBeVisible();
  expect(
    region
      .getByRole("button")
      .all()
      .map((button) => button.element().textContent),
  ).toEqual(["Reativar"]);
  await expect
    .element(region.getByRole("group", { name: "Reinícios" }))
    .toHaveAccessibleDescription(
      "Conta as tentativas automáticas de reinício. O contador volta a zero quando você reinicia a memória manualmente.",
    );
});

it("#699 announces rejection and read failure together until access is lost", async () => {
  const read = vi
    .fn<() => Promise<OwnedMemoryStatus>>()
    .mockResolvedValueOnce({ state: "ready", enabled: true, restartCount: 7, reason: null })
    .mockRejectedValue(new Error("private detail"));
  const disable = vi.fn<() => Promise<"rejected">>().mockResolvedValue("rejected");
  await using screen = await render(
    <OwnedMemoryState environmentId="remote" controls={{ read, actions: { disable } }} />,
    { locale: "pt-BR" },
  );
  const region = screen.getByRole("region", { name: "Memória do Ahrena" });
  await region.getByRole("button", { name: "Desligar" }).click();
  await expect.element(region.getByRole("button", { name: "Tentar novamente" })).toBeVisible();
  expect(region.getByRole("alert").element().textContent).toBe(
    "Não foi possível desligar a memória. Não foi possível consultar a memória deste ambiente.",
  );
  await expect.element(region.getByText("7", { exact: true })).not.toBeInTheDocument();
  await region.getByRole("button").click();
  expect(read).toHaveBeenCalledTimes(3);
  expect(region.getByRole("alert").element().textContent).toBe(
    "Não foi possível desligar a memória. Não foi possível consultar a memória deste ambiente.",
  );
  expect(disable).toHaveBeenCalledOnce();
  await screen.rerender(<OwnedMemoryState environmentId="remote" controls="denied" />);
  await expect.element(region.getByText(/Não foi possível/)).not.toBeInTheDocument();
  await expect.element(region.getByRole("button")).not.toBeInTheDocument();
});

it("#699 reads only the connected selection, checks command grants and refreshes after rejection", async () => {
  const remote = EnvironmentId.make("remote");
  const local = EnvironmentId.make("local");
  const ready = {
    state: "ready",
    enabled: true,
    restartCount: 9,
    reason: null,
  } satisfies OwnedMemoryStatus;
  let status: OwnedMemoryStatus = { ...ready, state: "unavailable", reason: "runtime_unavailable" };
  const query = Atom.make(Effect.sync(() => status)).pipe(Atom.keepAlive);
  using read = vi.spyOn(serverEnvironment, "ownedMemoryStatus").mockReturnValue(query);
  const yes = Atom.make(true);
  const no = Atom.make(false);
  using restartGrant = vi
    .spyOn(serverEnvironment.restartOwnedMemory, "permissionAtom")
    .mockImplementation((id) => (id === remote ? yes : no));
  using toggleGrant = vi
    .spyOn(serverEnvironment.setOwnedMemoryEnabled, "permissionAtom")
    .mockReturnValue(no);
  using restart = vi.spyOn(serverEnvironment.restartOwnedMemory, "run").mockReturnValue(
    Effect.fail(
      new EnvironmentAuthorizationError({
        requiredScope: AuthSettingsWriteScope,
        message: "private detail",
      }),
    ),
  );
  const session = (allowed: boolean) =>
    AsyncResult.success<AuthSessionState>({
      authenticated: true,
      scopes: allowed ? [AuthOrchestrationReadScope] : [],
      auth: {
        policy: "remote-reachable",
        bootstrapMethods: ["one-time-token"],
        sessionMethods: ["bearer-access-token"],
        sessionCookieName: "t3_session",
      },
    });
  const registry = AtomRegistry.make();
  const sessionAtom = Atom.make(session(false)).pipe(Atom.keepAlive);
  using access = vi.spyOn(environmentSession, "sessionStateAtom").mockReturnValue(sessionAtom);
  const scope: { machine: string | undefined; connected: boolean } = {
    machine: "remote",
    connected: true,
  };
  const panel = () => (
    <RegistryContext value={registry}>
      <input aria-label="Search settings" />
      <ServicesSettingsContent
        machine={scope.machine}
        environments={[local, remote].map((environmentId) => ({
          environmentId,
          connection: { phase: scope.connected ? "connected" : "offline" },
        }))}
      />
    </RegistryContext>
  );
  await using screen = await render(panel());
  await expect
    .element(screen.getByRole("alert"))
    .toHaveTextContent("You don't have permission to view memory in this environment.");
  expect(access).toHaveBeenCalledWith(remote);
  expect(read).not.toHaveBeenCalled();
  await act(async () => registry.set(sessionAtom, session(true)));
  await expect
    .element(screen.getByRole("alert"))
    .toHaveTextContent("The memory service is unavailable.");
  expect(read).toHaveBeenCalledExactlyOnceWith({ environmentId: remote, input: {} });
  expect(restartGrant).toHaveBeenCalledWith(remote);
  expect(toggleGrant).toHaveBeenCalledWith(remote);
  expect(await auditAccessibility(screen.container)).toEqual([]);
  status = ready;
  await screen.getByRole("button", { name: "Restart", exact: true }).click();
  await expect.element(screen.getByText("Running", { exact: true })).toBeVisible();
  await expect.element(screen.getByRole("alert")).toHaveTextContent("Could not restart memory.");
  expect(screen.container.textContent).not.toContain("private detail");
  expect(restart).toHaveBeenCalledExactlyOnceWith(expect.anything(), {
    environmentId: remote,
    input: {},
  });
  restart.mockReturnValue(Effect.interrupt);
  await screen.getByRole("button", { name: "Restart", exact: true }).click();
  await screen.getByRole("button", { name: "Check status" }).click();
  await expect.element(screen.getByText("Running", { exact: true })).toBeVisible();
  expect(restart).toHaveBeenCalledTimes(2);
  scope.machine = undefined;
  await screen.rerender(panel());
  await expect.element(screen.getByRole("button", { name: "Open Environments" })).toBeVisible();
  scope.machine = "removed";
  await screen.rerender(panel());
  await expect.element(screen.getByRole("button", { name: "Open Environments" })).toBeVisible();
  scope.machine = "local";
  scope.connected = false;
  await screen.rerender(panel());
  await expect.element(screen.getByRole("button", { name: "Try again" })).toBeVisible();
  expect(read).toHaveBeenCalledTimes(3);
  scope.connected = true;
  await screen.rerender(panel());
  await expect.element(screen.getByRole("button", { name: "Refresh" })).toBeVisible();
  expect(read).toHaveBeenLastCalledWith({ environmentId: local, input: {} });
  const refresh = screen.getByRole("button", { name: "Refresh" });
  refresh.element().focus();
  await expect.element(refresh).toHaveFocus();
  await act(async () => registry.set(sessionAtom, session(false)));
  await expect.element(screen.getByRole("button")).not.toBeInTheDocument();
  await expect.element(screen.getByText("Ahrena memory", { exact: true })).toHaveFocus();
  expect(await auditAccessibility(screen.container)).toEqual([]);
  expect(read).toHaveBeenCalledTimes(4);

  await act(async () => registry.set(sessionAtom, session(true)));
  await expect.element(refresh).toBeVisible();
  const search = screen.getByRole("textbox", { name: "Search settings" });
  search.element().focus();
  await act(async () => registry.set(sessionAtom, session(false)));
  await expect.element(refresh).not.toBeInTheDocument();
  await expect.element(search).toHaveFocus();
});

it("#797/AC-1 gates storage preferences and resets drafts across environments", async () => {
  const id = EnvironmentId.make("synthetic");
  const other = EnvironmentId.make("second");
  const yes = Atom.make(true);
  const settings = await import("../../state/memory");
  const panel = (machine: string) => (
    <ServicesSettingsContent
      machine={machine}
      environments={[id, other].map((environmentId) => ({
        environmentId,
        connection: { phase: "connected" },
      }))}
    />
  );
  const available = {
    status: "available",
    localModelInstalled: true,
    supportsColdCompression: true,
    canEnableObservationRetention: false,
    preferences: {
      localEmbeddings: false,
      semanticDedup: false,
      coldCompression: false,
      maintenance: "daily",
      observationRetentionDays: null,
    },
  } as const;
  using _grant = vi.spyOn(settings.readMemoryPreferences, "permissionAtom").mockReturnValue(yes);
  using _write = vi.spyOn(settings.writeMemoryPreferences, "permissionAtom").mockReturnValue(yes);
  using read = vi
    .spyOn(settings.readMemoryPreferences, "run")
    .mockReturnValue(Effect.succeed(available));
  using write = vi
    .spyOn(settings.writeMemoryPreferences, "run")
    .mockReturnValue(Effect.succeed({ status: "applied" } as const));
  await using screen = await render(panel(id));
  const embeddings = screen.getByRole("switch", { name: "Local embeddings" });
  await embeddings.click();
  await screen.rerender(panel(other));
  await expect.element(embeddings).not.toBeChecked();
  expect(read).toHaveBeenLastCalledWith(expect.anything(), { environmentId: other, input: {} });
  await screen.rerender(panel(id));
  await expect.element(embeddings).not.toBeChecked();
  _grant.mockReturnValue(Atom.make(false));
  await screen.rerender(panel(other));
  await expect.element(embeddings).not.toBeInTheDocument();
  expect(write).not.toHaveBeenCalled();
});

it("#1045/AC-2 leaves Integrations a row that opens the Memory modal on its settings", async () => {
  await using screen = await render(<MemoryModalEntry />, { router: "/settings/services" });
  await expect.element(screen.getByText("Memory access")).not.toBeInTheDocument();
  await screen.getByRole("button", { name: "Open memory settings" }).click();
  await expect.poll(() => screen.router?.state.location.href).toBe("/memory?section=settings");
});

const restartHistory = [
  { at: "2026-12-29T10:00:00.000Z", cause: "restart_limit" },
  { at: "2026-12-30T09:00:00.000Z", cause: "start_failed" },
  { at: "2026-12-30T11:58:00.000Z", cause: "process_exited" },
] as const;

it("#1231/AC-1 shows a restart on the open panel without a manual refresh and keeps focus", async () => {
  using _timers = fakeTimers();
  const ready = {
    state: "ready",
    enabled: true,
    restartCount: 0,
    reason: null,
    restartHistory: [],
  } satisfies OwnedMemoryStatus;
  const read = vi
    .fn<() => Promise<OwnedMemoryStatus>>()
    .mockResolvedValueOnce(ready)
    .mockResolvedValue({ ...ready, restartCount: 1, restartHistory: restartHistory.slice(2) });
  await using screen = await render(
    <OwnedMemoryState environmentId="remote" controls={{ read, actions: { restart: read } }} />,
  );
  await act(() => vi.advanceTimersByTimeAsync(0));
  const region = screen.getByRole("region", { name: "Ahrena memory" });
  const restart = region.getByRole("button", { name: "Restart" });
  restart.element().focus();
  expect(region.getByRole("group", { name: "Restarts" }).element().textContent).toBe("0");
  await act(() => vi.advanceTimersByTimeAsync(5000));
  expect(region.getByRole("group", { name: "Restarts" }).element().textContent).toBe("1");
  expect(region.getByRole("list", { name: "Restart history" }).element().textContent).toContain(
    "The process exited and an automatic restart began.",
  );
  expect(screen.container.textContent).not.toContain("Checking memory…");
  expect(document.activeElement).toBe(restart.element());
  expect(read).toHaveBeenCalledTimes(2);
});

it("#1231/AC-2 lists restarts newest first with when and why and keeps them through a restart", async () => {
  vi.setSystemTime(new Date("2026-12-30T12:00:00.000Z"));
  await using _clock = { [Symbol.asyncDispose]: async () => void vi.useRealTimers() };
  const view = {
    state: "ready",
    restartCount: 0,
    restartHistory,
    actions: { restart: vi.fn() },
    refresh: vi.fn(),
  } satisfies OwnedMemoryView;
  const section = (next: OwnedMemoryView) => <OwnedMemorySection view={next} />;
  await using screen = await render(section(view), { locale: "pt-BR" });
  const list = screen.getByRole("list", { name: "Histórico de reinícios" });
  const items = () =>
    list
      .getByRole("listitem")
      .all()
      .map((item) => item.element().textContent);
  await expect.element(list).toBeVisible();
  expect(items()).toEqual([
    expect.stringMatching(/^há 2min.*O processo encerrou e um reinício automático começou\.$/),
    expect.stringMatching(/^há 3h.*O reinício automático não iniciou a memória e parou\.$/),
    expect.stringMatching(/^há 1d.*O processo encerrou no limite e os reinícios pararam\.$/),
  ]);
  const time = list.getByRole("listitem").first().element().querySelector("time");
  expect(time?.dateTime).toBe(restartHistory[2].at);
  expect(time?.tabIndex).toBe(0);
  expect(items()[0]).toContain(formatDateTimeTimestamp(restartHistory[2].at, "locale"));
  for (const state of ["restarting", "disabled", "unavailable"] as const) {
    await screen.rerender(section({ ...view, state }));
    expect(items()).toHaveLength(3);
  }
  expect(await auditAccessibility(screen.container)).toEqual([]);
});

it("#1231/AC-4 shows the panel as before when the server sends no restart history", async () => {
  const view = { state: "ready", restartCount: 3, actions: {}, refresh: vi.fn() } as const;
  await using screen = await render(<OwnedMemorySection view={view} />);
  const region = screen.getByRole("region", { name: "Ahrena memory" });
  await expect.element(region.getByText("3", { exact: true })).toBeVisible();
  for (const next of [view, { ...view, restartHistory: [] }]) {
    await screen.rerender(<OwnedMemorySection view={next} />);
    await expect.element(region.getByRole("list")).not.toBeInTheDocument();
    await expect.element(region.getByText("Restart history")).not.toBeInTheDocument();
  }
});
