import { setLocale } from "gt-react";
import { describe, expect, it } from "vite-plus/test";

import { DEFAULT_LOCALE } from "./locales";

describe("browser test locale", () => {
  // Test files run in iframes of one origin and share its cookie jar. GT reads its locale cookie
  // when it initializes, so a locale stored under the default name would start another file in it.
  it("keeps this file's locale out of the cookie other test files read", async () => {
    await setLocale("pt-BR");
    try {
      expect(document.cookie).not.toMatch(/(?:^|; )generaltranslation\.locale=/);
    } finally {
      await setLocale(DEFAULT_LOCALE);
    }
  });
});
