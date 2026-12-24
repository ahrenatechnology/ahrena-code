import { describe, expect, it } from "vite-plus/test";
import { learningKind, claudeProjectFolder } from "./autoMemory.ts";

describe("claudeProjectFolder", () => {
  it.each([
    ["/Users/ana/work/acme-app", "-Users-ana-work-acme-app"],
    [
      "/Users/ana/.ahrena-code/scratch/2026-12-09-a_b",
      "-Users-ana--ahrena-code-scratch-2026-12-09-a-b",
    ],
    ["/tmp/a b/ç", "-tmp-a-b--"],
  ])("#532/AC-4 names the project folder of %j", (cwd, folder) => {
    expect(claudeProjectFolder(cwd)).toBe(folder);
  });

  it("#532/AC-4 keeps a path of 200 characters whole", () => {
    const cwd = `/${"a".repeat(199)}`;
    expect(claudeProjectFolder(cwd)).toBe(`-${"a".repeat(199)}`);
  });

  it("#532/AC-4 cuts a longer path to 200 characters and a base-36 hash of the whole path", () => {
    const cwd = `/${"a".repeat(260)}`;
    const folder = claudeProjectFolder(cwd);
    expect(folder.slice(0, 201)).toBe(`-${"a".repeat(199)}-`);
    // Claude Code's hash: the Java string hash of the path, as a base-36 absolute value.
    expect(folder.slice(201)).toBe("ldr47l");
    expect(claudeProjectFolder(`${cwd}b`)).not.toBe(folder);
  });
});

it("#698/AC-3 requires an explicit single user statement", () => {
  expect(learningKind("Correção: faça assim")).toBe("correction");
  expect(learningKind("Decisão: manter")).toBe("decision");
  expect(learningKind("Feedback: avoid this")).toBe("feedback");
  for (const text of [
    "Decision: ",
    "A decision: try",
    "Feedback: ok\nquoted",
    "Decision: \nquoted",
    "> Decision: quoted",
  ])
    expect(learningKind(text)).toBeUndefined();
});
