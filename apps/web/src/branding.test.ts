import { expect, it } from "vite-plus/test";

import { DESKTOP_DOWNLOAD_URL } from "./branding";

it("sends desktop downloads to the Ahrena downloads page", () => {
  expect(DESKTOP_DOWNLOAD_URL).toBe(
    "https://ahrenatechnology.github.io/ahrena-code/downloads.html",
  );
});
