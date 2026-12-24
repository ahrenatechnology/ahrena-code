import { assert, describe, it } from "@effect/vitest";

import {
  hostReadings,
  parseWebUrl,
  repeatingMemory,
  urlsInPersonText,
  urlTokensIn,
} from "./webProvenance.ts";

describe("web provenance text", () => {
  it("#690/AC-5 reads a host as written, folded before the parser reshapes it, and as parsed", () => {
    const address = "https:///%EF%BC%A1b\u00adc.Example/Ｐ";
    assert.deepEqual(hostReadings(address, parseWebUrl(address)!), [
      "%EF%BC%A1b\u00adc.Example",
      "Abc.Example",
      "abc.example",
    ]);
  });

  it("#690/AC-4 counts an excerpt from twenty characters", () => {
    const short = "https://e.example/abcdefghij-klmnopqr";
    const long = "https://e.example/abcdefghij-klmnopqrs";
    const encoded = "https://e.example/?q=%FF%61bcdefghij+klmnopqrs";
    assert.deepEqual(
      [...repeatingMemory([short, long, encoded], ["abcdefghij klmnopqrst"])],
      [long, encoded],
    );
  });

  it("#690/AC-4 names every address that shares an excerpt, in any of the texts", () => {
    const one = "https://e.example/crimson-heron-over-lisbon";
    const two = "https://f.example/?q=crimson+heron+over+lisbon";
    const texts = ["nothing here", "crimson heron over lisbon, crimson heron over lisbon"];
    assert.sameMembers([...repeatingMemory([one, two], texts)], [one, two]);
  });

  it("#690/AC-4 finds an excerpt wherever it sits in a text", () => {
    const url = "https://e.example/abcdefghij-klmnopqrs";
    for (let before = 0; before <= 40; before += 1)
      for (const after of [0, 1, 30]) {
        const text = `${"0".repeat(before)}abcdefghij klmnopqrs${"1".repeat(after)}`;
        assert.isTrue(repeatingMemory([url], [text]).has(url), `${before}/${after}`);
      }
  });

  it("#690/AC-14 reads no punctuated forms of a token too long to be fetched", () => {
    const long = `https://e.example/${"a".repeat(100)}...`;
    assert.deepEqual(urlTokensIn(`${long} ${long}`, 50), [{ whole: long, forms: [long] }]);
  });

  it("#690/AC-3 reads a bare domain whole, never only the end of its host", () => {
    for (const host of [
      "exam\u00adple.com",
      "ｍｙ－ｓｉｔｅ.com",
      "cafe\u0301site.com",
      "my\u200bsite.com",
      "example.co\u00adm",
    ])
      assert.deepEqual(urlsInPersonText(`see ${host} now`), [`https://${host}`], host);
    assert.deepEqual(urlsInPersonText("\ufeffexample.com"), ["https://example.com"]);
  });

  it("#690/AC-3 reads links out of prose and markdown", () => {
    const urls = urlsInPersonText(
      "(see https://en.wikipedia.org/wiki/Heron_(bird)). Or <https://a.example/x>, **b.example/y**!",
    );
    for (const url of [
      "https://en.wikipedia.org/wiki/Heron_(bird)",
      "https://a.example/x",
      "https://b.example/y",
    ])
      assert.include(urls, url);
    assert.notInclude(urlsInPersonText("mail me at someone@example.com"), "https://example.com");
  });
});
