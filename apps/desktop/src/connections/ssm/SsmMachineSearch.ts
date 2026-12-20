import { DescribeInstanceInformationCommand, SSMClient } from "@aws-sdk/client-ssm";
import {
  DesktopSsmMachineSearchFailure,
  DesktopSsmTargetId,
  type DesktopSsmMachine,
  type DesktopSsmMachineSearch,
  type DesktopSsmMachineSearchRequest,
} from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import { DesktopAwsCloud } from "../../cloud/DesktopAwsCloud.ts";
import {
  DesktopAwsCredentials,
  type AwsChildEnvironment,
} from "../../cloud/DesktopAwsCredentials.ts";
import { credentialsLive } from "./SsmCloudLink.ts";
import {
  credentialsOfEnvironment,
  namedFieldsOf,
  reasonOfException,
  type SsmSdkCredentials,
} from "./SsmSdk.ts";

export class SsmMachineListError extends Schema.TaggedError<SsmMachineListError>()(
  "SsmMachineListError",
  {
    reason: DesktopSsmMachineSearchFailure,
    /** Named fields of the SDK exception. Its message and the exception itself are never kept. */
    exceptionName: Schema.optionalKey(Schema.String),
    requestId: Schema.optionalKey(Schema.String),
    httpStatusCode: Schema.optionalKey(Schema.Number),
  },
) {}

export interface SsmMachineListResult {
  readonly machines: ReadonlyArray<DesktopSsmMachine>;
  readonly truncated: boolean;
}

export class SsmMachineLister extends Context.Service<
  SsmMachineLister,
  {
    readonly list: (input: {
      readonly region: string;
      readonly environment: AwsChildEnvironment;
    }) => Effect.Effect<SsmMachineListResult, SsmMachineListError>;
  }
>()("@t3tools/desktop/connections/ssm/SsmMachineSearch/SsmMachineLister") {}

export interface SsmSdkDescribeInput {
  readonly region: string;
  readonly credentials: SsmSdkCredentials;
  readonly nextToken: string | undefined;
  readonly maxResults: number;
  readonly abortSignal: AbortSignal;
}
export interface SsmSdkDescribeOutput {
  readonly InstanceInformationList?: ReadonlyArray<{
    readonly InstanceId?: string | undefined;
    readonly PingStatus?: string | undefined;
    readonly Name?: string | undefined;
    readonly ComputerName?: string | undefined;
    readonly PlatformType?: string | undefined;
  }>;
  readonly NextToken?: string | undefined;
}
export type SsmSdkDescribe = (input: SsmSdkDescribeInput) => Promise<SsmSdkDescribeOutput>;

export interface SsmMachineListLimits {
  readonly pages: number;
  readonly pageSize: number;
  readonly requestTimeout: `${number} seconds`;
  readonly totalTimeout: `${number} seconds`;
}

/**
 * Four pages of fifty is the most the contract carries. A page that is slow gets 15 s, and the
 * whole listing 30 s, so a person never waits on a region that does not answer.
 */
const DEFAULT_LIMITS: SsmMachineListLimits = {
  pages: 4,
  pageSize: 50,
  requestTimeout: "15 seconds",
  totalTimeout: "30 seconds",
};

const MAX_NAME = 64;
const MAX_PLATFORM = 32;

/** What a person can read: no control or format characters, one line, bounded in length. */
const cleaned = (value: string | undefined, max: number): string | null => {
  if (value === undefined) return null;
  const text = value
    .replace(/[\p{Cc}\p{Cf}\p{Zl}\p{Zp}]/gu, " ")
    .replace(/\s+/g, " ")
    .trim();
  let kept = "";
  for (const character of text) {
    if (kept.length + character.length > max) break;
    kept += character;
  }
  return kept === "" ? null : kept.trim();
};

const isTargetId = Schema.is(DesktopSsmTargetId);

type SsmSdkInstance = NonNullable<SsmSdkDescribeOutput["InstanceInformationList"]>[number];

/** One entry as the contract carries it, or null for one that is not an online managed machine. */
const machineOf = (entry: SsmSdkInstance): DesktopSsmMachine | null => {
  const id = entry.InstanceId;
  if (entry.PingStatus !== "Online" || id === undefined || !isTargetId(id)) return null;
  return {
    id,
    name: cleaned(entry.Name, MAX_NAME) ?? cleaned(entry.ComputerName, MAX_NAME),
    platform: cleaned(entry.PlatformType, MAX_PLATFORM),
  };
};

const byNameThenId = (a: DesktopSsmMachine, b: DesktopSsmMachine): number => {
  if ((a.name === null) !== (b.name === null)) return a.name === null ? 1 : -1;
  const names = (a.name ?? "").toLowerCase().localeCompare((b.name ?? "").toLowerCase());
  return names !== 0 ? names : a.id.localeCompare(b.id);
};

