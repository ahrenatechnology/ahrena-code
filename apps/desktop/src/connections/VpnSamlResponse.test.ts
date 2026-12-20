import { assert, describe, it } from "@effect/vitest";
import * as Option from "effect/Option";
import * as Redacted from "effect/Redacted";
import * as Result from "effect/Result";
import { readSignInAnswer } from "./VpnSamlResponse.ts";
import { SAML_PROTOCOL_NAMESPACE } from "./VpnSamlXml.ts";

const NS = SAML_PROTOCOL_NAMESPACE;
const expected = { requestId: "_req-1", relayState: null };
const response = (inResponseTo: string | null, extra = "") =>
  `<samlp:Response xmlns:samlp="${NS}" ID="_r"${inResponseTo === null ? "" : ` InResponseTo="${inResponseTo}"`}>${extra}</samlp:Response>`;
const base64 = (xml: string) => Buffer.from(xml).toString("base64");
const form = (xml: string, more = "") => `SAMLResponse=${encodeURIComponent(base64(xml))}${more}`;
const answerFor = (
  body: string,
  wanted: { requestId: string; relayState: string | null } = expected,
) => Option.map(Result.getSuccess(readSignInAnswer(body, wanted)), Redacted.value);

describe("#447/AC-9 the answer a sign-in is waiting for", () => {
  it("is the URL-encoded SAMLResponse, held redacted, when it answers this request", () => {
    const xml = response("_req-1", "<a>+/?</a>");
    const answer = Result.getSuccess(readSignInAnswer(form(xml), expected));
    assert.isTrue(Option.isSome(answer));
    assert.equal(Redacted.value(Option.getOrThrow(answer)), encodeURIComponent(base64(xml)));
    assert.notInclude(String(answer), base64(xml));
  });

  it("checks the relay state when the URL had one, and ignores it when the URL had none", () => {
    const wanted = { requestId: "_req-1", relayState: "relay-1" };
    const xml = response("_req-1");
    assert.isTrue(Option.isSome(answerFor(form(xml, "&RelayState=relay-1"), wanted)));
    assert.isTrue(Option.isNone(answerFor(form(xml, "&RelayState=other"), wanted)));
    assert.isTrue(Option.isNone(answerFor(form(xml), wanted)));
    assert.isTrue(Option.isSome(answerFor(form(xml, "&RelayState=anything"))));
  });

  it("refuses an answer to another request, or to none", () => {
    assert.isTrue(Option.isNone(answerFor(form(response("_other")))));
    assert.isTrue(Option.isNone(answerFor(form(response(null)))));
    assert.isTrue(Option.isNone(answerFor(form(response(null, `<Data InResponseTo="_req-1"/>`)))));
    assert.isTrue(Option.isNone(answerFor(form(response("_req-1x")))));
  });

  it("refuses a document that is not a SAML protocol Response", () => {
    const other = `<samlp:Response xmlns:samlp="urn:other" InResponseTo="_req-1"/>`;
    const assertion = `<samlp:Assertion xmlns:samlp="${NS}" InResponseTo="_req-1"/>`;
    const entity = `<!DOCTYPE r [<!ENTITY a "b">]>${response("_req-1")}`;
    for (const xml of [other, assertion, entity, "not xml"]) {
      assert.isTrue(Option.isNone(answerFor(form(xml))), xml);
    }
  });

  it("refuses a body that is not exactly one SAMLResponse, with at most a relay state", () => {
    const xml = response("_req-1");
    assert.isTrue(Option.isNone(answerFor("")));
    assert.isTrue(Option.isNone(answerFor("RelayState=a")));
    assert.isTrue(Option.isNone(answerFor(`${form(xml)}&${form(xml)}`)));
    assert.isTrue(Option.isNone(answerFor(form(xml, "&Extra=1"))));
    assert.isTrue(Option.isNone(answerFor(form(xml, "&RelayState=a&RelayState=b"))));
  });

  it("refuses a SAMLResponse that is not strict base64", () => {
    const good = base64(response("_req-1"));
    for (const value of [
      "",
      "***",
      `${good}\t`,
      `${good.slice(0, 8)} ${good.slice(8)}`,
      good.slice(1),
      `${good}=`,
    ]) {
      assert.isTrue(Option.isNone(answerFor(`SAMLResponse=${encodeURIComponent(value)}`)), value);
    }
  });

  it("refuses bytes that are not UTF-8", () => {
    const bytes = Buffer.concat([Buffer.from("<a/>"), Buffer.from([0xff, 0xfe])]);
    assert.isTrue(
      Option.isNone(answerFor(`SAMLResponse=${encodeURIComponent(bytes.toString("base64"))}`)),
    );
  });
});

describe("#447/AC-9 an answer an identity provider wraps in lines", () => {
  const xml = response("_req-1", `<a>${"x".repeat(400)}</a>`);
  const wrapped = (eol: string) => base64(xml).replace(/.{76}/g, (line) => `${line}${eol}`);

  it("is taken with CRLF or LF every 76 characters, and forwarded unwrapped", () => {
    for (const eol of ["\r\n", "\n"]) {
      const body = `SAMLResponse=${encodeURIComponent(wrapped(eol))}`;
      assert.equal(answerFor(body).pipe(Option.getOrNull), encodeURIComponent(base64(xml)), eol);
    }
  });

  it("still refuses a space, which in a form body is a mis-encoded plus", () => {
    const spaced = base64(xml).replace(/.{76}/g, (line) => `${line} `);
    assert.isTrue(Option.isNone(answerFor(`SAMLResponse=${encodeURIComponent(spaced)}`)));
  });
});

describe("#447/AC-9 why an answer was refused", () => {
  const reasonOf = (
    body: string,
    wanted: { requestId: string; relayState: string | null } = expected,
  ) =>
    Result.match(readSignInAnswer(body, wanted), {
      onSuccess: () => "accepted",
      onFailure: (reason) => reason,
    });

  it("is one closed code, and never the request's own text", () => {
    const wanted = { requestId: "_req-1", relayState: "relay-1" };
    assert.equal(reasonOf(""), "malformed_form");
    assert.equal(reasonOf(form(response("_req-1"), "&Extra=1")), "malformed_form");
    assert.equal(reasonOf(form(response("_req-1")), wanted), "relay_state_mismatch");
    assert.equal(reasonOf("SAMLResponse=***"), "malformed_response");
    assert.equal(reasonOf(form(response("_other"))), "not_the_pending_request");
  });
});
