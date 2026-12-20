import * as Redacted from "effect/Redacted";
import * as Result from "effect/Result";
import { readRootElement, SAML_PROTOCOL_NAMESPACE } from "./VpnSamlXml.ts";

/** The largest form body the listener reads. */
export const MAX_FORM_BYTES = 160 * 1024;
const MAX_SAML_RESPONSE_CHARS = 140_000;
const STRICT_BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

const only = (values: ReadonlyArray<string>): string | null | undefined =>
  values.length > 1 ? undefined : (values[0] ?? null);

/** Why a post was not the answer: a closed set, so a refusal can be logged without the request. */
export type SignInRefusal =
  | "malformed_form"
  | "relay_state_mismatch"
  | "malformed_response"
  | "not_the_pending_request";

// Some identity providers wrap base64 in lines. Only line breaks go: in a form body a space is a
// mis-encoded plus, and stays a refusal.
const unwrapped = (value: string) => value.replace(/[\r\n]/g, "");

function decodedXml(base64: string): string | null {
  if (base64 === "" || base64.length > MAX_SAML_RESPONSE_CHARS || !STRICT_BASE64.test(base64)) {
    return null;
  }
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(Buffer.from(base64, "base64"));
  } catch {
    return null;
  }
}

// The Response element itself, not an assertion inside it, says which request it answers.
const answers = (xml: string, requestId: string): boolean => {
  const root = readRootElement(xml);
  return (
    root?.localName === "Response" &&
    root.namespace === SAML_PROTOCOL_NAMESPACE &&
    root.attributes.get("InResponseTo") === requestId
  );
};

/**
 * The SAMLResponse of a form post, URL-encoded as the helper's challenge takes it and held redacted,
 * when the post answers this request and its relay state is the URL's, or the closed reason it does
 * not. The VPN server checks the signature.
 */
export function readSignInAnswer(
  form: string,
  expected: { readonly requestId: string; readonly relayState: string | null },
): Result.Result<Redacted.Redacted<string>, SignInRefusal> {
  const fields = new URLSearchParams(form);
  if ([...fields.keys()].some((name) => name !== "SAMLResponse" && name !== "RelayState")) {
    return Result.fail("malformed_form");
  }
  const posted = only(fields.getAll("SAMLResponse"));
  const relayState = only(fields.getAll("RelayState"));
  if (posted === undefined || posted === null || relayState === undefined) {
    return Result.fail("malformed_form");
  }
  if (expected.relayState !== null && relayState !== expected.relayState) {
    return Result.fail("relay_state_mismatch");
  }
  const response = unwrapped(posted);
  const xml = decodedXml(response);
  if (xml === null) return Result.fail("malformed_response");
  if (!answers(xml, expected.requestId)) return Result.fail("not_the_pending_request");
  return Result.succeed(Redacted.make(encodeURIComponent(response)));
}
