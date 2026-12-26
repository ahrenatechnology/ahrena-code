import * as Schema from "effect/Schema";

export const Finding = Schema.Struct({
  severity: Schema.Literals(["blocking", "question", "unchecked", "deferrable"]),
  file: Schema.String,
  line: Schema.Int,
  condition: Schema.String,
  problem: Schema.String.annotate({
    description: "In Brazilian Portuguese: a person may read it.",
  }),
  correction: Schema.String,
});
export type Finding = typeof Finding.Type;
