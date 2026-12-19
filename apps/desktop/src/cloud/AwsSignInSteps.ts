import type { DesktopAwsAccount } from "@t3tools/contracts";
import * as Clock from "effect/Clock";
import * as DateTime from "effect/DateTime";
import * as Duration from "effect/Duration";
import * as Effect from "effect/Effect";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

import {
  AwsSsoApi,
  type AwsClientRegistration,
  type AwsDeviceAuthorization,
  type AwsSsoApiError,
  type AwsSsoToken,
} from "./AwsSsoApi.ts";
import type { AwsSessionRecord } from "./AwsSsoStore.ts";
import type { DesktopAwsCredentials } from "./DesktopAwsCredentials.ts";

/** A failure the person can act on. It carries a problem code and nothing else. */
export class AwsFlowError extends Schema.TaggedError<AwsFlowError>()("AwsFlowError", {
  problem: Schema.Literals(["unknown-selection", "denied", "expired", "failed"]),
}) {
  override get message(): string {
    return `AWS sign-in stopped (${this.problem}).`;
  }
}

/** What the one running sign-in shows. It belongs to one session and carries no secret. */
export interface AwsFlowView {
  readonly sessionId: string;
  readonly status: "signing-in" | "choosing-account" | "choosing-role" | "ready" | "signed-out";
  readonly deviceCode: {
    readonly userCode: string;
    readonly verificationUri: string;
    /** ISO instant AWS stops accepting the code. */
    readonly expiresAt: string;
  } | null;
  readonly accounts: ReadonlyArray<DesktopAwsAccount>;
  readonly selectedAccountId: string | null;
  readonly roles: ReadonlyArray<string>;
  readonly session: {
    readonly accountId: string;
    readonly roleName: string;
    readonly expiresAt: string;
  } | null;
}

/** The collaborators the steps of one session run against; the service owns state and storage. */
export interface AwsStepsContext {
  readonly sessionId: string;
  readonly api: AwsSsoApi["Service"];
  readonly credentials: DesktopAwsCredentials["Service"];
  readonly openBrowser: (url: string) => Effect.Effect<boolean>;
  readonly document: Effect.Effect<AwsSessionRecord>;
  readonly state: Effect.Effect<AwsFlowView>;
  readonly update: (patch: Partial<AwsSessionRecord>) => Effect.Effect<void>;
  readonly publish: (patch: Partial<AwsFlowView>) => Effect.Effect<void>;
}

/** The `com` and `com.cn` partitions: where a verification page for an AWS sign-in may live. */
const TRUSTED_HOST_SUFFIXES = ["com", "com.cn"];
const MAX_PROFILE_NAME = 128;
const MAX_PROFILES = 200;
const MAX_ACCOUNTS = 500;
const MAX_ROLES = 200;
const EXPIRY_SKEW_MS = 60_000;
const SLOW_DOWN_STEP_SECONDS = 5;

const DEAD_TOKEN_REASONS = new Set<AwsSsoApiError["reason"]>([
  "expired",
  "unauthorized",
  "invalid-grant",
]);
const REFUSED_GRANT_REASONS = new Set<AwsSsoApiError["reason"]>([...DEAD_TOKEN_REASONS, "denied"]);

export const isTrustedVerificationUrl = (value: string, region: string): boolean => {
  const url = URL.parse(value);
  if (url === null || url.protocol !== "https:" || url.username !== "" || url.password !== "")
    return false;
  const { hostname } = url;
  return (
    TRUSTED_HOST_SUFFIXES.some((suffix) => hostname.endsWith(`.awsapps.${suffix}`)) ||
    TRUSTED_HOST_SUFFIXES.some((suffix) => hostname === `device.sso.${region}.amazonaws.${suffix}`)
  );
};

export const problemFor = (reason: AwsSsoApiError["reason"]): AwsFlowError["problem"] =>
  reason === "denied" ? "denied" : DEAD_TOKEN_REASONS.has(reason) ? "expired" : "failed";

