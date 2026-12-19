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

/**
 * The only place temporary AWS role credentials live: in memory. Other modules (SSM) ask it
 * for a child-process command or environment; the credentials never reach argv or disk.
 */
export class DesktopAwsCredentials extends Context.Service<
  DesktopAwsCredentials,
  {
    readonly set: (input: {
      readonly region: string;
      readonly credentials: AwsRoleCredentials;
    }) => Effect.Effect<void>;
    readonly clear: Effect.Effect<void>;
    readonly environment: Effect.Effect<AwsChildEnvironment, AwsCredentialsUnavailableError>;
    readonly command: (
      command: string,
      args: readonly string[],
      options?: Omit<ChildProcess.CommandOptions, "env" | "extendEnv">,
    ) => Effect.Effect<ChildProcess.Command, AwsCredentialsUnavailableError>;
  }
>()("@t3tools/desktop/cloud/DesktopAwsCredentials") {}

interface Held {
  readonly region: string;
  readonly credentials: AwsRoleCredentials;
}

const make = Effect.gen(function* () {
  const held = yield* Ref.make<Held | null>(null);
  const environment = Effect.gen(function* () {
    const current = yield* Ref.get(held);
    if (current === null)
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
    set: Effect.fn("DesktopAwsCredentials.set")(function* (input) {
      yield* Ref.set(held, input);
    }),
    clear: Ref.set(held, null),
    environment,
    command: Effect.fn("DesktopAwsCredentials.command")(function* (command, args, options) {
      const env = yield* environment;
      return ChildProcess.make(command, args, { ...options, env, extendEnv: true });
    }),
  });
});

export const layer = Layer.effect(DesktopAwsCredentials, make);
