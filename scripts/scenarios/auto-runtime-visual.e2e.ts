import * as Path from "effect/Path";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import {
  CommandId,
  DEFAULT_FRAMEWORK_AGENT,
  MessageId,
  ProviderInstanceId,
  ProviderDriverKind,
  ThreadId,
} from "@t3tools/contracts";
import { expect } from "e2e";
import { T3_HOME } from "../e2e.config.ts";
import { makeState, rpcClient, runPromise, test, WEB } from "./t3.ts";

const configureFixture = (baseUrl: string) =>
  runPromise(
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const fixture = yield* path.fromFileUrl(
        new URL("./fixtures/auto-coordination-agent.mjs", import.meta.url),
      );
      const rpc = yield* rpcClient(T3_HOME, baseUrl);
      yield* rpc["server.updateSettings"]({
        patch: { frameworkAgentCatalogEnabled: true, frameworkAutoEnabled: true },
        providerInstanceMutation: {
          operation: "upsert",
          instanceId: ProviderInstanceId.make("autoFixture"),
          instance: {
            driver: ProviderDriverKind.make("acpRegistry"),
            displayName: "Auto boundary fixture",
            enabled: true,
            config: { source: "local", commandPath: process.execPath, commandArgs: [fixture] },
          },
        },
      });
    }).pipe(Effect.scoped),
  );

test(
  "Auto runtime completes administrative coordination after local workspace preparation",
  WEB,
  async ({ t3, app, screen }) => {
    await configureFixture(app.baseUrl!);
    const state = makeState(T3_HOME);
    const project = await state.state.project("auto-runtime-validation", {
      "README.md": "Isolated Auto runtime validation.\n",
    });
    const id = ThreadId.make(`auto-ui-${await runPromise(Clock.currentTimeMillis)}`);
    await runPromise(
      Effect.gen(function* () {
        const rpc = yield* rpcClient(T3_HOME, app.baseUrl!);
        const snapshot = yield* rpc["orchestration.getArchivedShellSnapshot"]({});
        const projectId = snapshot.projects.find((p) => p.workspaceRoot === project)!.id;
        yield* rpc["orchestration.launchThread"]({
          commandId: CommandId.make(`launch:${id}`),
          threadId: id,
          projectId,
          title: "Auto · Recapitulação administrativa",
          modelSelection: {
            instanceId: ProviderInstanceId.make("autoFixture"),
            model: "auto-fixture",
          },
          agentSelection: DEFAULT_FRAMEWORK_AGENT,
          runtimeMode: "approval-required",
          interactionMode: "default",
          workspaceStrategy: { type: "root" },
          initialMessage: {
            messageId: MessageId.make(`message:${id}`),
            text: "desculpe, onde paramos aqui?",
            attachments: [],
          },
        });
      }).pipe(Effect.scoped),
    );

    await t3.open({ threadId: id });
    await screen
      .getByText("Ainda não há trabalho especializado iniciado.", { exact: false })
      .first()
      .waitFor({ timeout: 90000 });
    await runPromise(
      Effect.gen(function* () {
        const rpc = yield* rpcClient(T3_HOME, app.baseUrl!);
        const projection = yield* rpc["orchestration.getThreadProjection"]({ threadId: id });
        expect(projection.runs.at(-1)?.status).toBe("completed");
      }).pipe(Effect.scoped),
    );
    await app.screenshot("auto-administrative-after-preparation");
    await screen.getByRole("textbox").fill("Investigue a API AGUARDAR");
    await screen.getByRole("textbox").press("Enter");
    await screen
      .getByText("Investigação encaminhada ao especialista.", { exact: false })
      .first()
      .waitFor({ timeout: 90000 });
    await app.screenshot("auto-specialist-delegated");
    await screen.getByRole("textbox").fill("Continue investigando a API AGUARDAR");
    await screen.getByRole("textbox").press("Enter");
    await screen
      .getByText("Continuação encaminhada ao mesmo especialista.", { exact: false })
      .first()
      .waitFor({ timeout: 90000 });
    await app.screenshot("auto-active-specialist-followup");
    const childId = await runPromise(
      Effect.gen(function* () {
        const rpc = yield* rpcClient(T3_HOME, app.baseUrl!);
        const parent = yield* rpc["orchestration.getThreadProjection"]({ threadId: id });
        expect(parent.subagents).toHaveLength(1);
        const childId = parent.subagents[0]!.childThreadId!;
        const child = yield* rpc["orchestration.getThreadProjection"]({ threadId: childId });
        expect(child.runs.map((run) => run.status)).toEqual(["running", "queued"]);
        expect(parent.runs.at(-1)?.autoSpecialistInteraction?.runtimeDecision?.action).toBe(
          "continue",
        );
        return childId;
      }).pipe(Effect.scoped),
    );
    await screen.getByRole("textbox").fill("Planeje uma interface independente PARALELO AGUARDAR");
    await screen.getByRole("textbox").press("Enter");
    await screen
      .getByText("Trabalho independente encaminhado em paralelo.", { exact: false })
      .first()
      .waitFor({ timeout: 90000 });
    await runPromise(
      Effect.gen(function* () {
        const rpc = yield* rpcClient(T3_HOME, app.baseUrl!);
        const parent = yield* rpc["orchestration.getThreadProjection"]({ threadId: id });
        expect(parent.subagents).toHaveLength(2);
        expect(parent.subagents.map((task) => task.status)).toEqual(["running", "running"]);
        expect(parent.thread.explicitHandoff).toBeUndefined();
      }).pipe(Effect.scoped),
    );
    await app.screenshot("auto-parallel-specialists-same-chat");
    await t3.open({ threadId: encodeURIComponent(childId) });
    const stop = screen.getByRole("button", "Stop generation");
    await stop.waitFor({ timeout: 60000 });
    await stop.tap();
    await stop.waitFor({ state: "hidden", timeout: 60000 });
    await app.screenshot("auto-specialist-stopped");

    await expect(
      screen.getByText("Auto coordination needs attention", { exact: false }),
    ).not.toBeVisible();
  },
);