export const makeSsmMachineLister = (
  send: SsmSdkDescribe,
  overrides: Partial<SsmMachineListLimits> = {},
): SsmMachineLister["Service"] => {
  const limits = { ...DEFAULT_LIMITS, ...overrides };
  return {
    list: Effect.fn("SsmMachineLister.list")(function* ({ region, environment }) {
      const credentials = credentialsOfEnvironment(environment);
      if (credentials === undefined) return yield* new SsmMachineListError({ reason: "denied" });
      const found = new Map<string, DesktopSsmMachine>();
      const followed = new Set<string>();
      let truncated = false;
      const page = (nextToken: string | undefined) =>
        Effect.tryPromise({
          try: (abortSignal) =>
            send({ region, credentials, nextToken, maxResults: limits.pageSize, abortSignal }),
          catch: (thrown) => {
            const reason = reasonOfException(thrown);
            return new SsmMachineListError({
              reason: reason === "target-offline" ? "failed" : reason,
              ...namedFieldsOf(thrown),
            });
          },
        }).pipe(
          Effect.timeoutOrElse({
            duration: limits.requestTimeout,
            orElse: () => Effect.fail(new SsmMachineListError({ reason: "timed-out" })),
          }),
        );
      const listing = Effect.gen(function* () {
        let nextToken: string | undefined;
        for (let pages = 1; ; pages += 1) {
          const out = yield* page(nextToken);
          for (const entry of out.InstanceInformationList ?? []) {
            const machine = machineOf(entry);
            if (machine !== null && !found.has(machine.id)) found.set(machine.id, machine);
          }
          const following = out.NextToken;
          if (following === undefined || following === "") return;
          if (followed.has(following) || pages >= limits.pages) {
            truncated = true;
            return;
          }
          followed.add(following);
          nextToken = following;
        }
      });
      const finished = yield* listing.pipe(Effect.timeoutOption(limits.totalTimeout));
      if (Option.isNone(finished)) {
        if (found.size === 0) return yield* new SsmMachineListError({ reason: "timed-out" });
        truncated = true;
      }
      return { machines: [...found.values()].sort(byNameThenId), truncated };
    }),
  };
};

const sdkDescribe: SsmSdkDescribe = async (input) => {
  const client = new SSMClient({
    region: input.region,
    credentials: input.credentials,
    ignoreConfiguredEndpointUrls: true,
  });
  try {
    const out = await client.send(
      new DescribeInstanceInformationCommand({
        Filters: [{ Key: "PingStatus", Values: ["Online"] }],
        MaxResults: input.maxResults,
        ...(input.nextToken === undefined ? {} : { NextToken: input.nextToken }),
      }),
      { abortSignal: input.abortSignal },
    );
    return {
      InstanceInformationList: (out.InstanceInformationList ?? []).map((entry) => ({
        ...(entry.InstanceId === undefined ? {} : { InstanceId: entry.InstanceId }),
        ...(entry.PingStatus === undefined ? {} : { PingStatus: entry.PingStatus }),
        ...(entry.Name === undefined ? {} : { Name: entry.Name }),
        ...(entry.ComputerName === undefined ? {} : { ComputerName: entry.ComputerName }),
        ...(entry.PlatformType === undefined ? {} : { PlatformType: entry.PlatformType }),
      })),
      ...(out.NextToken === undefined ? {} : { NextToken: out.NextToken }),
    };
  } finally {
    client.destroy();
  }
};

export const layer = Layer.succeed(SsmMachineLister, makeSsmMachineLister(sdkDescribe));

const failure = (reason: DesktopSsmMachineSearchFailure): DesktopSsmMachineSearch => ({
  status: "error",
  reason,
});

/**
 * The machines the person can pick for a session and region: the online managed nodes SSM lists
 * with that session's credentials. It never opens a sign-in; a session that is not signed in, or
 * whose expiry has passed by the clock, is `expired`. The answer holds named fields only: what
 * AWS said never leaves, and a failure is logged by the exception's name, status and request id.
 */
export const searchMachines = Effect.fn("searchMachines")(function* (
  enabled: boolean,
  request: DesktopSsmMachineSearchRequest,
) {
  if (!enabled) return { status: "disabled" } satisfies DesktopSsmMachineSearch;
  const cloud = yield* DesktopAwsCloud;
  const credentials = yield* DesktopAwsCredentials;
  const lister = yield* SsmMachineLister;
  const aws = yield* cloud.getState;
  const entry = aws.sessions.find((candidate) => candidate.id === request.sessionId);
  if (entry === undefined) return failure("failed");
  const now = yield* Clock.currentTimeMillis;
  const profile = entry.activeProfile;
  if (profile === null || !credentialsLive(aws, request.sessionId, now)) return failure("expired");
  const environment = yield* credentials
    .environment({ sessionId: request.sessionId, ...profile })
    .pipe(Effect.option);
  if (Option.isNone(environment)) return failure("expired");
  const outcome = yield* lister
    .list({ region: request.region, environment: environment.value })
    .pipe(
      Effect.map(
        ({ machines, truncated }) =>
          ({ status: "ok", machines, truncated }) as DesktopSsmMachineSearch,
      ),
      Effect.catch((error) =>
        Effect.logWarning("Could not list the SSM machines.", {
          operation: "DescribeInstanceInformation",
          reason: error.reason,
          exceptionName: error.exceptionName,
          requestId: error.requestId,
          httpStatusCode: error.httpStatusCode,
        }).pipe(Effect.as(failure(error.reason))),
      ),
    );
  return outcome;
});
