// What the graph reader knows how to read of a workflow file's syntax, with no part of the file
// run: the T3 names a file uses, its constants, and the literals that spell a trigger or a name.
import * as Duration from "effect/Duration";
// SEA resolves the staged compiler through createRequire.
import * as NodeModule from "node:module";
import type TypeScript from "typescript";

import {
  daily,
  every,
  issuesOpened,
  pullRequestsOpened,
  type OpenedTrigger,
  type ScheduleTrigger,
  type WebhookTrigger,
  webhook,
} from "./triggers.ts";

const ts: typeof import("typescript") = NodeModule.createRequire(import.meta.url)("typescript");

/** Longest a label or a condition is kept, in characters: a node has to stay drawable. */
const LABEL_LIMIT = 80;
const CONDITION_LIMIT = 200;
/** How far a name is followed through constants that name other constants. */
const FOLLOW_LIMIT = 8;

/** The source as the reader holds it: its tree, and what the file declares by name. */
export interface FileScope {
  readonly file: TypeScript.SourceFile;
  /** What each name that is destructured from `T3` is called there: `{ step: s } = T3` gives s -> step. */
  readonly aliases: ReadonlyMap<string, string>;
  /** What a name declared once is bound to: a function, or the expression it is a constant of. */
  readonly declared: ReadonlyMap<string, TypeScript.Expression | TypeScript.FunctionDeclaration>;
  /** Names that come from another file. */
  readonly imported: ReadonlySet<string>;
}

/** The local name and the `T3` member of each plain `{ member, member: alias }` in a pattern. */
const destructuredAliases = (pattern: TypeScript.ObjectBindingPattern): Array<[string, string]> => {
  const found: Array<[string, string]> = [];
  for (const element of pattern.elements) {
    if (!ts.isIdentifier(element.name) || element.dotDotDotToken !== undefined) continue;
    const member = element.propertyName ?? element.name;
    if (ts.isIdentifier(member)) found.push([element.name.text, member.text]);
  }
  return found;
};

