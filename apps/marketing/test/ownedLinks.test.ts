import { describe, expect, it } from "vite-plus/test";

import { GET as getLlmsTxt } from "../src/pages/llms.txt";
import { GET as getSecurityTxt } from "../src/pages/.well-known/security.txt";
import { absoluteUrl, STATIC_PAGES } from "../src/lib/seo";

const LEGAL_URL = "https://ahrenatechnology.github.io/ahrena-code/legal/";
const SECURITY_POLICY_URL = "https://github.com/ahrenatechnology/ahrena-code/security/policy";
const SECURITY_REPORT_URL =
  "https://github.com/ahrenatechnology/ahrena-code/security/advisories/new";

const text = async (route: () => Response | Promise<Response>) => (await route()).text();

describe("security.txt", () => {
  it("points reporters at Ahrena's private vulnerability reporting and policy", async () => {
    const body = await text(() => getSecurityTxt({} as never) as Response);
    expect(body).toContain(`Contact: ${SECURITY_REPORT_URL}`);
    expect(body).toContain(`Policy: ${SECURITY_POLICY_URL}`);
    expect(body).not.toContain("t3.codes");
  });
});

describe("llms.txt", () => {
  it("lists the Ahrena legal index under Ahrena links, not as an upstream reference", async () => {
    const body = await text(() => getLlmsTxt({} as never) as Response);
    const [ahrenaLinks = "", upstream = ""] = body.split("## External upstream services");
    expect(ahrenaLinks).toContain(`- [Legal](${LEGAL_URL})`);
    expect(upstream).not.toContain("Upstream policy references");
    expect(upstream).not.toContain("/legal");
  });
});

describe("robots.txt", () => {
  it("names this site's own sitemaps", async () => {
    const { GET } = await import("../src/pages/robots.txt");
    const body = await text(() => GET({} as never) as Response);
    expect(body).toContain(`Sitemap: ${absoluteUrl("/sitemap.xml")}`);
    expect(body).not.toContain("t3.codes");
  });
});

describe("sitemap", () => {
  it("leaves out the legal paths that now redirect to Ahrena-owned pages", () => {
    const paths = STATIC_PAGES.map((page) => page.path) as ReadonlyArray<string>;
    for (const redirected of [
      "/legal",
      "/privacy-policy",
      "/security-policy",
      "/terms-of-service",
    ]) {
      expect(paths).not.toContain(redirected);
    }
  });
});
