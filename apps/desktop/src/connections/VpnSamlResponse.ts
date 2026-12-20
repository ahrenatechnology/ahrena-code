import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import { readRootElement, SAML_PROTOCOL_NAMESPACE } from "./VpnSamlXml.ts";

/** The largest form body the listener reads. */
export const MAX_FORM_BYTES = 160 * 1024;
const MAX_SAML_RESPONSE_CHARS = 140_000;
const STRICT_BASE64 = /^(?:[A-Za-z0-9+/]{4})*(?:[A-Za-z0-9+/]{2}==|[A-Za-z0-9+/]{3}=)?$/;

const only = (values: ReadonlyArray<string>): string | null | undefined =>
  values.length > 1 ? undefined : (values[0] ?? null);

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
 * when the post answers this request and its relay state is the URL's. The VPN server checks the signature.
 */
export function readSignInAnswer(
  form: string,
  expected: { readonly requestId: string; readonly relayState: string | null },
): Option.Option<Redacted.Redacted<string>> {
  const fields = new URLSearchParams(form);
  if ([...fields.keys()].some((name) => name !== "SAMLResponse" && name !== "RelayState")) {
    return Option.none();
  }
  const response = only(fields.getAll("SAMLResponse"));
  const relayState = only(fields.getAll("RelayState"));
  if (response === undefined || response === null || relayState === undefined) return Option.none();
  if (expected.relayState !== null && relayState !== expected.relayState) return Option.none();
  const xml = decodedXml(response);
  if (xml === null || !answers(xml, expected.requestId)) return Option.none();
  return Option.some(Redacted.make(encodeURIComponent(response)));
}
