import {
  FRAMEWORK_REVISION,
  type EnvironmentId,
  OrchestratorMcpCapabilitiesInput,
  OrchestratorMcpCapabilitiesResult,
  OrchestratorMcpFailure,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Tool from "effect/ai/Tool";

import type * as McpInvocationContext from "../mcp/McpInvocationContext.ts";
import type * as PeerForwarding from "./PeerForwarding.ts";

/** `orchestrator_capabilities` there. Its toolkit imports the delegation module, so it is described here. */
export const RemoteCapabilitiesTool = Tool.make("orchestrator_capabilities", {
  parameters: OrchestratorMcpCapabilitiesInput,
  success: OrchestratorMcpCapabilitiesResult,
  failure: OrchestratorMcpFailure,
  failureMode: "return",
});

/**
 * A server that predates canonical roles drops `agentSelection` when it decodes the launch
 * and starts a thread without the role, so only one that advertises this framework revision
 * is sent one.
 */
export const requireCanonicalRoles = (
  features: OrchestratorMcpCapabilitiesResult["features"],
  label: string,
): Effect.Effect<void, OrchestratorMcpFailure> => {
  const accepted = features.canonicalRoleRevisions;
  if (accepted === undefined) {
    return Effect.fail(
      new OrchestratorMcpFailure({
        code: "invalid_request",
        message: `Environment ${label} does not support canonical roles; update Ahrena Code there, or delegate without a canonical role (from a thread that has none). Nothing was launched.`,
      }),
    );
  }
  return accepted.includes(FRAMEWORK_REVISION)
    ? Effect.void
    : Effect.fail(
        new OrchestratorMcpFailure({
          code: "invalid_request",
          message: `Environment ${label} does not accept framework revision ${FRAMEWORK_REVISION.slice(0, 7)} for canonical roles (it accepts ${accepted.map((revision) => revision.slice(0, 7)).join(", ")}). Update Ahrena Code on whichever side is older, or delegate without a canonical role (from a thread that has none). Nothing was launched.`,
        }),
      );
};

/** The check for a call that carries a role straight to a linked environment, which reads its capabilities first. */
const requireRemoteCanonicalRoles = Effect.fn("canonicalRoles.requireRemote")(function* (
  forwarding: PeerForwarding.PeerForwarding["Service"],
  scope: McpInvocationContext.McpInvocationScope,
  environmentId: EnvironmentId,
): Effect.fn.Return<OrchestratorMcpCapabilitiesResult["features"], OrchestratorMcpFailure> {
  const capabilities = yield* forwarding.call(scope, RemoteCapabilitiesTool, environmentId, {});
  const label = yield* forwarding.links(scope).pipe(
    Effect.map(
      (listed) => listed.links.find((link) => link.environmentId === environmentId)?.label,
    ),
    Effect.orElseSucceed(() => undefined),
  );
  yield* requireCanonicalRoles(capabilities.features, label ?? environmentId);
  return capabilities.features;
});

/** What a launch bound for a linked environment checks first: a call that names a role needs the other side to know roles. */
export const requireRemoteCanonicalRolesFor = (
  params: { readonly agentSelection?: unknown },
  forwarding: PeerForwarding.PeerForwarding["Service"],
  scope: McpInvocationContext.McpInvocationScope,
  environmentId: EnvironmentId,
): Effect.Effect<
  OrchestratorMcpCapabilitiesResult["features"] | undefined,
  OrchestratorMcpFailure
> =>
  params.agentSelection === undefined
    ? Effect.undefined
    : requireRemoteCanonicalRoles(forwarding, scope, environmentId);
