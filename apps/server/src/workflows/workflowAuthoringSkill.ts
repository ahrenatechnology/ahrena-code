import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";

// The bundle inlines the skill file (vite.config.ts); run from source, it is read from the repo.
declare const __AHRENA_WORKFLOWS_SKILL__: string | undefined;

/** The body of the `ahrena-workflows` skill: its front matter only decides when an agent loads it. */
export const readWorkflowAuthoringSkill = Effect.fn("workflowAuthoringSkill.read")(function* () {
  const fileSystem = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const skill =
    typeof __AHRENA_WORKFLOWS_SKILL__ === "undefined"
      ? yield* fileSystem.readFileString(
          path.join(import.meta.dirname, "../../../../skills/ahrena-workflows/SKILL.md"),
        )
      : __AHRENA_WORKFLOWS_SKILL__;
  return skill.replace(/^---\n[\s\S]*?\n---\n/, "").trim();
});