/** The sign-in operations of one session, which the service dispatches; each fails with an `AwsFlowError`. */
export interface AwsSignInSteps {
  readonly signIn: Effect.Effect<void, AwsFlowError>;
  readonly selectAccount: (accountId: string) => Effect.Effect<void, AwsFlowError>;
  readonly selectRole: (accountId: string, roleName: string) => Effect.Effect<void, AwsFlowError>;
  readonly verify: Effect.Effect<void, AwsFlowError>;
  readonly signOut: Effect.Effect<void>;
  readonly revoke: Effect.Effect<void>;
}

export const makeAwsSignInSteps = (ctx: AwsStepsContext): AwsSignInSteps => {
  const { api } = ctx;
  const failure = (error: AwsSsoApiError) =>
    new AwsFlowError({ problem: problemFor(error.reason) });
  const call = <A>(effect: Effect.Effect<A, AwsSsoApiError>) => Effect.mapError(effect, failure);
  const dropToken = ctx.update({ token: null });
  /** A token AWS no longer accepts is removed, so the next sign-in starts a new authorization. */
  const withToken = <A>(effect: Effect.Effect<A, AwsSsoApiError>) =>
    effect.pipe(
      Effect.tapError((error) => (DEAD_TOKEN_REASONS.has(error.reason) ? dropToken : Effect.void)),
      Effect.mapError(failure),
    );

  const refreshStored = Effect.fn("AwsSignInSteps.refresh")(function* (
    document: AwsSessionRecord,
    token: NonNullable<AwsSessionRecord["token"]>,
  ) {
    if (token.refreshToken === null || document.registration === null)
      return yield* dropToken.pipe(Effect.as(Option.none<AwsSsoToken>()));
    const refreshToken = token.refreshToken;
    const registration = document.registration;
    return yield* api
      .createToken({
        region: document.setup.region,
        registration,
        grant: { _tag: "refresh", refreshToken },
      })
      .pipe(
        Effect.map((next) => ({ ...next, refreshToken: next.refreshToken ?? refreshToken })),
        Effect.tap((next) => ctx.update({ token: next })),
        Effect.asSome,
        Effect.catchTags({
          AwsSsoApiError: (error) =>
            REFUSED_GRANT_REASONS.has(error.reason)
              ? dropToken.pipe(Effect.as(Option.none<AwsSsoToken>()))
              : Effect.fail(failure(error)),
        }),
      );
  });

  /** A stored token that is still valid, or refreshed when AWS allows it; none otherwise. */
  const storedToken = Effect.gen(function* () {
    const document = yield* ctx.document;
    const token = document.token;
    if (token === null) return Option.none<AwsSsoToken>();
    if (token.expiresAtMs - EXPIRY_SKEW_MS > (yield* Clock.currentTimeMillis))
      return Option.some(token);
    return yield* refreshStored(document, token);
  });
  const requireToken = storedToken.pipe(
    Effect.flatMap(
      Option.match({
        onNone: () => Effect.fail(new AwsFlowError({ problem: "expired" })),
        onSome: Effect.succeed,
      }),
    ),
  );

  const registration = Effect.gen(function* () {
    const document = yield* ctx.document;
    const held = document.registration;
    if (held !== null && held.expiresAtMs - EXPIRY_SKEW_MS > (yield* Clock.currentTimeMillis))
      return held;
    const created = yield* call(api.registerClient(document.setup));
    yield* ctx.update({ registration: created });
    return created;
  });

  const pollToken = (
    document: AwsSessionRecord,
    client: AwsClientRegistration,
    authorization: AwsDeviceAuthorization,
  ) => {
    const attempt = (interval: number): Effect.Effect<AwsSsoToken, AwsFlowError> =>
      Effect.sleep(Duration.seconds(interval)).pipe(
        Effect.andThen(
          api.createToken({
            region: document.setup.region,
            registration: client,
            grant: { _tag: "device", deviceCode: authorization.deviceCode },
          }),
        ),
        Effect.catchTags({
          AwsSsoApiError: (error) =>
            error.reason === "authorization-pending"
              ? attempt(interval)
              : error.reason === "slow-down"
                ? attempt(interval + SLOW_DOWN_STEP_SECONDS)
                : Effect.fail(failure(error)),
        }),
      );
    return attempt(authorization.intervalSeconds).pipe(
      Effect.timeoutOrElse({
        duration: Duration.seconds(authorization.expiresInSeconds),
        orElse: () => Effect.fail(new AwsFlowError({ problem: "expired" })),
      }),
    );
  };

  /** Registers, shows the code, opens the browser explicitly, and polls until the person approves. */
  const deviceFlow = Effect.gen(function* () {
    const document = yield* ctx.document;
    const client = yield* registration;
    const authorization = yield* call(
      api.startDeviceAuthorization({ ...document.setup, registration: client }),
    );
    const region = document.setup.region;
    if (
      !isTrustedVerificationUrl(authorization.verificationUri, region) ||
      !isTrustedVerificationUrl(authorization.verificationUriComplete, region)
    )
      return yield* new AwsFlowError({ problem: "failed" });
    const shownAtMs = yield* Clock.currentTimeMillis;
    yield* ctx.publish({
      deviceCode: {
        userCode: authorization.userCode,
        verificationUri: authorization.verificationUri,
        expiresAt: DateTime.formatIso(
          DateTime.makeUnsafe(shownAtMs + authorization.expiresInSeconds * 1000),
        ),
      },
    });
    yield* ctx.openBrowser(authorization.verificationUriComplete);
    const token = yield* pollToken(document, client, authorization);
    yield* ctx.update({ token });
    yield* ctx.publish({ deviceCode: null });
    return token;
  });

  const isKnown = (
    profiles: AwsSessionRecord["profiles"],
    pair: { readonly accountId: string; readonly roleName: string },
  ) =>
    profiles.some(
      (profile) => profile.accountId === pair.accountId && profile.roleName === pair.roleName,
    );

  /** The session's profiles plus the chosen pair, named after its account when that is known. */
  const withProfile = Effect.fn("AwsSignInSteps.withProfile")(function* (pair: {
    readonly accountId: string;
    readonly roleName: string;
  }) {
    const { profiles } = yield* ctx.document;
    if (isKnown(profiles, pair)) return profiles;
    const { accounts } = yield* ctx.state;
    const label = accounts.find((account) => account.accountId === pair.accountId)?.accountName;
    const name = `${label || pair.accountId} / ${pair.roleName}`.slice(0, MAX_PROFILE_NAME);
    return [...profiles, { name, ...pair }].slice(0, MAX_PROFILES);
  });

  /** The name AWS listed for the account, when this sign-in listed it and it is not empty. */
  const accountNameOf = Effect.fn("AwsSignInSteps.accountNameOf")(function* (accountId: string) {
    const { accounts } = yield* ctx.state;
    const name = accounts.find((account) => account.accountId === accountId)?.accountName;
    return name ? { accountName: name } : {};
  });

  const activate = Effect.fn("AwsSignInSteps.activate")(function* (
    token: AwsSsoToken,
    chosen: {
      readonly accountId: string;
      readonly roleName: string;
      readonly accountName?: string;
    },
  ) {
    const { setup } = yield* ctx.document;
    const selection = {
      accountId: chosen.accountId,
      roleName: chosen.roleName,
      ...(chosen.accountName === undefined
        ? yield* accountNameOf(chosen.accountId)
        : { accountName: chosen.accountName }),
    };
    const credentials = yield* withToken(
      api.getRoleCredentials({
        region: setup.region,
        accessToken: token.accessToken,
        accountId: selection.accountId,
        roleName: selection.roleName,
      }),
    );
    const identity = yield* call(api.getCallerIdentity({ region: setup.region, credentials }));
    if (identity.accountId !== selection.accountId)
      return yield* new AwsFlowError({ problem: "failed" });
    yield* ctx.credentials.set({
      sessionId: ctx.sessionId,
      accountId: selection.accountId,
      roleName: selection.roleName,
      region: setup.region,
      credentials,
    });
    yield* ctx.update({
      selection,
      profiles: yield* withProfile({
        accountId: selection.accountId,
        roleName: selection.roleName,
      }),
    });
    yield* ctx.publish({
      status: "ready",
      selectedAccountId: selection.accountId,
      roles: [],
      deviceCode: null,
      session: {
        accountId: selection.accountId,
        roleName: selection.roleName,
        expiresAt: DateTime.formatIso(DateTime.makeUnsafe(credentials.expiresAtMs)),
      },
    });
  });

  const afterToken = Effect.fn("AwsSignInSteps.afterToken")(function* (token: AwsSsoToken) {
    const document = yield* ctx.document;
    const accounts: readonly DesktopAwsAccount[] = yield* withToken(
      api.listAccounts({ region: document.setup.region, accessToken: token.accessToken }),
    );
    const remembered = document.selection;
    if (remembered && accounts.some((account) => account.accountId === remembered.accountId)) {
      yield* ctx.publish({ accounts: accounts.slice(0, MAX_ACCOUNTS) });
      return yield* activate(token, remembered);
    }
    yield* ctx.publish({
      status: "choosing-account",
      accounts: accounts.slice(0, MAX_ACCOUNTS),
      roles: [],
      selectedAccountId: null,
      session: null,
      deviceCode: null,
    });
  });

  const signIn = Effect.gen(function* () {
    const known = yield* storedToken;
    const token = Option.isSome(known) ? known.value : yield* deviceFlow;
    yield* afterToken(token);
  });

  const selectAccount = Effect.fn("AwsSignInSteps.selectAccount")(function* (accountId: string) {
    const { accounts } = yield* ctx.state;
    if (!accounts.some((account) => account.accountId === accountId))
      return yield* new AwsFlowError({ problem: "unknown-selection" });
    const token = yield* requireToken;
    const { setup } = yield* ctx.document;
    const roles = yield* withToken(
      api.listAccountRoles({ region: setup.region, accessToken: token.accessToken, accountId }),
    );
    yield* ctx.credentials.clear(ctx.sessionId);
    yield* ctx.publish({
      status: "choosing-role",
      selectedAccountId: accountId,
      roles: roles.slice(0, MAX_ROLES),
      session: null,
    });
  });

  const selectRole = Effect.fn("AwsSignInSteps.selectRole")(function* (
    accountId: string,
    roleName: string,
  ) {
    const state = yield* ctx.state;
    const offered = state.selectedAccountId === accountId && state.roles.includes(roleName);
    if (!offered && !isKnown((yield* ctx.document).profiles, { accountId, roleName }))
      return yield* new AwsFlowError({ problem: "unknown-selection" });
    return yield* activate(yield* requireToken, { accountId, roleName });
  });

  const verify = Effect.gen(function* () {
    const { selection } = yield* ctx.document;
    if (selection === null) return yield* new AwsFlowError({ problem: "unknown-selection" });
    return yield* activate(yield* requireToken, selection);
  });

  /** Calls the SSO Logout API when a token is held. A failure there never keeps the token. */
  const revoke = Effect.gen(function* () {
    const { setup, token } = yield* ctx.document;
    if (token === null) return;
    yield* api.logout({ region: setup.region, accessToken: token.accessToken }).pipe(
      Effect.catchTags({
        AwsSsoApiError: (error) =>
          Effect.logWarning("AWS sign-out request failed.", {
            sessionId: ctx.sessionId,
            operation: error.operation,
            reason: error.reason,
          }),
      }),
    );
  });

  const signOut = Effect.gen(function* () {
    yield* revoke;
    yield* ctx.credentials.clear(ctx.sessionId);
    yield* ctx.update({ token: null, registration: null });
    yield* ctx.publish({
      status: "signed-out",
      accounts: [],
      roles: [],
      selectedAccountId: null,
      session: null,
      deviceCode: null,
    });
  });

  return { signIn, selectAccount, selectRole, verify, signOut, revoke };
};
