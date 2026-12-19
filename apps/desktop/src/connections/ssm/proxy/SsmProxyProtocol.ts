import {
  DesktopAwsRegion,
  DesktopAwsSessionId,
  DesktopSsmTargetId,
  PortSchema,
} from "@t3tools/contracts";
import * as Option from "effect/Option";
import * as Schema from "effect/Schema";

/** One request and one reply, each a single JSON line no longer than this. */
export const MAX_LINE_BYTES = 16 * 1024;

export const SsmProxyRequest = Schema.Struct({
  v: Schema.Literal(1),
  sessionId: DesktopAwsSessionId,
  region: DesktopAwsRegion,
  targetId: DesktopSsmTargetId,
  port: PortSchema,
});
export type SsmProxyRequest = typeof SsmProxyRequest.Type;

export const SsmProxyRefusal = Schema.Literals([
  "bad-request",
  "disabled",
  "unknown-session",
  "sign-in-failed",
  "sign-in-timed-out",
  "denied",
  "target-offline",
  "failed",
]);
export type SsmProxyRefusal = typeof SsmProxyRefusal.Type;

export const SsmProxyResponse = Schema.Union([
  Schema.Struct({
    ok: Schema.Literal(true),
    session: Schema.Struct({
      SessionId: Schema.String.check(Schema.isMaxLength(256)),
      TokenValue: Schema.String.check(Schema.isMaxLength(8192)),
      StreamUrl: Schema.String.check(Schema.isMaxLength(2048)),
    }),
  }),
  Schema.Struct({ ok: Schema.Literal(false), reason: SsmProxyRefusal }),
]);
export type SsmProxyResponse = typeof SsmProxyResponse.Type;

const decodeRequest = Schema.decodeUnknownOption(SsmProxyRequest);
const decodeResponse = Schema.decodeUnknownOption(SsmProxyResponse);
const STRICT = { onExcessProperty: "error" } as const;

const parseLine = (line: string): unknown => {
  if (line.length > MAX_LINE_BYTES) return undefined;
  try {
    const parsed: unknown = JSON.parse(line);
    return parsed;
  } catch {
    // Not JSON: the caller treats it as a line that is not the schema.
    return undefined;
  }
};

export const encodeRequestLine = (request: SsmProxyRequest): string =>
  `${JSON.stringify(request)}\n`;
export const encodeResponseLine = (response: SsmProxyResponse): string =>
  `${JSON.stringify(response)}\n`;

export const decodeRequestLine = (line: string): SsmProxyRequest | null =>
  Option.getOrNull(decodeRequest(parseLine(line), STRICT));
export const decodeResponseLine = (line: string): SsmProxyResponse | null =>
  Option.getOrNull(decodeResponse(parseLine(line), STRICT));
