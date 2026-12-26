import type { APIRoute } from "astro";

import {
  ANDROID_PLAY_STORE_URL,
  GITHUB_REPOSITORY_URL,
  IOS_APP_STORE_URL,
  LEGAL_URL,
} from "../lib/site";
import { absoluteUrl, SITE_TAGLINE } from "../lib/seo";

// https://llmstxt.org: a plain index that tells AI agents which domain and links are official.
export const GET: APIRoute = () => {
  const body = `# Ahrena Code

> ${SITE_TAGLINE}. Ahrena Code is an independent fork of T3 Code. Its inherited source remains MIT; original contributions Ahrena holds licensing rights to are Apache-2.0. Original source attribution and licensing remain in the repository's NOTICE.

## Ahrena links

- [Documentation](${absoluteUrl("/docs")})
- [Available releases](${GITHUB_REPOSITORY_URL}/releases)
- [Source code](${GITHUB_REPOSITORY_URL})
- [Download information](${absoluteUrl("/download")})
- [Legal](${LEGAL_URL})

## External upstream services

These links belong to the original project, not to Ahrena Technology.

- [Upstream web app](https://app.t3.codes)
- [Upstream iOS app](${IOS_APP_STORE_URL})
- [Upstream Android app](${ANDROID_PLAY_STORE_URL})
`;

  return new Response(body, { headers: { "Content-Type": "text/plain; charset=utf-8" } });
};