test("Auto preserves permission refusal on follow-up", WEB, async ({ t3, app, screen }) => {
  await configureFixture(app.baseUrl!);
  const state = makeState(T3_HOME);
  const project = await state.state.project("auto-runtime-validation", {
    "README.md": "Isolated Auto runtime validation.\n",
  });
  const id = ThreadId.make(`auto-permission-${await runPromise(Clock.currentTimeMillis)}`);
  await runPromise(
    Effect.gen(function* () {
      const rpc = yield* rpcClient(T3_HOME, app.baseUrl!);
      const snapshot = yield* rpc["orchestration.getArchivedShellSnapshot"]({});
      const projectId = snapshot.projects.find((p) => p.workspaceRoot === project)!.id;
      yield* rpc["orchestration.launchThread"]({
        commandId: CommandId.make(`launch:${id}`),
        threadId: id,
        projectId,
        title: "Auto · Recusa de permissão",
        modelSelection: {
          instanceId: ProviderInstanceId.make("autoFixture"),
          model: "auto-fixture",
        },
        agentSelection: DEFAULT_FRAMEWORK_AGENT,
        runtimeMode: "approval-required",
        interactionMode: "default",
        workspaceStrategy: { type: "root" },
        initialMessage: {
          messageId: MessageId.make(`message:${id}`),
          text: "Investigue a API PERMISSAO",
          attachments: [],
        },
      });
    }).pipe(Effect.scoped),
  );

  await t3.open({ threadId: id });
  await screen
    .getByText("Investigação encaminhada ao especialista.", { exact: false })
    .first()
    .waitFor({ timeout: 60000 });
  const childId = await runPromise(
    Effect.gen(function* () {
      const rpc = yield* rpcClient(T3_HOME, app.baseUrl!);
      const parent = yield* rpc["orchestration.getThreadProjection"]({ threadId: id });
      expect(parent.subagents).toHaveLength(1);
      return parent.subagents[0]!.childThreadId!;
    }).pipe(Effect.scoped),
  );
  await t3.open({ threadId: encodeURIComponent(childId) });
  await screen.getByRole("button", "Decline").waitFor({ timeout: 60000 });
  await app.screenshot("auto-specialist-permission-pending");
  await screen.getByRole("button", "Decline").tap();
  await screen
    .getByText("Permissão respondida;", { exact: false })
    .first()
    .waitFor({ timeout: 60000 });
  await app.screenshot("auto-specialist-permission-declined");
  await t3.open({ threadId: id });
  await screen.getByRole("textbox").fill("Continue investigando a API PERMISSAO");
  await screen.getByRole("textbox").press("Enter");
  await screen
    .getByText("Permissão pendente ou recusada.", { exact: false })
    .first()
    .waitFor({ timeout: 60000 });
  await runPromise(
    Effect.gen(function* () {
      const rpc = yield* rpcClient(T3_HOME, app.baseUrl!);
      const parent = yield* rpc["orchestration.getThreadProjection"]({ threadId: id });
      const child = yield* rpc["orchestration.getThreadProjection"]({ threadId: childId });
      expect(parent.subagents).toHaveLength(1);
      expect(child.runs).toHaveLength(1);
      expect(parent.runs.at(-1)?.autoSpecialistInteraction?.runtimeDecision?.action).toBe(
        "blocked",
      );
    }).pipe(Effect.scoped),
  );
  await app.screenshot("auto-refusal-blocks-followup");
});
