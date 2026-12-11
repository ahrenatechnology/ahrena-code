import type { APIRoute } from "astro";

import { ANDROID_PLAY_STORE_URL, GITHUB_REPOSITORY_URL, IOS_APP_STORE_URL } from "../lib/site";
import { absoluteUrl, SITE_TAGLINE } from "../lib/seo";

// https://llmstxt.org: a plain index that tells AI agents which domain and links are official.
export const GET: APIRoute = () => {
  const body = `# Ahrena Code

> ${SITE_TAGLINE}. Ahrena Code is an independent, MIT-licensed fork of T3 Code. Original source attribution and licensing remain in the repository.

## Ahrena links

- [Documentation](${absoluteUrl("/docs")})
- [Available releases](${GITHUB_REPOSITORY_URL}/releases)
- [Source code](${GITHUB_REPOSITORY_URL})
- [Download information](${absoluteUrl("/download")})

## External upstream services

These links belong to the original project, not to Ahrena Technology.

- [Upstream web app](https://app.t3.codes)
- [Upstream iOS app](${IOS_APP_STORE_URL})
- [Upstream Android app](${ANDROID_PLAY_STORE_URL})
- [Upstream policy references](${absoluteUrl("/legal")})
`;

  return new Response(body, { headers: { "Content-Type": "text/plain; charset=utf-8" } });
};
