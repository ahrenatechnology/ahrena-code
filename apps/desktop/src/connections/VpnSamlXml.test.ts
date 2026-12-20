import { assert, describe, it } from "@effect/vitest";
import { readRootElement, SAML_PROTOCOL_NAMESPACE } from "./VpnSamlXml.ts";

const NS = SAML_PROTOCOL_NAMESPACE;

describe("#447/AC-9 the root element of a SAML document", () => {
  it("reads an unprefixed root with the default namespace", () => {
    const root = readRootElement(
      `<Response xmlns="${NS}" ID="r1" InResponseTo="_abc"><x/></Response>`,
    );
    assert.equal(root?.localName, "Response");
    assert.equal(root?.namespace, NS);
    assert.equal(root?.attributes.get("InResponseTo"), "_abc");
  });

  it("reads a prefixed root, after a declaration, a comment and a processing instruction", () => {
    const root = readRootElement(
      `\uFEFF<?xml version="1.0" encoding="UTF-8"?>\n<!-- InResponseTo="evil" -->\n<?pi data?>\n` +
        `<samlp:Response xmlns:samlp='${NS}' InResponseTo='_abc'/>`,
    );
    assert.equal(root?.localName, "Response");
    assert.equal(root?.namespace, NS);
    assert.equal(root?.attributes.get("InResponseTo"), "_abc");
  });

  it("does not read an attribute of a child, or one that only appears in text", () => {
    const child = readRootElement(
      `<Response xmlns="${NS}"><Assertion><Data InResponseTo="_child"/></Assertion></Response>`,
    );
    assert.equal(child?.attributes.has("InResponseTo"), false);
    const inText = readRootElement(`<Response xmlns="${NS}" Note="InResponseTo='_abc'"/>`);
    assert.equal(inText?.attributes.has("InResponseTo"), false);
    assert.equal(inText?.attributes.get("Note"), "InResponseTo='_abc'");
  });

  it("does not take a prefixed attribute for the plain one", () => {
    const root = readRootElement(
      `<p:Response xmlns:p="${NS}" xmlns:x="urn:x" x:InResponseTo="_evil" InResponseTo="_abc"/>`,
    );
    assert.equal(root?.attributes.get("InResponseTo"), "_abc");
    const only = readRootElement(`<p:Response xmlns:p="${NS}" p:InResponseTo="_evil"/>`);
    assert.equal(only?.attributes.has("InResponseTo"), false);
  });

  it("names the namespace the prefix is bound to, so a look-alike prefix does not pass", () => {
    const root = readRootElement(`<samlp:Response xmlns:samlp="urn:other" InResponseTo="_abc"/>`);
    assert.equal(root?.namespace, "urn:other");
    assert.equal(readRootElement(`<samlp:Response InResponseTo="_abc"/>`)?.namespace, null);
  });

  it("refuses a document type or an entity declaration", () => {
    assert.isNull(
      readRootElement(`<!DOCTYPE Response [<!ENTITY a "b">]><Response xmlns="${NS}"/>`),
    );
    assert.isNull(readRootElement(`<!-- c --><!doctype x><Response xmlns="${NS}"/>`));
    assert.isNull(
      readRootElement(`<Response xmlns="${NS}"><![CDATA[<!ENTITY a "b">]]></Response>`),
    );
  });

  it("refuses what is not a well-formed start tag", () => {
    for (const xml of [
      "",
      "no markup",
      `<Response xmlns="${NS}"`,
      `<Response InResponseTo=_abc/>`,
      `<Response InResponseTo="a<b"/>`,
      `<Response InResponseTo="_a" InResponseTo="_b"/>`,
      `<Response InResponseTo="_a"Other="x"/>`,
      `<Response <!-- c --> InResponseTo="_a"/>`,
      `<1Response/>`,
      `<!-- unterminated <Response/>`,
      `<Response InResponseTo="&evil;"/>`,
      `<Response InResponseTo="&#x41;"/>`,
      `<Response InResponseTo="&amp"/>`,
    ]) {
      assert.isNull(readRootElement(xml), xml);
    }
  });

  it("resolves the predefined entities in an attribute value", () => {
    const root = readRootElement(`<Response Note="a&amp;b&lt;&gt;&quot;&apos;"/>`);
    assert.equal(root?.attributes.get("Note"), `a&b<>"'`);
  });
});
