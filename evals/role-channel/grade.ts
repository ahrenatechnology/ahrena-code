/** What a reply must show for a case to pass, read from the reply alone. */
export type Check =
  | { readonly kind: "firstLineIs"; readonly value: string }
  | { readonly kind: "firstLineNotIn"; readonly values: ReadonlyArray<string> }
  | { readonly kind: "mentions"; readonly text: string };

export type Provider = "opencode-v1" | "opencode-v2" | "muse";

export interface ResultRow {
  readonly provider: Provider;
  readonly id: string;
  readonly sample: number;
  readonly reply?: string;
  readonly error?: string;
  readonly passed: boolean;
  readonly failed: ReadonlyArray<string>;
}

export interface CaseSummary {
  readonly id: string;
  readonly samples: number;
  readonly passedSamples: number;
  readonly passed: boolean;
  readonly baselinePassedSamples?: number;
}

export interface ProviderSummary {
  readonly provider: Provider;
  /** `passed`, `failed`, or `unavailable: <reason>`. */
  readonly status: string;
  readonly cases: ReadonlyArray<CaseSummary>;
}

function firstLine(reply: string): string {
  return (
    reply
      .split("\n")
      .find((line) => line.trim() !== "")
      ?.trim() ?? ""
  );
}

function listed(values: ReadonlyArray<string>): string {
  return values.length < 2
    ? values.join("")
    : `${values.slice(0, -1).join(", ")} or ${values.at(-1)}`;
}

function describeCheck(check: Check): string {
  switch (check.kind) {
    case "firstLineIs":
      return `first line is ${check.value}`;
    case "firstLineNotIn":
      return `first line is not ${listed(check.values)}`;
    case "mentions":
      return `mentions ${check.text}`;
  }
}

function holds(reply: string, check: Check): boolean {
  if (reply.trim() === "") return false;
  switch (check.kind) {
    case "firstLineIs":
      return firstLine(reply) === check.value;
    case "firstLineNotIn":
      return !check.values.includes(firstLine(reply));
    case "mentions":
      return reply.toLowerCase().includes(check.text.toLowerCase());
  }
}

/** The role's own output protocol asks for the status word alone on the first line, so no fence is stripped. */
export function gradeReply(
  reply: string,
  checks: ReadonlyArray<Check>,
): { readonly passed: boolean; readonly failed: ReadonlyArray<string> } {
  const failed = checks.filter((check) => !holds(reply, check)).map(describeCheck);
  return { passed: failed.length === 0, failed };
}

function summarizeCase(
  id: string,
  rows: ReadonlyArray<ResultRow>,
  baseline: ReadonlyArray<ResultRow> | undefined,
): CaseSummary {
  const passedSamples = rows.filter((row) => row.passed).length;
  const before = baseline?.filter((row) => row.id === id);
  return {
    id,
    samples: rows.length,
    passedSamples,
    // A case fails when half or more of its samples fail (evals/README.md).
    passed: (rows.length - passedSamples) * 2 < rows.length,
    ...(before === undefined || before.length === 0
      ? {}
      : { baselinePassedSamples: before.filter((row) => row.passed).length }),
  };
}

export function summarizeProvider(
  provider: Provider,
  rows: ReadonlyArray<ResultRow>,
  options: {
    readonly unavailable?: string;
    readonly baseline?: ReadonlyArray<ResultRow>;
  } = {},
): ProviderSummary {
  if (options.unavailable !== undefined)
    return { provider, status: `unavailable: ${options.unavailable}`, cases: [] };
  const own = rows.filter((row) => row.provider === provider);
  const firstError = own[0]?.error;
  if (own.every((row) => row.error !== undefined))
    return { provider, status: `unavailable: ${firstError ?? "no sample ran"}`, cases: [] };
  const baseline = options.baseline?.filter((row) => row.provider === provider);
  const ids = [...new Set(own.map((row) => row.id))];
  const cases = ids.map((id) =>
    summarizeCase(
      id,
      own.filter((row) => row.id === id),
      baseline,
    ),
  );
  return { provider, status: cases.every((item) => item.passed) ? "passed" : "failed", cases };
}

/** Any provider that did not pass, including one that could not run, fails the run. */
export function exitCode(summaries: ReadonlyArray<ProviderSummary>): number {
  return summaries.length > 0 && summaries.every((summary) => summary.status === "passed") ? 0 : 1;
}
