import * as NodeZlib from "node:zlib";
import { assert, describe, it } from "@effect/vitest";
import * as Option from "effect/Option";
import { MAX_IDP_URL_LENGTH, readIdpUrl } from "./VpnSamlRequest.ts";
import { SAML_PROTOCOL_NAMESPACE } from "./VpnSamlXml.ts";

const BASE = "https://portal.sso.us-west-2.amazonaws.com/saml/assertion/abc";
const authnRequest = (id: string, namespace = SAML_PROTOCOL_NAMESPACE) =>
  `<samlp:AuthnRequest xmlns:samlp="${namespace}" ID="${id}" Version="2.0"/>`;
const compressed = (xml: string) => NodeZlib.deflateRawSync(xml).toString("base64");
const urlFor = (xml: string, query = "") =>
  `${BASE}?SAMLRequest=${encodeURIComponent(compressed(xml))}${query}`;

const read = (text: string) => Option.getOrNull(readIdpUrl(text));

describe("#447/AC-9 the sign-in URL a connection is waiting for", () => {
  it("takes the request id and the relay state from the URL AWS sends", () => {
    const text = urlFor(authnRequest("_req-1"), "&RelayState=relay%2Fstate");
    assert.deepStrictEqual(read(text), {
      url: text,
      requestId: "_req-1",
      relayState: "relay/state",
    });
  });

  it("has no relay state when the URL has none", () => {
    assert.equal(read(urlFor(authnRequest("_req-1")))?.relayState, null);
  });

  it("reads a plus sign in the request as base64, not as a space", () => {
    const xml = authnRequest("_req-1");
    const text = `${BASE}?SAMLRequest=${compressed(xml)}`;
    assert.equal(compressed(xml).includes("+"), true);
    assert.equal(read(text)?.requestId, "_req-1");
  });

  it("refuses a URL that is not https, or carries a login, or cannot be parsed", () => {
    const good = urlFor(authnRequest("_req-1"));
    for (const text of [
      good.replace("https:", "http:"),
      good.replace("https://", "https://user:pw@"),
      good.replace("https://", "https://user@"),
      good.replace("https://", "javascript://"),
      "not a url",
      "",
      "https://",
    ]) {
      assert.isNull(read(text), text);
    }
  });

  it("refuses a URL with a space or a control character, which a parser would drop", () => {
    const good = urlFor(authnRequest("_req-1"));
    for (const character of [" ", "\t", "\n", "\r", "\u0000", "\u007f", "é"]) {
      assert.isNull(read(good.replace("/saml/", `/sa${character}ml/`)), JSON.stringify(character));
    }
  });

  it("refuses a URL over the bound without cutting it", () => {
    const long = urlFor(authnRequest("_req-1"), `&x=${"a".repeat(MAX_IDP_URL_LENGTH)}`);
    assert.isAbove(long.length, MAX_IDP_URL_LENGTH);
    assert.isNull(read(long));
  });

  it("refuses a URL with no request, two requests, or a relay state twice", () => {
    const good = urlFor(authnRequest("_req-1"));
    assert.isNull(read(`${BASE}?RelayState=a`));
    assert.isNull(
      read(`${good}&SAMLRequest=${encodeURIComponent(compressed(authnRequest("_x")))}`),
    );
    assert.isNull(read(`${good}&RelayState=a&RelayState=b`));
    assert.isNull(read(`${BASE}?SAMLRequest=`));
  });

  it("refuses a request that is not compressed base64 holding an AuthnRequest", () => {
    assert.isNull(read(`${BASE}?SAMLRequest=!!!not-base64!!!`));
    assert.isNull(
      read(`${BASE}?SAMLRequest=${encodeURIComponent(Buffer.from("plain").toString("base64"))}`),
    );
    assert.isNull(read(urlFor(authnRequest("_req-1", "urn:other"))));
    assert.isNull(
      read(urlFor(`<samlp:LogoutRequest xmlns:samlp="${SAML_PROTOCOL_NAMESPACE}" ID="_r"/>`)),
    );
    assert.isNull(read(urlFor(`<samlp:AuthnRequest xmlns:samlp="${SAML_PROTOCOL_NAMESPACE}"/>`)));
    assert.isNull(read(urlFor(authnRequest("has space"))));
    assert.isNull(read(urlFor(authnRequest("_" + "a".repeat(300)))));
  });

  it("refuses a request that carries a document type", () => {
    const xml = `<!DOCTYPE x [<!ENTITY a "b">]>${authnRequest("_req-1")}`;
    assert.isNull(read(urlFor(xml)));
  });

  it("refuses a request that inflates past the bound", () => {
    const bomb = `${authnRequest("_req-1")}<!--${"a".repeat(1024 * 1024)}-->`;
    const text = urlFor(bomb);
    assert.isBelow(text.length, MAX_IDP_URL_LENGTH);
    assert.isNull(read(text));
  });
});
