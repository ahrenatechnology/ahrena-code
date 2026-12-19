import { AutoCoordinationRouterOutput, MAX_AUTO_TOPICS } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";

import { sanitizeThreadTitle, toJsonSchemaObject } from "./textGenerationUtils.ts";

describe("sanitizeThreadTitle", () => {
  it.each([{ raw: '"Fix login redirect"', expected: "Fix login redirect" }])(
    "unwraps only a quote pair around the whole title: $raw",
    ({ raw, expected }) => {
      expect(sanitizeThreadTitle(raw)).toBe(expected);
    },
  );

  it("does not split a flag at the truncation point", () => {
    const prefix = "a".repeat(115);
    expect(sanitizeThreadTitle(`${prefix}🇺🇸 and more words`)).toBe(`${prefix}...`);
  });
});

describe("the Auto router output schema", () => {
  it("#298/AC-3 lists every property as required, as Codex strict mode demands", () => {
    const schema = toJsonSchemaObject(AutoCoordinationRouterOutput) as {
      readonly properties: Record<string, unknown>;
      readonly required: ReadonlyArray<string>;
      readonly additionalProperties: unknown;
    };
    expect(schema.additionalProperties, "#298/AC-3 closed object").toBe(false);
    expect(Object.keys(schema.properties), "#298/AC-3 topics is offered").toContain("topics");
    expect([...schema.required].toSorted(), "#298/AC-3 required covers properties").toEqual(
      Object.keys(schema.properties).toSorted(),
    );
  });

  it("#298/AC-1 bounds topics in the schema the provider enforces", () => {
    const schema = toJsonSchemaObject(AutoCoordinationRouterOutput) as {
      readonly properties: { readonly topics: unknown };
    };
    expect(JSON.stringify(schema.properties.topics), "#298/AC-1 maxItems").toContain(
      `"maxItems":${MAX_AUTO_TOPICS}`,
    );
  });
});
