import type { APIRoute } from "astro";

import { buildAhrenaProjectFileJsonSchema } from "@t3tools/shared/ahrenaProjectFile";

export const GET: APIRoute = () =>
  new Response(`${JSON.stringify(buildAhrenaProjectFileJsonSchema(), null, 2)}\n`, {
    headers: { "Content-Type": "application/json" },
  });
