// oxlint-disable effecttsgo/node-builtin-import -- The scenario reads the server's settings file.
// Shared by the avatar style scenarios, drawn in
// docs/wireframes/agent-avatar-style.wireframe.html.
import * as NodeFSP from "node:fs/promises";
import * as NodePath from "node:path";

import {
  AGENT_AVATAR_NAMES,
  CommandId,
  EnvironmentHttpApi,
  type FrameworkAgentSelection,
  MessageId,
  ProviderDriverKind,
  ProviderInstanceId,
  ThreadId,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Effect from "effect/Effect";
import * as Path from "effect/Path";
import { FetchHttpClient } from "effect/http";
import * as HttpApiClient from "effect/http-api/HttpApiClient";

import { T3_HOME } from "../e2e.config.ts";
import { makeState, rpcClient, runPromise } from "./t3.ts";

const isRecord = (value: unknown): value is Record<string, unknown> =>
  typeof value === "object" && value !== null;

export const storedSetting = async (key: string): Promise<unknown> => {
  const settings: unknown = JSON.parse(
    await NodeFSP.readFile(NodePath.join(T3_HOME, "userdata/settings.json"), "utf8"),
  );
  return isRecord(settings) ? settings[key] : undefined;
};

/** Turns on the agent catalog and Auto, with the replay ACP fixture as their provider. */
export const enableAgents = (baseUrl: string) =>
  runPromise(
    Effect.gen(function* () {
      const path = yield* Path.Path;
      const fixture = yield* path.fromFileUrl(
        new URL("./fixtures/auto-coordination-agent.mjs", import.meta.url),
      );
      const rpc = yield* rpcClient(T3_HOME, baseUrl);
      yield* rpc["server.updateSettings"]({
        patch: {
          frameworkAgentCatalogEnabled: true,
          frameworkAutoEnabled: true,
          // Any name: Auto's imagery must not depend on it.
          autoDisplayName: "Kleber",
        },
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

/**
 * Puts the avatars back to how a fresh install has them: style Personagens, no upload for any
 * agent or for Auto. The scenarios share one server, so each calls this at its start and its end.
 */
export const resetAvatars = (baseUrl: string) =>
  runPromise(
    Effect.gen(function* () {
      const issued = yield* makeState(T3_HOME).cli([
        "auth",
        "session",
        "issue",
        "--token-only",
        "--label",
        "scenario",
      ]);
      const headers = { authorization: `Bearer ${issued.stdout.trim()}` };
      const client = yield* HttpApiClient.make(EnvironmentHttpApi, { baseUrl });
      yield* client.autoIcon.remove({ headers });
      yield* Effect.forEach(
        AGENT_AVATAR_NAMES,
        (agent) => client.autoIcon.agentRemove({ headers, params: { agent } }),
        { discard: true },
      );
      const rpc = yield* rpcClient(T3_HOME, baseUrl);
      yield* rpc["server.updateSettings"]({ patch: { agentAvatarStyle: "characters" } });
    }).pipe(Effect.scoped, Effect.provide(FetchHttpClient.layer)),
  );

export const launchThread = (
  baseUrl: string,
  project: string,
  agentSelection: FrameworkAgentSelection,
  text: string,
) =>
  runPromise(
    Effect.gen(function* () {
      const id = ThreadId.make(`avatar-style-${yield* Clock.currentTimeMillis}`);
      const rpc = yield* rpcClient(T3_HOME, baseUrl);
      const snapshot = yield* rpc["orchestration.getArchivedShellSnapshot"]({});
      const projectId = snapshot.projects.find((p) => p.workspaceRoot === project)!.id;
      yield* rpc["orchestration.launchThread"]({
        commandId: CommandId.make(`launch:${id}`),
        threadId: id,
        projectId,
        title: "Estilo dos avatares",
        modelSelection: {
          instanceId: ProviderInstanceId.make("autoFixture"),
          model: "auto-fixture",
        },
        agentSelection,
        runtimeMode: "approval-required",
        interactionMode: "default",
        workspaceStrategy: { type: "root" },
        initialMessage: { messageId: MessageId.make(`message:${id}`), text, attachments: [] },
      });
      return { threadId: id };
    }).pipe(Effect.scoped),
  );