export const scopeOf = (file: TypeScript.SourceFile): FileScope => {
  const aliases = new Map<string, string>();
  const bound = new Map<string, TypeScript.Expression | TypeScript.FunctionDeclaration | null>();
  const imported = new Set<string>();
  // Declared twice, in two scopes, a name cannot be told apart without scoping: it is left unread.
  const declare = (name: string, value: TypeScript.Expression | TypeScript.FunctionDeclaration) =>
    bound.set(name, bound.has(name) ? null : value);
  const visit = (node: TypeScript.Node): void => {
    if (ts.isImportDeclaration(node) && node.importClause !== undefined) {
      const { name, namedBindings } = node.importClause;
      if (name !== undefined) imported.add(name.text);
      if (namedBindings !== undefined && ts.isNamespaceImport(namedBindings)) {
        imported.add(namedBindings.name.text);
      }
      if (namedBindings !== undefined && ts.isNamedImports(namedBindings)) {
        for (const element of namedBindings.elements) imported.add(element.name.text);
      }
    } else if (ts.isFunctionDeclaration(node) && node.name !== undefined) {
      declare(node.name.text, node);
    } else if (ts.isVariableDeclaration(node) && node.initializer !== undefined) {
      if (ts.isIdentifier(node.name)) {
        declare(node.name.text, node.initializer);
      } else if (
        ts.isObjectBindingPattern(node.name) &&
        ts.isIdentifier(node.initializer) &&
        (node.initializer.text === "Ahrena" || node.initializer.text === "T3")
      ) {
        for (const [alias, member] of destructuredAliases(node.name)) aliases.set(alias, member);
      }
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  const declared = new Map<string, TypeScript.Expression | TypeScript.FunctionDeclaration>();
  for (const [name, value] of bound) if (value !== null) declared.set(name, value);
  return { file, aliases, declared, imported };
};

export const unwrap = (expression: TypeScript.Expression): TypeScript.Expression => {
  let current = expression;
  while (
    ts.isParenthesizedExpression(current) ||
    ts.isAsExpression(current) ||
    ts.isNonNullExpression(current) ||
    ts.isSatisfiesExpression(current) ||
    ts.isTypeAssertionExpression(current)
  ) {
    current = current.expression;
  }
  return current;
};

/** The node as written, on one line and cut short when it is long. */
export const written = (scope: FileScope, node: TypeScript.Node, limit = LABEL_LIMIT): string => {
  const text = node.getText(scope.file).replace(/\s+/g, " ").trim();
  return text.length > limit ? `${text.slice(0, limit - 1)}…` : text;
};

export const conditionText = (scope: FileScope, node: TypeScript.Node): string =>
  written(scope, node, CONDITION_LIMIT);

/** The line, from 1, that a node starts on. */
export const lineOf = (scope: FileScope, node: TypeScript.Node): number =>
  scope.file.getLineAndCharacterOfPosition(node.getStart(scope.file)).line + 1;

/** `a.b.c` as `["a", "b", "c"]`, or nothing when the chain does not start at a name. */
const chainOf = (expression: TypeScript.Expression): ReadonlyArray<string> | undefined => {
  const current = unwrap(expression);
  if (ts.isIdentifier(current)) return [current.text];
  if (ts.isPropertyAccessExpression(current) && ts.isIdentifier(current.name)) {
    const head = chainOf(current.expression);
    return head === undefined ? undefined : [...head, current.name.text];
  }
  return undefined;
};

/** What a call's callee is in the T3 API (`agent.try`), however the file spelled it. */
export const apiNameOf = (scope: FileScope, callee: TypeScript.Expression): string | undefined => {
  const chain = chainOf(callee);
  const [root, ...rest] = chain ?? [];
  if (root === undefined) return undefined;
  if (root === "Ahrena" || root === "T3") return rest.length === 0 ? undefined : rest.join(".");
  const member = scope.aliases.get(root);
  return member === undefined ? undefined : [member, ...rest].join(".");
};

/** Names that stand for the libraries a file is handed, whose calls hold no workflow of their own. */
const LIBRARIES = new Set([
  "Effect",
  "Option",
  "Schema",
  "Duration",
  "Schedule",
  "JSON",
  "Math",
  "Date",
  "Object",
  "Array",
  "Number",
  "String",
  "Boolean",
  "console",
]);

/** The call is to a library the file is handed, as in `Effect.sleep(…)`. */
export const isLibraryCall = (callee: TypeScript.Expression): boolean => {
  const [root] = chainOf(callee) ?? [];
  return root !== undefined && LIBRARIES.has(root);
};

/** `Effect.gen` and `Effect.fn`, and the second call of `Effect.fn("name")(…)`. */
export const isEffectBuilder = (callee: TypeScript.Expression): boolean => {
  const current = unwrap(callee);
  if (ts.isCallExpression(current)) return isEffectBuilder(current.expression);
  const chain = chainOf(current);
  return chain?.length === 2 && chain[0] === "Effect" && (chain[1] === "gen" || chain[1] === "fn");
};

export type FunctionNode =
  | TypeScript.ArrowFunction
  | TypeScript.FunctionExpression
  | TypeScript.FunctionDeclaration
  | TypeScript.MethodDeclaration;

export const isFunctionNode = (node: TypeScript.Node): node is FunctionNode =>
  ts.isArrowFunction(node) ||
  ts.isFunctionExpression(node) ||
  ts.isFunctionDeclaration(node) ||
  ts.isMethodDeclaration(node);

/**
 * The function that something stands for in this file: itself, the one handed to
 * `Effect.fn(…)` or `Effect.gen(…)`, or what a name declared here is bound to.
 */
export const functionOf = (
  scope: FileScope,
  expression: TypeScript.Expression,
  depth = 0,
): FunctionNode | undefined => {
  if (depth > FOLLOW_LIMIT) return undefined;
  const current = unwrap(expression);
  if (isFunctionNode(current)) return current;
  if (ts.isIdentifier(current)) {
    const bound = scope.declared.get(current.text);
    if (bound === undefined) return undefined;
    return ts.isFunctionDeclaration(bound) ? bound : functionOf(scope, bound, depth + 1);
  }
  if (ts.isCallExpression(current)) {
    if (!isEffectBuilder(current.expression)) return undefined;
    for (const argument of current.arguments) {
      const found = functionOf(scope, argument, depth + 1);
      if (found !== undefined) return found;
    }
  }
  return undefined;
};

/** What a name or a string written in the file spells: all of it, or pieces around unknowns. */
export interface Naming {
  readonly name?: string;
  readonly pattern?: string;
}

const WILDCARD = Symbol("unknown");
type Piece = string | typeof WILDCARD;

const piecesOf = (
  scope: FileScope,
  expression: TypeScript.Expression,
  depth: number,
): Array<Piece> => {
  const current = unwrap(expression);
  if (ts.isStringLiteralLike(current)) return [current.text];
  if (ts.isNumericLiteral(current)) return [current.text];
  if (ts.isTemplateExpression(current)) {
    return [
      current.head.text,
      ...current.templateSpans.flatMap((span) => [
        ...piecesOf(scope, span.expression, depth + 1),
        span.literal.text,
      ]),
    ];
  }
  if (ts.isBinaryExpression(current) && current.operatorToken.kind === ts.SyntaxKind.PlusToken) {
    return [
      ...piecesOf(scope, current.left, depth + 1),
      ...piecesOf(scope, current.right, depth + 1),
    ];
  }
  if (ts.isIdentifier(current) && depth < FOLLOW_LIMIT) {
    const bound = scope.declared.get(current.text);
    if (bound !== undefined && !ts.isFunctionDeclaration(bound)) {
      return piecesOf(scope, bound, depth + 1);
    }
  }
  return [WILDCARD];
};

/** A name as the file writes it: spelled out, a pattern with `{}` for the unknown, or neither. */
export const namingOf = (scope: FileScope, expression: TypeScript.Expression): Naming => {
  const pieces = piecesOf(scope, expression, 0);
  if (pieces.every((piece) => piece !== WILDCARD)) return { name: pieces.join("") };
  const pattern = pieces
    .map((piece) => (piece === WILDCARD ? "{}" : piece))
    .join("")
    .replaceAll(/(\{\})+/g, "{}");
  // Nothing of it is known, which `{}` would say as little as the expression does.
  return pattern === "{}" ? {} : { pattern };
};

/** The number a node spells, or nothing when it is not written out. */
export const numberOf = (
  scope: FileScope,
  expression: TypeScript.Expression,
  depth = 0,
): number | undefined => {
  const current = unwrap(expression);
  if (ts.isNumericLiteral(current)) return Number(current.text);
  if (ts.isIdentifier(current) && depth < FOLLOW_LIMIT) {
    const bound = scope.declared.get(current.text);
    if (bound !== undefined && !ts.isFunctionDeclaration(bound)) {
      return numberOf(scope, bound, depth + 1);
    }
  }
  return undefined;
};

/** The value of a property of an object literal, by name. */
export const propertyOf = (
  object: TypeScript.ObjectLiteralExpression,
  name: string,
): TypeScript.ObjectLiteralElementLike | undefined =>
  object.properties.find(
    (property) =>
      property.name !== undefined &&
      (ts.isIdentifier(property.name) || ts.isStringLiteralLike(property.name)) &&
      property.name.text === name,
  );

export const valueOf = (
  property: TypeScript.ObjectLiteralElementLike | undefined,
): TypeScript.Expression | undefined =>
  property !== undefined && ts.isPropertyAssignment(property) ? property.initializer : undefined;

const UNREADABLE = Symbol("unreadable");

const DURATIONS = {
  millis: Duration.millis,
  seconds: Duration.seconds,
  minutes: Duration.minutes,
  hours: Duration.hours,
  days: Duration.days,
  weeks: Duration.weeks,
} as const;

/** An object literal as a plain object, leaving out its functions; unreadable when a key or value is. */
const objectLiteralOf = (
  scope: FileScope,
  literal: TypeScript.ObjectLiteralExpression,
  depth: number,
): unknown => {
  const entries: Array<[string, unknown]> = [];
  for (const property of literal.properties) {
    if (
      ts.isMethodDeclaration(property) ||
      (ts.isPropertyAssignment(property) && isFunctionNode(property.initializer))
    ) {
      continue;
    }
    const key = property.name;
    if (
      !ts.isPropertyAssignment(property) ||
      key === undefined ||
      !(ts.isIdentifier(key) || ts.isStringLiteralLike(key))
    ) {
      return UNREADABLE;
    }
    const value = literalOf(scope, property.initializer, depth + 1);
    if (value === UNREADABLE) return UNREADABLE;
    entries.push([key.text, value]);
  }
  return Object.fromEntries(entries);
};

/** `Duration.minutes(5)` and its siblings as the duration they build; unreadable for any other call. */
const durationOf = (scope: FileScope, call: TypeScript.CallExpression, depth: number): unknown => {
  const [root, unit] = chainOf(call.expression) ?? [];
  const [amount] = call.arguments;
  if (root !== "Duration" || unit === undefined || !(unit in DURATIONS) || amount === undefined) {
    return UNREADABLE;
  }
  const length = literalOf(scope, amount, depth + 1);
  return typeof length === "number"
    ? DURATIONS[unit as keyof typeof DURATIONS](length)
    : UNREADABLE;
};

/**
 * The plain value a literal spells: strings, numbers, lists and objects of them, a constant of
 * the file, `Duration.minutes(5)`. A function inside an object is left out, as it is no part
 * of what a trigger is. Anything else is not a literal.
 */
const literalOf = (scope: FileScope, expression: TypeScript.Expression, depth = 0): unknown => {
  const current = unwrap(expression);
  if (depth > FOLLOW_LIMIT) return UNREADABLE;
  if (ts.isStringLiteralLike(current)) return current.text;
  if (ts.isNumericLiteral(current)) return Number(current.text);
  if (current.kind === ts.SyntaxKind.TrueKeyword) return true;
  if (current.kind === ts.SyntaxKind.FalseKeyword) return false;
  if (current.kind === ts.SyntaxKind.NullKeyword) return null;
  if (
    ts.isPrefixUnaryExpression(current) &&
    current.operator === ts.SyntaxKind.MinusToken &&
    ts.isNumericLiteral(current.operand)
  ) {
    return -Number(current.operand.text);
  }
  if (ts.isArrayLiteralExpression(current)) {
    const items = current.elements.map((item) =>
      ts.isSpreadElement(item) ? UNREADABLE : literalOf(scope, item, depth + 1),
    );
    return items.includes(UNREADABLE) ? UNREADABLE : items;
  }
  if (ts.isObjectLiteralExpression(current)) return objectLiteralOf(scope, current, depth);
  if (ts.isIdentifier(current)) {
    const bound = scope.declared.get(current.text);
    return bound === undefined || ts.isFunctionDeclaration(bound)
      ? UNREADABLE
      : literalOf(scope, bound, depth + 1);
  }
  if (ts.isCallExpression(current)) return durationOf(scope, current, depth);
  return UNREADABLE;
};

/**
 * The trigger a call in `triggers: […]` makes, built by the same constructors the server runs
 * so it is worded and refused as they do. Nothing when the call is not one of them, or its
 * arguments are not literals.
 */
export const triggerOf = (
  scope: FileScope,
  expression: TypeScript.Expression,
): ScheduleTrigger | WebhookTrigger | OpenedTrigger | undefined => {
  const current = unwrap(expression);
  if (!ts.isCallExpression(current)) return undefined;
  const api = apiNameOf(scope, current.expression);
  const values = current.arguments.map((argument) => literalOf(scope, argument));
  if (api === undefined || values.includes(UNREADABLE)) return undefined;
  const [first, second] = values;
  try {
    switch (api) {
      case "every":
        return every(first as Duration.Input);
      case "daily":
        return daily(first as string, second as { readonly weekdays?: ReadonlyArray<number> });
      case "webhook":
        return webhook(first as string, second as { readonly key?: never });
      case "issues.opened":
        return issuesOpened(first as Parameters<typeof issuesOpened>[0]);
      case "pullRequests.opened":
        return pullRequestsOpened(first as Parameters<typeof pullRequestsOpened>[0]);
      default:
        return undefined;
    }
  } catch {
    // The constructors refuse what the server would refuse, which the file's load reports.
    return undefined;
  }
};
