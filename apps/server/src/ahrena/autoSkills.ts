// oxlint-disable effecttsgo/node-builtin-import -- The decision contexts that carry a skill are built synchronously.
import * as NodeFS from "node:fs";
import * as NodePath from "node:path";

export const AUTO_SKILL_NAMES = ["delegating", "following-up", "ahrena-tools"] as const;
export type AutoSkillName = (typeof AUTO_SKILL_NAMES)[number];

// The bundle inlines the skill files (vite.config.ts); run from source, they are read from here.
declare const __AHRENA_AUTO_SKILLS__: Record<AutoSkillName, string> | undefined;

/** The whole text of one Auto skill, as it is installed in the snapshot and carried by a note. */
export function autoSkill(name: AutoSkillName): string {
  const text =
    typeof __AHRENA_AUTO_SKILLS__ === "undefined"
      ? NodeFS.readFileSync(NodePath.join(import.meta.dirname, "skills", `${name}.md`), "utf8")
      : __AHRENA_AUTO_SKILLS__[name];
  return text.trim();
}
