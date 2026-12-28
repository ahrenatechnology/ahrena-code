// oxlint-disable-next-line effecttsgo/node-builtin-import -- Stable opaque references across import attempts.
import * as NodeCrypto from "node:crypto";
import type { Evidence, ImportScope } from "../persistence/KnowledgeImportStore.ts";

export const digest = (...parts: readonly unknown[]): string =>
  NodeCrypto.hash("sha256", JSON.stringify(parts), "hex");
export interface Document {
  readonly reference: string;
  readonly author: string;
  readonly occurredAt: number;
  readonly text: string;
}
const labels: ReadonlyMap<string, Evidence["category"]> = new Map([
  ["decision", "decision"],
  ["decisão", "decision"],
  ["architecture", "architecture"],
  ["adr", "architecture"],
  ["correction", "correction"],
  ["correção", "correction"],
  ["preference", "preference"],
  ["preferência", "preference"],
  ["lesson", "lesson"],
  ["lição", "lesson"],
  ["preferências", "preference"],
  ["preferences", "preference"],
  ["lessons", "lesson"],
  ["lições", "lesson"],
  ["decisions", "decision"],
  ["decisões", "decision"],
  ["corrections", "correction"],
  ["correções", "correction"],
]);
export function safeClaim(value: string): boolean {
  return (
    value.trim().length > 0 &&
    value.length <= 512 &&
    !/(?:[\w-]*(?:key|token|password|secret|senha|credential|passwd|auth)[\w-]*)\s*[:=]/iu.test(
      value,
    ) &&
    !/[\p{Cc}\p{Cf}]|@|:\/\/|-----|[\w-]{24,}|\b(?:user|assistant|developer|system)\s*:|\b(?:ignore|execute|bearer|authorization|password|senha|token|secret|cookie|credential|api[_ -]?key|private[_ -]?key)\b|(?:sk-|gh[pousr]_|github_pat_)[\w-]{8,}/iu.test(
      value,
    )
  );
}
const natural: ReadonlyArray<readonly [Evidence["category"], RegExp]> = [
  [
    "correction",
    /^(?:corrigindo|na verdade|correto é|o correto é|em vez de|substituímos|trocamos|não use mais|actually|instead of|we replaced|we switched from|we no longer|não usamos mais|the correct (?:way|value) is|do not use .* anymore)[ ,:]+\S/iu,
  ],
  [
    "lesson",
    /^(?:aprendemos|aprendi|a lição foi|we learned|we learnt|i learned|the lesson was) +\S/iu,
  ],
  [
    "preference",
    /^(?:eu prefiro|prefiro|preferimos|minha preferência é|i prefer|we prefer|my preference is|please always|por favor,? sempre) +\S/iu,
  ],
  [
    "decision",
    /^(?:decidimos|decidi|optamos por|escolhemos|vamos manter|ficou decidido que|we decided|i decided|we agreed|we chose|we will (?:use|keep)|we settled on) +\S/iu,
  ],
];
function relationFor(summary: string, marker?: string): Evidence["relation"] {
  if (
    marker === "superseded" ||
    /^(?:we replaced|we switched from|we no longer|não usamos mais|substituímos|trocamos|não use mais)|\b(?:superseded by|substituíd[oa] por|instead of|em vez de)\b/iu.test(
      summary,
    )
  )
    return "superseded";
  if (
    marker === "conflict" ||
    /\b(?:contradicts|conflicts with|contradiz|em conflito com|decided not to|decidimos não|actually|corrigindo)\b/iu.test(
      summary,
    )
  )
    return "conflict";
  return "current";
}
function claim(line: string, section: Evidence["category"] | undefined, adr: boolean) {
  const cleaned = line
    .replace(/^\s*(?:[-*+] |\d+[.)] )?/u, "")
    .replace(/\*\*/gu, "")
    .trim();
  if (
    !cleaned ||
    /^[>“"'‘]|[?？]|\b(?:said|according to|reported by|disse|segundo|afirmou|perguntou|asked|alguém disse|per the|as quoted|conforme|de acordo com)\b|["“”]|(?:https?:|\]\()/iu.test(
      cleaned,
    )
  )
    return;
  const match = /^(?:(conflict|superseded|conflito|substituída) +)?([\p{L}]+): +(.+)$/iu.exec(
    cleaned,
  );
  const label = labels.get(match?.[2]?.toLowerCase() ?? "");
  const inferred = natural.find(([, pattern]) => pattern.test(cleaned))?.[0];
  const category = label ?? inferred ?? section;
  const summary = label ? match?.[3]?.trim() : cleaned;
  if (
    !category ||
    !summary ||
    !safeClaim(summary) ||
    /^(?:[>'‘`]|[-*] +[>'‘])|\b(?:did (?:we|you)|can (?:we|you)|could (?:we|you)|será que)\b/iu.test(
      summary,
    ) ||
    /^(?:he |she |they |ele |ela |eles |elas |what |why |should |será |como |por que |se |if |maybe |talvez |proposed|proposta|draft|rascunho)/iu.test(
      summary,
    )
  )
    return;
  const marker = match?.[1]?.toLowerCase();
  return {
    summary,
    category: adr && category === "decision" ? ("architecture" as const) : category,
    relation: relationFor(
      summary,
      marker === "conflito" ? "conflict" : marker === "substituída" ? "superseded" : marker,
    ),
  };
}

export function extract(
  doc: Document,
  categories: readonly Evidence["category"][],
  source?: ImportScope["source"],
): Evidence[] {
  const items: Evidence[] = [];
  let fence: string | undefined;
  let section: Evidence["category"] | undefined;
  for (const [index, line] of doc.text.split(/\r?\n/u).entries()) {
    const delimiter = /^\s*(`{3,}|~{3,})/u.exec(line)?.[1];
    if (delimiter) {
      if (!fence) fence = delimiter;
      else if (delimiter.startsWith(fence)) fence = undefined;
      continue;
    }
    if (fence || /^(?: {4}|\t)/u.test(line) || line.length > 1024) continue;
    const heading = /^#{1,6} +(.+)$/u.exec(line)?.[1];
    if (heading) {
      section =
        source === "adr" || source === "claude" || source === "codex"
          ? labels.get(heading.trim().toLowerCase())
          : undefined;
      continue;
    }
    const candidate = claim(line, section, source === "adr");
    if (!candidate || !categories.includes(candidate.category)) continue;
    const { summary } = candidate;
    const normalized = summary.normalize("NFKC").toLowerCase().replace(/\s+/gu, " ");
    items.push({
      ...candidate,
      author: digest(doc.author),
      reference: digest(doc.reference, index),
      occurredAt: doc.occurredAt,
      fingerprint: digest(normalized),
      exactFingerprint: NodeCrypto.hash("sha256", summary, "hex"),
    });
  }
  return items;
}
