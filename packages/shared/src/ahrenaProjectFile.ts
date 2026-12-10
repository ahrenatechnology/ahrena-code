import * as Exit from "effect/Exit";
import * as Schema from "effect/Schema";

import { AhrenaProjectFile, AHRENA_PROJECT_FILE_SCHEMA_URL } from "@t3tools/contracts";

import { fromLenientJson } from "./schemaJson.ts";

export const AhrenaProjectFileFromJson = fromLenientJson(AhrenaProjectFile);

const decodeAhrenaProjectFile = Schema.decodeExit(AhrenaProjectFileFromJson);

export function parseAhrenaProjectFile(contents: string): AhrenaProjectFile | null {
  const decoded = decodeAhrenaProjectFile(contents);
  return Exit.isSuccess(decoded) ? decoded.value : null;
}

export function buildAhrenaProjectFileJsonSchema(): Record<string, unknown> {
  const document = Schema.toJsonSchemaDocument(AhrenaProjectFile, { onExcessProperty: "error" });
  const jsonSchema: Record<string, unknown> = {
    $schema: "https://json-schema.org/draft/2020-12/schema",
    $id: AHRENA_PROJECT_FILE_SCHEMA_URL,
    ...document.schema,
  };
  if (document.definitions && Object.keys(document.definitions).length > 0) {
    jsonSchema.$defs = document.definitions;
  }
  return jsonSchema;
}
