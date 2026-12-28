import { assert, it } from "@effect/vitest";
import { extract } from "./knowledgeEvidence.ts";
const record = {
  reference: "doc",
  author: "author",
  occurredAt: 20,
  text: "Decision: Use queues\nPreference: token=unsafe\nuser: secret\nLesson: avoid retries",
};
it("#786/AC-3 #786/AC-5 retains safe claims and deduplicates across sources", () => {
  const items = extract(record, ["decision", "preference", "lesson"]);
  assert.deepEqual(
    items.map((i) => i.summary),
    ["Use queues", "avoid retries"],
  );
  assert.equal(
    items[0]?.fingerprint,
    extract({ ...record, reference: "other" }, ["decision"])[0]?.fingerprint,
  );
  assert.notInclude(JSON.stringify(items), "unsafe");
});

it("#786/AC-3 marks conflicting and superseded evidence separately", () => {
  const items = extract(
    { ...record, text: "Conflict decision: Keep queues\nSuperseded ADR: Remove queues" },
    ["decision", "architecture"],
  );
  assert.deepEqual(
    items.map((i) => i.relation),
    ["conflict", "superseded"],
  );
});

it("#786/AC-3 recognizes first-person decisions and lessons in English and Portuguese", () => {
  const text = [
    "Decidimos manter o SQLite para este projeto",
    "We decided to use queues.",
    "Prefiro mensagens curtas.",
    "I prefer short replies.",
    "Corrigindo, use a porta 8080.",
    "Actually, use a queue instead.",
    "Aprendemos que a fila precisa de limites.",
    "We learned to retry slowly.",
  ].join("\n");
  assert.deepEqual(
    extract({ ...record, text }, ["decision", "preference", "correction", "lesson"]).map(
      (i) => i.category,
    ),
    [
      "decision",
      "decision",
      "preference",
      "preference",
      "correction",
      "correction",
      "lesson",
      "lesson",
    ],
  );
});
it("#786/AC-3 rejects reported decisions, questions, code, secrets and attributed quotes", () => {
  const text = [
    "> We decided to wait",
    '"Decidimos usar SQLite"',
    "They said: We decided to wait",
    "Decision: Should we proceed?",
    "Decidimos manter isso?",
    "We decided to store password=unsafe",
    "~~~",
    "We decided to parse code",
    "~~~",
    "According to Pat, we decided to wait",
    "We decided to wait, said Pat.",
  ].join("\n");
  assert.deepEqual(extract({ ...record, text }, ["decision"]), []);
});
it("#786/AC-3 recognizes Markdown and explicit changes without merging opposites", () => {
  const text = [
    "## Decision",
    "Use SQLite.",
    "## Consequences",
    "Do not cache.",
    "- **Preferência:** temas claros",
    "We decided not to use SQLite.",
    "We replaced SQLite with Postgres.",
  ].join("\n");
  const items = extract(
    { ...record, text },
    ["architecture", "preference", "decision", "correction"],
    "adr",
  );
  assert.deepEqual(
    items.map((i) => i.category),
    ["architecture", "preference", "architecture", "correction"],
  );
  assert.equal(items[2]?.relation, "conflict");
  assert.equal(items[3]?.relation, "superseded");
});

it("#786/AC-3 separates memory headings from quotations and potential credentials", () => {
  const text = [
    "## Preferências",
    "- respostas curtas",
    "- API_KEY=synthetic",
    "- 'They said to keep it'",
    "## Context",
    "O correto é usar uma fila.",
    "We prefer this per the vendor.",
    "We decided to keep access_token=example",
    "We decided to use SQLite, according to Sam.",
  ].join("\n");
  const items = extract({ ...record, text }, ["decision", "preference", "correction"], "codex");
  assert.deepEqual(
    items.map((i) => i.summary),
    ["respostas curtas", "O correto é usar uma fila."],
  );
});
