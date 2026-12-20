import * as NodeZlib from "node:zlib";
import * as Option from "effect/Option";
import { readRootElement, SAML_PROTOCOL_NAMESPACE } from "./VpnSamlXml.ts";

/** The sign-in a connection is waiting for: where the browser goes and what answers it. */
export interface PendingSignIn {
  readonly url: string;
  readonly requestId: string;
  readonly relayState: string | null;
}

/** A longer URL is refused, never cut: a cut URL would open a different page. */
export const MAX_IDP_URL_LENGTH = 8192;
const MAX_REQUEST_XML_BYTES = 64 * 1024;
const MAX_REQUEST_ID_LENGTH = 256;
const PRINTABLE_ASCII = /^[\x21-\x7e]+$/;
const BASE64 = /^[A-Za-z0-9+/]+={0,2}$/;
const REQUEST_ID = /^[A-Za-z_][A-Za-z0-9_.-]*$/;

// The query is read by hand: a form parser would turn the plus sign of base64 into a space.
function queryValues(url: URL, name: string): ReadonlyArray<string> | null {
  const values: string[] = [];
  for (const pair of url.search.slice(1).split("&")) {
    const equals = pair.indexOf("=");
    try {
      if (decodeURIComponent(equals < 0 ? pair : pair.slice(0, equals)) !== name) continue;
      values.push(equals < 0 ? "" : decodeURIComponent(pair.slice(equals + 1)));
    } catch {
      return null;
    }
  }
  return values;
}

const single = (values: ReadonlyArray<string> | null): string | null | undefined =>
  values === null || values.length > 1 ? undefined : (values[0] ?? null);

// The id the identity provider must answer: the AuthnRequest's, from the request in the URL.
function requestIdOf(encoded: string): string | null {
  if (!BASE64.test(encoded)) return null;
  try {
    const bytes = NodeZlib.inflateRawSync(Buffer.from(encoded, "base64"), {
      maxOutputLength: MAX_REQUEST_XML_BYTES,
    });
    const root = readRootElement(new TextDecoder("utf-8", { fatal: true }).decode(bytes));
    const id = root?.attributes.get("ID");
    const isRequest =
      root?.localName === "AuthnRequest" && root.namespace === SAML_PROTOCOL_NAMESPACE;
    return isRequest &&
      id !== undefined &&
      id.length <= MAX_REQUEST_ID_LENGTH &&
      REQUEST_ID.test(id)
      ? id
      : null;
  } catch {
    return null;
  }
}

function parseUrl(text: string): URL | null {
  if (text.length > MAX_IDP_URL_LENGTH || !PRINTABLE_ASCII.test(text)) return null;
  try {
    const url = new URL(text);
    const plain = url.protocol === "https:" && url.hostname !== "";
    return plain && url.username === "" && url.password === "" ? url : null;
  } catch {
    return null;
  }
}

/**
 * Reads the sign-in URL the VPN server sent: https, no login, bounded, and holding an AuthnRequest
 * whose id the answer must carry. A URL that fails any of it is refused, so the browser is never
 * opened for it. The signature of the answer is checked by the VPN server, not here.
 */
export function readIdpUrl(text: string): Option.Option<PendingSignIn> {
  const url = parseUrl(text);
  if (url === null) return Option.none();
  const request = single(queryValues(url, "SAMLRequest"));
  const relayState = single(queryValues(url, "RelayState"));
  if (request === undefined || request === null || relayState === undefined) return Option.none();
  const requestId = requestIdOf(request);
  return requestId === null ? Option.none() : Option.some({ url: url.href, requestId, relayState });
}
