import * as Clock from "effect/Clock";
import * as Context from "effect/Context";
import * as Effect from "effect/Effect";
import * as Layer from "effect/Layer";
import * as Ref from "effect/Ref";
import type * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import { ChildProcess } from "effect/process";
import type { AwsRoleCredentials } from "./AwsSsoApi.ts";

export class AwsCredentialsUnavailableError extends Schema.TaggedError<AwsCredentialsUnavailableError>()(
  "AwsCredentialsUnavailableError",
  { reason: Schema.Literals(["signed-out", "expired"]) },
) {
  override get message(): string {
    return `AWS role credentials are not available (${this.reason}).`;
  }
}

export type AwsChildEnvironment = Record<string, Redacted.Redacted<string> | string>;

/** One role of one IAM Identity Center session: what a child process asks credentials for. */
export interface AwsProfileKey {
  readonly sessionId: string;
  readonly accountId: string;
  readonly roleName: string;
}

const keyOf = (profile: AwsProfileKey) =>
  JSON.stringify([profile.sessionId, profile.accountId, profile.roleName]);

/**
 * The only place temporary AWS role credentials live: in memory, per session and profile. Other
 * modules (SSM) ask it for a child-process command or environment; the credentials never reach
 * argv or disk.
 */
export class DesktopAwsCredentials extends Context.Service<
  DesktopAwsCredentials,
  {
    readonly set: (
      input: AwsProfileKey & {
        readonly region: string;
        readonly credentials: AwsRoleCredentials;
      },
    ) => Effect.Effect<void>;
    /** Forgets every profile of one session; other sessions are untouched. */
    readonly clear: (sessionId: string) => Effect.Effect<void>;
    readonly environment: (
      profile: AwsProfileKey,
    ) => Effect.Effect<AwsChildEnvironment, AwsCredentialsUnavailableError>;
    readonly command: (
      profile: AwsProfileKey,
      command: string,
      args: readonly string[],
      options?: Omit<ChildProcess.CommandOptions, "env" | "extendEnv">,
    ) => Effect.Effect<ChildProcess.Command, AwsCredentialsUnavailableError>;
  }
>()("@t3tools/desktop/cloud/DesktopAwsCredentials") {}

interface Held {
  readonly sessionId: string;
  readonly region: string;
  readonly credentials: AwsRoleCredentials;
}

const make = Effect.gen(function* () {
  const held = yield* Ref.make<ReadonlyMap<string, Held>>(new Map());
  const environment = Effect.fn("DesktopAwsCredentials.environment")(function* (
    profile: AwsProfileKey,
  ) {
    const current = (yield* Ref.get(held)).get(keyOf(profile));
    if (current === undefined)
      return yield* new AwsCredentialsUnavailableError({ reason: "signed-out" });
    if ((yield* Clock.currentTimeMillis) >= current.credentials.expiresAtMs)
      return yield* new AwsCredentialsUnavailableError({ reason: "expired" });
    return {
      AWS_ACCESS_KEY_ID: current.credentials.accessKeyId,
      AWS_SECRET_ACCESS_KEY: current.credentials.secretAccessKey,
      AWS_SESSION_TOKEN: current.credentials.sessionToken,
      AWS_REGION: current.region,
      AWS_DEFAULT_REGION: current.region,
    } satisfies AwsChildEnvironment;
  });
  return DesktopAwsCredentials.of({
    set: Effect.fn("DesktopAwsCredentials.set")(function* ({ region, credentials, ...profile }) {
      yield* Ref.update(held, (all) =>
        new Map(all).set(keyOf(profile), { sessionId: profile.sessionId, region, credentials }),
      );
    }),
    clear: Effect.fn("DesktopAwsCredentials.clear")(function* (sessionId: string) {
      yield* Ref.update(
        held,
        (all) => new Map([...all].filter(([, entry]) => entry.sessionId !== sessionId)),
      );
    }),
    environment,
    command: Effect.fn("DesktopAwsCredentials.command")(
      function* (profile, command, args, options) {
        const env = yield* environment(profile);
        return ChildProcess.make(command, args, { ...options, env, extendEnv: true });
      },
    ),
  });
});

export const layer = Layer.effect(DesktopAwsCredentials, make);
