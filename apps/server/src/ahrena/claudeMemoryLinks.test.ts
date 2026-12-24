import * as NodeAssert from "node:assert/strict";
import { it } from "vite-plus/test";
import { linkedNotes } from "./claudeMemoryLinks.ts";

it.each([
  ["list fence", "- ```md\n  [Sample](example.md)\n  ```"],
  ["quoted indentation", ">     [Sample](example.md)"],
  ["escaped backtick", "\\` then `[Sample](example.md)`"],
  ["indented block", "    [Sample](example.md)"],
  ["tab", "\t[Sample](example.md)"],
  ["inline", "`[Sample](example.md)`"],
  ["multiple backticks", "``example `[Sample](example.md) text``"],
  ["multiline", "`multiline\n[Sample](example.md)`"],
  ["tilde fence", "~~~md\n[Sample](example.md)\n~~~"],
  ["image", "![Sample](example.md)"],
  ["image with linked alt text", "![alt [example](example.md)](photo.png)"],
  ["multiline image", "![alt\n[example](example.md)](photo.md)"],
  ["inline comment", "Text <!-- [example](example.md) -->"],
  ["multiline comment", "<!--\n[example](example.md)\n-->"],
])("#697/AC-9 skips %s and keeps the following real note", (_, example) => {
  NodeAssert.deepEqual(
    [...linkedNotes(example + "\n\n- [Style](team%20style.md#format)")],
    ["team style.md"],
  );
});

it("#697/AC-9 ignores indented examples directly after inline code", () => {
  const index = [
    "`[Sample](example.md)`",
    "    [Sample](example.md)",
    "\t[Sample](example.md)",
    "``example `[Sample](example.md) text``",
    "`multiline",
    "[Sample](example.md)`",
    "~~~md",
    "[Sample](example.md)",
    "~~~",
    "- [Style](team%20style.md#format)",
  ].join("\n");
  NodeAssert.deepEqual([...linkedNotes(index)], ["team style.md"]);
});

it("#697/AC-9 keeps nested list notes and later links outside images and comments", () => {
  const index = [
    "- Parent",
    "    - [Child](child.md)",
    "        - [Grandchild](grandchild.md)",
    "",
    "![alt [example](example.md)](photo.md) [Visible](visible.md)",
    "Text <!-- [hidden](hidden.md) --> [Next](next.md)",
  ].join("\n");
  NodeAssert.deepEqual(
    [...linkedNotes(index)],
    ["child.md", "grandchild.md", "visible.md", "next.md"],
  );
});

it("#697/AC-9 resolves forward, collapsed and shortcut references in first-use order", () => {
  const index = [
    "[First][Team   STYLE] [Direct](direct.md) [Short][] [Implicit] [Repeat][team style]",
    "",
    "[Implicit]: implicit.md",
    "[team style]: team%20style.md#part",
    "[Short]: short.md",
    "[TEAM STYLE]: duplicate.md",
    "[Unused]: unused.md",
  ].join("\n");
  NodeAssert.deepEqual(
    [...linkedNotes(index)],
    ["team style.md", "direct.md", "short.md", "implicit.md"],
  );
});

it("#697/AC-9 excludes unsafe references, images, examples and shadowed definitions", () => {
  const index = [
    "[External] [Escape] [Encoded] [Session] ![Image][Photo] `[Example]` [Valid]",
    "",
    "[External]: https://example.org/a.md",
    "[External]: shadow.md",
    "[Escape]: ../secret.md",
    "[Encoded]: %2e%2e/private.md",
    "[Session]: session.jsonl",
    "[Photo]: photo.md",
    "[Example]: example.md",
    "[Valid]: valid.md",
  ].join("\n");
  NodeAssert.deepEqual([...linkedNotes(index)], ["valid.md"]);
});

it("#697/AC-9 walks deeply nested blocks without recursive traversal", () => {
  NodeAssert.deepEqual([...linkedNotes(">".repeat(4000) + " [Deep](deep.md)")], ["deep.md"]);
});

it("#697/AC-9 shares the 128 distinct note budget across references and direct links", () => {
  const direct = Array.from({ length: 127 }, (_, i) => "[Note](" + i + ".md)");
  const paths = [
    ...linkedNotes(
      [
        "[Ref]",
        ...direct,
        "[Copy](./ref.md)",
        "[Late]",
        "",
        "[Late]: late.md",
        "[Ref]: ref.md",
      ].join("\n"),
    ),
  ];
  NodeAssert.equal(paths.length, 128);
  NodeAssert.equal(paths[0], "ref.md");
  NodeAssert.equal(paths.at(-1), "126.md");
});
