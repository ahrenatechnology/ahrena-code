import * as NodeUtil from "node:util";
import * as NodeCrypto from "@effect/platform-node/NodeCrypto";
import * as NodeServices from "@effect/platform-node/NodeServices";
import {
  FRAMEWORK_REVISION,
  FrameworkAgentSelection,
  MUSE_DEFAULT_MODEL,
} from "@t3tools/contracts";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as FileSystem from "effect/FileSystem";
import * as Path from "effect/Path";
import * as Result from "effect/Result";
import * as Schema from "effect/Schema";
import { frameworkInstructions } from "../../apps/server/src/ahrena/frameworkRuntime.ts";
import { cases } from "./cases.ts";
import {
  type Provider,
  type ProviderSummary,
  type ResultRow,
  exitCode,
  gradeReply,
  summarizeProvider,
} from "./grade.ts";
import { openProvider } from "./providers.ts";

const PROVIDERS: ReadonlyArray<Provider> = ["opencode-v1", "opencode-v2", "muse"];
const FREE_OPENCODE_MODEL = "opencode/deepseek-v4.1-flash-free";
const DEFAULT_MODEL: Record<Provider, string> = {
  "opencode-v1": FREE_OPENCODE_MODEL,
  "opencode-v2": FREE_OPENCODE_MODEL,
  muse: MUSE_DEFAULT_MODEL,
};
const DEFAULT_BINARY: Record<Provider, string> = {
  "opencode-v1": "opencode",
  "opencode-v2": "opencode",
  muse: "muse",
};

const { values } = NodeUtil.parseArgs({
  options: {
    out: { type: "string" },
    provider: { type: "string" },
    model: { type: "string" },
    binary: { type: "string" },
    case: { type: "string" },
    samples: { type: "string", default: "3" },
    baseline: { type: "string" },
  },
});
const isProvider = (value: string): value is Provider =>
  (PROVIDERS as ReadonlyArray<string>).includes(value);
const providers = values.provider === undefined ? PROVIDERS : [values.provider].filter(isProvider);
const caseIds = values.case?.split(",");
const fixtures = cases.filter((fixture) => !caseIds || caseIds.includes(fixture.id));
const samples = Number(values.samples);
const { out } = values;
if (
  !out ||
  providers.length === 0 ||
  fixtures.length === 0 ||
  !Number.isSafeInteger(samples) ||
  samples < 1 ||
  (values.binary !== undefined && values.provider === undefined)
) {
  throw new Error(
    "Use --out <directory> [--provider opencode-v1|opencode-v2|muse] [--model <id>] [--binary <path>, with --provider] [--case <ids>] [--samples <count>] [--baseline <results.json>].",
  );
}

const ResultRows = Schema.fromJsonString(
  Schema.Array(
    Schema.Struct({
      provider: Schema.Literals(PROVIDERS),
      id: Schema.String,
      sample: Schema.Number,
      reply: Schema.optionalKey(Schema.String),
      error: Schema.optionalKey(Schema.String),
      passed: Schema.Boolean,
      failed: Schema.Array(Schema.String),
    }),
  ),
);
const decodeRows = Schema.decodeEffect(ResultRows);
const decodeSelection = Schema.decodeUnknownSync(FrameworkAgentSelection);
const encodeJson = Schema.encodeEffect(Schema.fromJsonString(Schema.Unknown));

const failureReason = (failure: unknown): string =>
  typeof failure === "object" && failure !== null && "_tag" in failure
    ? "reason" in failure && typeof failure.reason === "string"
      ? failure.reason
      : String(failure._tag)
    : "turn failed";

const runProvider = Effect.fn("roleChannel.runProvider")(function* (
  provider: Provider,
  workspace: string,
  roles: ReadonlyMap<string, string | undefined>,
) {
  const opened = yield* openProvider({
    provider,
    binaryPath: values.binary ?? DEFAULT_BINARY[provider],
    cwd: workspace,
  });
  if (opened.kind === "unavailable") {
    yield* Effect.log(`${provider}: unavailable: ${opened.reason}`);
    return { rows: [], unavailable: opened.reason };
  }
  const model = values.model ?? DEFAULT_MODEL[provider];
  const rows: ResultRow[] = [];
  for (const fixture of fixtures) {
    for (let sample = 1; sample <= samples; sample++) {
      const asked = yield* opened
        .ask({
          key: `${fixture.id}:${sample}`,
          model,
          message: fixture.message,
          frameworkInstructions: roles.get(fixture.id),
        })
        .pipe(Effect.result);
      const row: ResultRow = Result.isSuccess(asked)
        ? {
            provider,
            id: fixture.id,
            sample,
            reply: asked.success,
            ...gradeReply(asked.success, fixture.checks),
          }
        : {
            provider,
            id: fixture.id,
            sample,
            error: failureReason(asked.failure),
            passed: false,
            failed: [],
          };
      rows.push(row);
      yield* Effect.log(
        `${provider} ${fixture.id} sample ${sample}: ${row.passed ? "passed" : "failed"}`,
      );
    }
  }
  return { rows, unavailable: undefined };
});

const main = Effect.gen(function* () {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const state = yield* fs.makeTempDirectoryScoped({ prefix: "t3-role-channel-state-" });
  const workspace = yield* fs.makeTempDirectoryScoped({ prefix: "t3-role-channel-" });
  const roles = new Map<string, string | undefined>();
  for (const fixture of fixtures) {
    const role = fixture.role;
    roles.set(
      fixture.id,
      role === undefined
        ? undefined
        : yield* Effect.promise(() =>
            frameworkInstructions(
              decodeSelection({ id: role, revision: FRAMEWORK_REVISION }),
              state,
            ),
          ),
    );
  }
  const baseline = values.baseline
    ? yield* fs.readFileString(values.baseline).pipe(Effect.flatMap(decodeRows))
    : undefined;
  const rows: ResultRow[] = [];
  const summaries: ProviderSummary[] = [];
  for (const provider of providers) {
    const ran = yield* runProvider(provider, workspace, roles);
    rows.push(...ran.rows);
    summaries.push(
      summarizeProvider(provider, ran.rows, {
        ...(ran.unavailable === undefined ? {} : { unavailable: ran.unavailable }),
        ...(baseline === undefined ? {} : { baseline }),
      }),
    );
  }
  yield* fs.makeDirectory(out, { recursive: true });
  yield* fs.writeFileString(path.join(out, "results.json"), yield* encodeJson(rows));
  yield* fs.writeFileString(path.join(out, "summary.json"), yield* encodeJson(summaries));
  for (const summary of summaries) yield* Effect.log(`${summary.provider}: ${summary.status}`);
  return exitCode(summaries);
});

process.exitCode = await Effect.runPromise(
  main.pipe(Effect.scoped, Effect.provide(Layer.mergeAll(NodeServices.layer, NodeCrypto.layer))),
);
