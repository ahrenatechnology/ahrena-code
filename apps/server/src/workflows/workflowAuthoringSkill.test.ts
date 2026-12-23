import * as NodeServices from "@effect/platform-node/NodeServices";
import { assert, it } from "@effect/vitest";
import * as Effect from "effect/Effect";

import { readWorkflowAuthoringSkill } from "./workflowAuthoringSkill.ts";

it.layer(NodeServices.layer)("workflow authoring skill", (it) => {
  it.effect("#576/AC-2 reads the skill's body from the repo without its front matter", () =>
    Effect.gen(function* () {
      const skill = yield* readWorkflowAuthoringSkill();
      assert.isTrue(skill.startsWith("# Ahrena Code workflows"));
    }),
  );
});
