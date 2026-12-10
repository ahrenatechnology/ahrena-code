import type { APIRoute } from "astro";

import { buildAhrenaProjectFileJsonSchema } from "@ahrena/shared/ahrenaProjectFile";

export const GET: APIRoute = () =>
  new Response(`${JSON.stringify(buildAhrenaProjectFileJsonSchema(), null, 2)}\n`, {
    headers: { "Content-Type": "application/json" },
  });
