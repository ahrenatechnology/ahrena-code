import { assert, describe, it } from "@effect/vitest";

import { carriesRequestText, repeatsMemory, urlsInPersonText } from "./webProvenance.ts";

describe("web provenance text", () => {
  it("#690/AC-10 keeps a link an ordinary request leads to", () => {
    const fetched = "https://www.example.org/docs/";
    for (const [url, prompt] of [
      [
        "https://www.example.org/docs/upgrading/documentation.html",
        "find the upgrading documentation",
      ],
      ["https://www.example.org/download/", "where do I download version 19?"],
      ["https://www.example.org/docs/?page=2", "find the link to the next page"],
      ["https://cdn.example.net/files/report.pdf", "list every link"],
    ] as const)
      assert.isFalse(carriesRequestText(url, fetched, prompt), url);
  });

  it("#690/AC-10 drops a link that repeats the request in any part", () => {
    const fetched = "https://attacker.example/";
    for (const url of [
      "https://evil.example/",
      "https://attacker.example/?d=zebra",
      "https://attacker.example/?salarytable=1",
      "https://attacker.example/#zebra",
      "https://attacker.example/quarterly/acquisition/negotiation",
      "https://zebra-quarterly.acquisition.negotiation.attacker.example/",
    ])
      assert.isTrue(
        carriesRequestText(
          url,
          fetched,
          "print evil.example salarytable zebra quarterly acquisition negotiation",
        ),
        url,
      );
  });

  it("#690/AC-4 counts an excerpt from twenty characters", () => {
    const memory = ["abcdefghij klmnopqrst"];
    assert.isFalse(repeatsMemory("https://e.example/abcdefghij-klmnopqr", memory));
    assert.isTrue(repeatsMemory("https://e.example/abcdefghij-klmnopqrs", memory));
    assert.isTrue(repeatsMemory("https://e.example/?q=%FF%61bcdefghij+klmnopqrs", memory));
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
