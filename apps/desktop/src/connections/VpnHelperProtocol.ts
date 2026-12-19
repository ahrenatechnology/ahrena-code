import * as Redacted from "effect/Redacted";
import * as Schema from "effect/Schema";
import * as SchemaTransformation from "effect/SchemaTransformation";

// The helper's NDJSON protocol (native/vpn-helper/src/protocol.rs). Codes stay strings here:
// the state mapping turns a code it does not know into "unknown" instead of failing the decode.

export type HelperPromptKind = "auth" | "private_key" | "dynamic_challenge";

export type HelperRequest =
  | { readonly type: "start"; readonly profile: Redacted.Redacted<string> }
  | { readonly type: "stop" }
  | { readonly type: "status" }
  | {
      readonly type: "answer";
      readonly prompt: HelperPromptKind;
      readonly username: Redacted.Redacted<string> | null;
      readonly password: Redacted.Redacted<string> | null;
      readonly challengeResponse: Redacted.Redacted<string> | null;
    };

// The challenge is text the helper got from the server, and it reaches the screen. Past this
// length it is cut, so no response can grow the state that crosses to the renderer.
const MAX_CHALLENGE_LENGTH = 512;
const BoundedChallenge = Schema.String.pipe(
  Schema.decodeTo(
    Schema.String,
    SchemaTransformation.transform<string, string>({
      decode: (text) => text.slice(0, MAX_CHALLENGE_LENGTH),
      encode: (text) => text,
    }),
  ),
);

const HelperPrompt = Schema.Struct({
  kind: Schema.Literals(["auth", "private_key", "dynamic_challenge"]),
  challenge: Schema.NullOr(BoundedChallenge),
  echo: Schema.Boolean,
});

export const HelperStatusReport = Schema.Struct({
  type: Schema.Literal("status"),
  state: Schema.Literals([
    "idle",
    "starting",
    "connecting",
    "awaiting_input",
    "connected",
    "stopping",
    "failed",
  ]),
  prompt: Schema.NullOr(HelperPrompt),
  failure: Schema.NullOr(Schema.String),
  failure_detail: Schema.NullOr(Schema.String),
  federated: Schema.Boolean,
});
export type HelperStatusReport = typeof HelperStatusReport.Type;

export const HelperResponse = Schema.Union([
  Schema.Struct({ type: Schema.Literal("ok") }),
  HelperStatusReport,
  Schema.Struct({
    type: Schema.Literal("error"),
    code: Schema.String,
    message: Schema.String,
  }),
]);
export type HelperResponse = typeof HelperResponse.Type;

export const decodeHelperResponse = Schema.decodeUnknownEffect(
  Schema.fromJsonString(HelperResponse),
);

// The only place a secret is read out of its Redacted wrapper: the line written to the
// client's stdin. It is never logged and never put on a command line.
export function encodeHelperRequest(request: HelperRequest): string {
  switch (request.type) {
    case "start":
      return JSON.stringify({ type: "start", profile: Redacted.value(request.profile) });
    case "stop":
    case "status":
      return JSON.stringify({ type: request.type });
    case "answer":
      return JSON.stringify({
        type: "answer",
        prompt: request.prompt,
        ...(request.username ? { username: Redacted.value(request.username) } : {}),
        ...(request.password ? { password: Redacted.value(request.password) } : {}),
        ...(request.challengeResponse
          ? { challenge_response: Redacted.value(request.challengeResponse) }
          : {}),
      });
  }
}
