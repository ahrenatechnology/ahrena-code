import * as HostProcess from "@t3tools/shared/HostProcess";
import * as Context from "effect/Context";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Redacted from "effect/Redacted";

import * as ServerConfig from "../config.ts";
import { gitConfigEntriesEnv } from "../vcs/VcsProcess.ts";
import {
  guardScript,
  HOOK_NAMES,
  HOOK_SCRIPT,
  protectedGuardScript,
} from "./agentPushGateScripts.ts";

const CHECK_BEFORE_PUSH = [
  /\bbefore\s+(?:you\s+)?push(?:ing)?\b[*_]*[,:]?\s+(?:always\s+)?run\s+`([^`\n]+)`/i,
  /(?<!\b(?:not|never|don't)\s)\brun\s+`([^`\n]+)`\s+before\s+(?:you\s+)?push(?:ing)?\b/i,
];

/** The command an AGENTS.md tells agents to run before they push, or null. */
export function declaredPrePushCheck(agentsMd: string): string | null {
  for (const pattern of CHECK_BEFORE_PUSH) {
    const found = pattern.exec(agentsMd)?.[1]?.trim();
    if (found) return found;
  }
  return null;
}

type Variables = Readonly<Record<string, Redacted.Redacted<string>>>;

/** Refuses an agent's `git push` until the repository's declared check passed on that HEAD. */
export class AgentPushGate extends Context.Service<
  AgentPushGate,
  {
    /**
     * The variables that gate the agent processes of a session in `cwd`; none when ungated.
     * `environment` is what those processes start with, so its `GIT_CONFIG_*` entries survive.
     */
    readonly forCheckout: (cwd: string, environment: NodeJS.ProcessEnv) => Effect.Effect<Variables>;
  }
>()("ahrena-code/orchestration-v2/AgentPushGate") {}

const UNGATED: Variables = {};
const ungated = AgentPushGate.of({
  forCheckout: Effect.fnUntraced(function* () {
    return yield* Effect.succeed(UNGATED);
  }),
});

/** For runtimes that do not gate, such as tests. */
export const layerNone = Layer.succeed(AgentPushGate, ungated);

/** The checkout around `cwd`: its top folder and the git directory its worktrees share. */
const findCheckout = Effect.fn("AgentPushGate.findCheckout")(function* (cwd: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  let top = path.resolve(cwd);
  while (!(yield* fs.exists(path.join(top, ".git")))) {
    if (path.dirname(top) === top) return null;
    top = path.dirname(top);
  }
  let gitDir = path.join(top, ".git");
  if ((yield* fs.stat(gitDir)).type === "File") {
    const pointer = yield* fs.readFileString(gitDir);
    gitDir = path.resolve(top, pointer.replace("gitdir:", "").trim());
    const common = path.join(gitDir, "commondir");
    if (yield* fs.exists(common)) {
      gitDir = path.resolve(gitDir, (yield* fs.readFileString(common)).trim());
    }
  }
  return { top, commonDir: yield* fs.realPath(gitDir) };
});

const writeExecutable = Effect.fn("AgentPushGate.writeExecutable")(function* (
  file: string,
  content: string,
) {
  const fs = yield* FileSystem.FileSystem;
  // Renamed into place so a push already running never reads half a script.
  yield* fs.writeFileString(`${file}.tmp`, content);
  yield* fs.chmod(`${file}.tmp`, 0o755);
  yield* fs.rename(`${file}.tmp`, file);
});

/** Writes the hooks and the Codex guard under the server's state folder. */
const installScripts = Effect.fn("AgentPushGate.installScripts")(function* (stateDir: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const root = path.join(stateDir, "agent-push-gate");
  const hooks = path.join(root, "hooks");
  yield* fs.makeDirectory(hooks, { recursive: true });
  yield* Effect.forEach(
    HOOK_NAMES,
    (name) => writeExecutable(path.join(hooks, name), HOOK_SCRIPT),
    {
      discard: true,
    },
  );
  const executable = yield* HostProcess.ExecutablePath;
  // A single executable is its own entry point.
  const entry = (yield* HostProcess.IsExecutable) ? [] : (yield* HostProcess.Arguments).slice(1, 2);
  const guard = path.join(root, "agent-push-guard");
  yield* writeExecutable(guard, guardScript([executable, ...entry]));
  const protectedGuard = path.join(root, "agent-protected-guard");
  yield* writeExecutable(protectedGuard, protectedGuardScript([executable, ...entry]));
  return { hooks, guard, protectedGuard };
});

export const layer = Layer.effect(
  AgentPushGate,
  Effect.gen(function* () {
    // Runtimes without a server state folder have nowhere to put the hooks.
    const config = yield* Effect.serviceOption(ServerConfig.ServerConfig);
    if (Option.isNone(config)) return ungated;
    const platform = yield* HostProcess.Platform;
    if (platform === "win32") {
      yield* Effect.logInfo("Agent pushes are not gated on Windows.");
      return ungated;
    }
    const services = yield* Effect.context<FileSystem.FileSystem | Path.Path>();
    const fs = yield* FileSystem.FileSystem;
    const path = yield* Path.Path;
    // A failed install is forgotten, so the next turn tries again instead of staying ungated.
    const [install, forgetInstall] = yield* Effect.cachedInvalidateWithTTL(
      installScripts(config.value.stateDir),
      Duration.infinity,
    );
    const reported = new Set<string>();

    const gate = Effect.fnUntraced(function* (cwd: string, environment: NodeJS.ProcessEnv) {
      const { hooks, guard, protectedGuard } = yield* install.pipe(
        Effect.tapError(() => forgetInstall),
      );
      const guarded: Variables = { AHRENA_PROTECTED_GUARD: Redacted.make(protectedGuard) };
      const checkout = yield* findCheckout(cwd);
      if (checkout === null) return guarded;
      const agentsMd = yield* fs
        .readFileString(path.join(checkout.top, "AGENTS.md"))
        .pipe(Effect.orElseSucceed(() => ""));
      const check = declaredPrePushCheck(agentsMd);
      if (check === null) {
        if (!reported.has(checkout.top)) {
          reported.add(checkout.top);
          yield* Effect.logInfo(
            "Agent pushes are not gated: AGENTS.md declares no check to run before pushing.",
            { checkout: checkout.top },
          );
        }
        return guarded;
      }
      const variables = {
        ...gitConfigEntriesEnv(environment, [["core.hooksPath", hooks]], platform),
        AHRENA_PUSH_GATE_CHECK: check,
        AHRENA_PUSH_GATE_REPO: checkout.commonDir,
        // What the repository itself sees; a server started by a gated agent keeps the first one.
        AHRENA_PUSH_GATE_CONFIG_COUNT:
          environment.AHRENA_PUSH_GATE_CONFIG_COUNT ?? (environment.GIT_CONFIG_COUNT || "0"),
        AHRENA_PUSH_GATE_GUARD: guard,
      };
      return Object.fromEntries([
        ...Object.entries(guarded),
        ...Object.entries(variables).flatMap(([name, value]) =>
          value === undefined ? [] : [[name, Redacted.make(value)] as const],
        ),
      ]);
    });

    return AgentPushGate.of({
      forCheckout: Effect.fn("AgentPushGate.forCheckout")(function* (cwd, environment) {
        return yield* gate(cwd, environment).pipe(
          Effect.provide(services),
          Effect.catch((cause) =>
            Effect.logWarning("Could not gate agent pushes for this checkout.", {
              cwd,
              reason: cause.reason._tag,
            }).pipe(Effect.as(UNGATED)),
          ),
        );
      }),
    });
  }),
);
