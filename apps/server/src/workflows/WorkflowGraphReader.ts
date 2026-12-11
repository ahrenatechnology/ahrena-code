// A workflow's graph, read from its source without running it: the file is parsed with the
// TypeScript compiler API and walked, so nothing it says at the top of the file happens and no
// module it imports is loaded. A pure function of the source string, which is also how a draft
// that was never saved can be drawn.
import type {
  WorkflowDefinitionProblem,
  WorkflowGraph,
  WorkflowGraphEdge,
  WorkflowGraphGroup,
  WorkflowGraphNode,
} from "@t3tools/contracts";
// SEA resolves the staged compiler through createRequire.
import * as NodeModule from "node:module";
import type TypeScript from "typescript";

import { triggerText } from "./triggers.ts";
import {
  apiNameOf,
  conditionText,
  type FileScope,
  functionOf,
  type FunctionNode,
  isEffectBuilder,
  isFunctionNode,
  isLibraryCall,
  lineOf,
  type Naming,
  namingOf,
  numberOf,
  propertyOf,
  scopeOf,
  triggerOf,
  unwrap,
  valueOf,
  written,
} from "./WorkflowGraphSyntax.ts";

const ts: typeof import("typescript") = NodeModule.createRequire(import.meta.url)("typescript");

/** The graph of one `T3.workflow(...)` call, and the line its callee is written on. */
export interface ReadGraph {
  readonly line: number;
  readonly graph: WorkflowGraph;
}

export interface WorkflowGraphReading {
  /** One per `T3.workflow(...)` call, in source order. */
  readonly graphs: ReadonlyArray<ReadGraph>;
  /** What is wrong with the source as a whole: a syntax error. */
  readonly problems: ReadonlyArray<WorkflowDefinitionProblem>;
}

/** Past this many nodes a workflow is no longer drawable, and the rest is left out. */
const NODE_LIMIT = 400;
/** How many helpers deep one calls another before the reading stops following. */
const HELPER_DEPTH = 8;

type EdgeKind = WorkflowGraphEdge["kind"];
type NodeKind = WorkflowGraphNode["kind"];

/** A way out of a node that leads to whatever is drawn next. */
interface End {
  readonly from: string;
  readonly kind: EdgeKind;
  readonly condition?: string;
}

interface NodeInit {
  readonly kind: NodeKind;
  readonly label: string;
  readonly line: number;
  readonly naming?: Naming;
  readonly try?: boolean;
  readonly pool?: string;
  readonly invokes?: string;
  readonly cleanup?: boolean;
}

interface GroupFrame {
  readonly id: string;
  first: string | undefined;
}

/** What each API call that is a step of a run is drawn as. */
const STEP_KINDS: Readonly<Record<string, { readonly kind: NodeKind; readonly try?: true }>> = {
  step: { kind: "step" },
  "step.try": { kind: "step", try: true },
  agent: { kind: "agent" },
  "agent.try": { kind: "agent", try: true },
  ask: { kind: "ask" },
  wait: { kind: "wait" },
  sleep: { kind: "sleep" },
  invoke: { kind: "invoke" },
  "pullRequests.wait": { kind: "pullRequestWait" },
};

/** Calls that repeat what they are given a function for, once for each of a list. */
const REPEATING = new Set(["map", "forEach", "flatMap"]);

/** The line of a call's callee: the name after the dot of `T3.workflow`, else the callee itself. */
const calleeLine = (scope: FileScope, callee: TypeScript.Expression) =>
  lineOf(scope, ts.isPropertyAccessExpression(callee) ? callee.name : callee);

const naming = (value: Naming) => ({
  ...(value.name === undefined ? {} : { name: value.name }),
  ...(value.pattern === undefined ? {} : { pattern: value.pattern }),
});

/** Draws one workflow: the nodes found in its body in the order they run, and how they lead on. */
class FlowBuilder {
  readonly nodes: Array<WorkflowGraphNode> = [];
  readonly edges: Array<WorkflowGraphEdge> = [];
  readonly groups: Array<WorkflowGraphGroup> = [];
  readonly gaps: Array<WorkflowDefinitionProblem> = [];
  /** Where the next node is led to from. */
  ends: Array<End> = [];
  /** The nodes the run can end after, which `onEnd` follows. */
  readonly finals = new Set<string>();
  private returned: Array<End> = [];
  private readonly frames: Array<GroupFrame> = [];
  private readonly inlining: Array<string> = [];
  private full = false;

  private readonly scope: FileScope;

  constructor(scope: FileScope) {
    this.scope = scope;
  }

  /** A node after everything that leads to the next one. Nothing once the graph is full. */
  node(init: NodeInit): string | undefined {
    if (this.nodes.length >= NODE_LIMIT) {
      if (!this.full) {
        this.full = true;
        this.gaps.push({
          message: `The graph stops at ${NODE_LIMIT} nodes; what comes after is not drawn.`,
          line: init.line,
        });
      }
      return undefined;
    }
    const id = `n${this.nodes.length + 1}`;
    const frame = this.frames.at(-1);
    this.nodes.push({
      id,
      kind: init.kind,
      label: init.label,
      line: init.line,
      ...naming(init.naming ?? {}),
      ...(init.try === undefined ? {} : { try: init.try }),
      ...(init.pool === undefined ? {} : { pool: init.pool }),
      ...(init.invokes === undefined ? {} : { invokes: init.invokes }),
      ...(frame === undefined ? {} : { group: frame.id }),
      ...(init.cleanup === undefined ? {} : { cleanup: init.cleanup }),
    });
    for (const frame of this.frames) frame.first ??= id;
    this.leadTo(id);
    this.ends = [{ from: id, kind: "sequence" }];
    return id;
  }

  private leadTo(id: string) {
    for (const end of this.ends) {
      const edge: WorkflowGraphEdge = {
        from: end.from,
        to: id,
        kind: end.kind,
        ...(end.condition === undefined ? {} : { condition: end.condition }),
      };
      if (!this.edges.some((known) => JSON.stringify(known) === JSON.stringify(edge))) {
        this.edges.push(edge);
      }
    }
  }

  /** The way out of each of `ends` that is taken when `condition` holds. */
  private decided(ends: ReadonlyArray<End>, condition: string): Array<End> {
    return ends.map((end) => ({ from: end.from, kind: "branch", condition }));
  }

  /** Where the run is at its end: after a node that stops it, or at the end of what it did. */
  private finish(ends: ReadonlyArray<End>) {
    for (const end of ends) this.finals.add(end.from);
  }

  /** Read `read` as a function of its own: a `return` in it gives back to its caller, not to the run. */
  private within(read: () => void) {
    const outer = this.returned;
    this.returned = [];
    read();
    this.ends = [...this.ends, ...this.returned];
    this.returned = outer;
  }

  /** The body of the workflow itself, where a `return` ends the run. */
  readBody(body: FunctionNode) {
    this.within(() => this.readFunction(body));
    this.finish(this.ends);
  }

  private readFunction(fn: FunctionNode) {
    if (fn.body === undefined) return;
    if (ts.isBlock(fn.body)) this.statements(fn.body.statements);
    else this.effect(fn.body, true);
  }

  private opaque(call: TypeScript.Node, message: string) {
    const line = lineOf(this.scope, call);
    this.node({ kind: "opaque", label: written(this.scope, call), line });
    this.gaps.push({ message, line });
  }

  statements(statements: ReadonlyArray<TypeScript.Statement>) {
    for (const statement of statements) this.statement(statement);
  }

  /** Whether reading `read` drew anything. */
  private drew(read: () => void): boolean {
    const before = this.nodes.length;
    read();
    return this.nodes.length > before;
  }

  private statement(statement: TypeScript.Statement) {
    if (ts.isBlock(statement)) this.statements(statement.statements);
    else if (ts.isExpressionStatement(statement)) this.expression(statement.expression);
    else if (ts.isVariableStatement(statement)) {
      for (const declaration of statement.declarationList.declarations) {
        if (declaration.initializer !== undefined) this.expression(declaration.initializer);
      }
    } else if (ts.isReturnStatement(statement) || ts.isThrowStatement(statement)) {
      if (statement.expression !== undefined) this.expression(statement.expression);
      this.returned.push(...this.ends);
      this.ends = [];
    } else if (ts.isIfStatement(statement)) this.ifStatement(statement);
    else if (ts.isSwitchStatement(statement)) this.switchStatement(statement);
    else if (ts.isTryStatement(statement)) this.tryStatement(statement);
    else if (
      ts.isForStatement(statement) ||
      ts.isForOfStatement(statement) ||
      ts.isForInStatement(statement) ||
      ts.isWhileStatement(statement) ||
      ts.isDoStatement(statement)
    ) {
      this.loopStatement(statement);
    } else if (ts.isLabeledStatement(statement)) this.statement(statement.statement);
  }

  /** A branch's way in is the condition, unless it drew nothing and the run just goes on. */
  private branch(before: ReadonlyArray<End>, condition: string, read: () => void) {
    this.ends = this.decided(before, condition);
    if (this.drew(read)) return this.ends;
    this.ends = [...before];
    return [...before];
  }

  private ifStatement(statement: TypeScript.IfStatement) {
    this.expression(statement.expression);
    const condition = conditionText(this.scope, statement.expression);
    const before = this.ends;
    const start = this.nodes.length;
    const taken = this.branch(before, condition, () => this.statement(statement.thenStatement));
    const thenDrew = this.nodes.length > start;
    const otherwise = this.branch(before, "else", () => {
      if (statement.elseStatement !== undefined) this.statement(statement.elseStatement);
    });
    // The path not taken is still a path when the taken one drew something that does not come back.
    const skipped = otherwise.every((end, index) => end === before[index]);
    this.ends = [
      ...taken,
      ...(skipped && thenDrew && statement.elseStatement === undefined
        ? this.decided(before, "else")
        : otherwise),
    ];
  }

  private switchStatement(statement: TypeScript.SwitchStatement) {
    this.expression(statement.expression);
    const before = this.ends;
    const after: Array<End> = [];
    let drawn = false;
    for (const clause of statement.caseBlock.clauses) {
      if (clause.statements.length === 0) continue;
      const condition = ts.isCaseClause(clause)
        ? `case ${conditionText(this.scope, clause.expression)}`
        : "default";
      after.push(...this.branch(before, condition, () => this.statements(clause.statements)));
      drawn = true;
    }
    const hasDefault = statement.caseBlock.clauses.some(ts.isDefaultClause);
    this.ends = hasDefault || !drawn ? after : [...after, ...this.decided(before, "default")];
  }

  private tryStatement(statement: TypeScript.TryStatement) {
    const before = this.ends;
    this.statements(statement.tryBlock.statements);
    const tried = this.ends;
    const { catchClause } = statement;
    const caught =
      catchClause === undefined
        ? []
        : this.branch(before, "catch", () => this.statements(catchClause.block.statements));
    this.ends = [...tried, ...caught];
    if (statement.finallyBlock !== undefined) this.statements(statement.finallyBlock.statements);
  }

  private loopStatement(
    statement:
      | TypeScript.ForStatement
      | TypeScript.ForOfStatement
      | TypeScript.ForInStatement
      | TypeScript.WhileStatement
      | TypeScript.DoStatement,
  ) {
    const head =
      ts.isForStatement(statement) || ts.isWhileStatement(statement) || ts.isDoStatement(statement)
        ? undefined
        : statement.expression;
    if (head !== undefined) this.expression(head);
    const label = this.scope.file.text
      .slice(statement.getStart(this.scope.file), statement.statement.getStart(this.scope.file))
      .replace(/\s+/g, " ")
      .trim();
    this.group(
      { kind: "repeat", label, line: lineOf(this.scope, statement), parallel: false },
      () => this.within(() => this.statement(statement.statement)),
    );
  }

  /** Draw `read` inside a group, unless it draws nothing. A repeat leads back to its first node. */
  private group(
    spec: Pick<WorkflowGraphGroup, "kind" | "label" | "line" | "parallel">,
    read: () => void,
  ) {
    const { kind, label, line, parallel } = spec;
    const id = `g${this.groups.length + 1}`;
    const parent = this.frames.at(-1)?.id;
    const frame: GroupFrame = { id, first: undefined };
    this.groups.push({
      id,
      kind,
      label: label.length > 0 ? label : kind,
      line,
      ...(parallel ? { parallel } : {}),
      ...(parent === undefined ? {} : { parent }),
    });
    this.frames.push(frame);
    read();
    this.frames.pop();
    if (frame.first === undefined) {
      this.groups.splice(
        this.groups.findIndex((group) => group.id === id),
        1,
      );
      return;
    }
    if (kind === "repeat") {
      for (const end of this.ends) {
        this.edges.push({ from: end.from, to: frame.first, kind: "repeat" });
      }
    }
  }

  /** Everything an expression does that is a step of the run, in the order it does it. */
  expression(expression: TypeScript.Node) {
    if (this.full) return;
    const current = ts.isExpression(expression) ? unwrap(expression) : expression;
    if (ts.isYieldExpression(current)) {
      if (current.expression !== undefined) {
        if (current.asteriskToken === undefined) this.expression(current.expression);
        else this.effect(current.expression, true);
      }
    } else if (ts.isCallExpression(current)) this.call(current, false);
    else if (ts.isConditionalExpression(current)) this.conditional(current);
    else if (isFunctionNode(current) || ts.isTypeNode(current)) return;
    else ts.forEachChild(current, (child) => this.expression(child));
  }

  /** An expression that is an effect, which `yielded` says the body waits for. */
  private effect(expression: TypeScript.Expression, yielded: boolean) {
    const current = unwrap(expression);
    if (ts.isCallExpression(current)) this.call(current, yielded);
    else if (ts.isIdentifier(current) && yielded) this.effectNamed(current);
    else this.expression(current);
  }

  /** `yield* name`: an effect the file declared, or one it did not. */
  private effectNamed(name: TypeScript.Identifier) {
    const bound = this.scope.declared.get(name.text);
    if (bound === undefined || ts.isFunctionDeclaration(bound)) {
      if (this.scope.imported.has(name.text)) {
        this.opaque(name, `${name.text} comes from another file, so its steps are not shown.`);
      }
      return;
    }
    const fn = functionOf(this.scope, bound);
    if (fn === undefined) this.effect(bound, true);
    else this.inline(name.text, fn, name);
  }

  private conditional(expression: TypeScript.ConditionalExpression) {
    this.expression(expression.condition);
    const condition = conditionText(this.scope, expression.condition);
    const before = this.ends;
    const taken = this.branch(before, condition, () => this.effect(expression.whenTrue, true));
    const otherwise = this.branch(before, "else", () => this.effect(expression.whenFalse, true));
    this.ends = [...taken, ...otherwise];
  }

  /** Read a helper declared in this file where it is called. */
  private inline(name: string, fn: FunctionNode, call: TypeScript.Node) {
    if (this.inlining.includes(name) || this.inlining.length >= HELPER_DEPTH) {
      this.opaque(call, `${name} calls itself, so its steps are drawn once.`);
      return;
    }
    this.inlining.push(name);
    this.within(() => this.readFunction(fn));
    this.inlining.pop();
  }

  private call(call: TypeScript.CallExpression, yielded: boolean) {
    const callee = unwrap(call.expression);
    const api = apiNameOf(this.scope, callee);
    if (api !== undefined && this.api(api, call)) return;
    if (this.combinator(call, callee)) return;
    if (ts.isIdentifier(callee)) {
      const bound = this.scope.declared.get(callee.text);
      const fn =
        bound === undefined
          ? undefined
          : ts.isFunctionDeclaration(bound)
            ? bound
            : functionOf(this.scope, bound);
      if (fn !== undefined) {
        for (const argument of call.arguments) this.expression(argument);
        this.inline(callee.text, fn, call);
        return;
      }
    }
    // `effect.pipe(…)`, `a.b()`: the receiver runs first, then what is handed in.
    if (ts.isPropertyAccessExpression(callee)) this.effect(callee.expression, yielded);
    else if (!ts.isIdentifier(callee)) this.expression(callee);
    for (const argument of call.arguments) this.argument(argument);
    if (yielded && !isLibraryCall(callee) && !this.reaches(callee)) {
      this.opaque(
        call,
        `${written(this.scope, callee)} is not in this file, so its steps are not shown.`,
      );
    }
  }

  /** A call that stays inside what was read: a method of an effect that was just read. */
  private reaches(callee: TypeScript.Expression): boolean {
    if (!ts.isPropertyAccessExpression(callee)) return false;
    const receiver = unwrap(callee.expression);
    return ts.isCallExpression(receiver) && callee.name.text === "pipe";
  }

  /** What is handed to a call: effects are read, and a function that may run one is read in place. */
  private argument(argument: TypeScript.Expression) {
    const current = unwrap(argument);
    if (isFunctionNode(current)) this.within(() => this.readFunction(current));
    else this.expression(current);
  }

  /** The T3 API: what draws a node, a group, or nothing. False for a call the reading goes through. */
  private api(api: string, call: TypeScript.CallExpression): boolean {
    const [first, second, third] = call.arguments;
    const line = calleeLine(this.scope, unwrap(call.expression));
    const stepKind = STEP_KINDS[api];
    if (stepKind !== undefined) {
      const named = first === undefined ? {} : namingOf(this.scope, first);
      const label =
        named.name ?? named.pattern ?? (first === undefined ? api : written(this.scope, first));
      this.node({
        kind: stepKind.kind,
        label,
        line,
        naming: named,
        ...(stepKind.try === undefined ? {} : { try: true }),
        ...(stepKind.kind === "invoke" && second !== undefined
          ? { invokes: this.invoked(second) }
          : {}),
      });
      return true;
    }
    if (api === "stop" || api === "skip") {
      const named = first === undefined ? {} : namingOf(this.scope, first);
      const reason = named.name ?? (first === undefined ? api : written(this.scope, first));
      const id = this.node({ kind: api, label: reason, line, naming: named });
      if (id !== undefined) this.finals.add(id);
      this.ends = [];
      return true;
    }
    if (api === "within") {
      const pool =
        first === undefined
          ? "pool"
          : (namingOf(this.scope, first).name ?? written(this.scope, first));
      this.group({ kind: "pool", label: pool, line, parallel: false }, () => {
        this.node({ kind: "queue", label: `queue ${pool}`, line, pool });
        if (third !== undefined) this.effect(third, true);
      });
      return true;
    }
    return api === "title" || api === "tags" || api === "subject" || api === "workflow";
  }

  /** The workflow an `invoke` starts: its name when the file writes the definition out. */
  private invoked(expression: TypeScript.Expression): string {
    const current = unwrap(expression);
    const bound = ts.isIdentifier(current) ? this.scope.declared.get(current.text) : undefined;
    if (bound !== undefined && !ts.isFunctionDeclaration(bound)) {
      const call = unwrap(bound);
      if (ts.isCallExpression(call) && apiNameOf(this.scope, call.expression) === "workflow") {
        const [name] = call.arguments;
        if (name !== undefined) {
          const named = namingOf(this.scope, name);
          return named.name ?? named.pattern ?? written(this.scope, name);
        }
      }
    }
    return written(this.scope, current);
  }

  /** `Effect.gen`, `Effect.all`, `Effect.forEach` and `list.map`: effects drawn as the shape they give. */
  private combinator(call: TypeScript.CallExpression, callee: TypeScript.Expression): boolean {
    if (isEffectBuilder(callee)) {
      for (const argument of call.arguments) {
        const fn = functionOf(this.scope, argument);
        if (fn !== undefined) this.within(() => this.readFunction(fn));
      }
      return true;
    }
    const [root, member] = (written(this.scope, callee).split(".") as [string, string?]) ?? [];
    if (root === "Effect" && member === "forEach") return this.forEach(call, callee);
    if (root === "Effect" && member === "all") return this.all(call, callee);
    if (ts.isPropertyAccessExpression(callee) && REPEATING.has(callee.name.text)) {
      const [first] = call.arguments;
      if (first !== undefined && isFunctionNode(unwrap(first))) {
        this.expression(callee.expression);
        this.repeating(callee, call, false);
        return true;
      }
    }
    return false;
  }

  /** The function a call repeats, drawn as one round inside a repeat group. */
  private repeating(label: TypeScript.Node, call: TypeScript.CallExpression, parallel: boolean) {
    const fn = call.arguments
      .map((argument) => unwrap(argument))
      .find((argument) => ts.isArrowFunction(argument) || ts.isFunctionExpression(argument));
    if (fn === undefined) return;
    this.group(
      {
        kind: "repeat",
        label: written(this.scope, label),
        line: lineOf(this.scope, call),
        parallel,
      },
      () => this.within(() => this.readFunction(fn)),
    );
  }

  private forEach(call: TypeScript.CallExpression, callee: TypeScript.Expression): boolean {
    const [list, , options] = call.arguments;
    if (list !== undefined) this.expression(list);
    this.repeating(callee, call, this.concurrent(options));
    return true;
  }

  /** `Effect.all([…])`: drawn side by side only when it is told to run its effects at once. */
  private all(call: TypeScript.CallExpression, callee: TypeScript.Expression): boolean {
    const [effects, options] = call.arguments;
    if (effects === undefined) return true;
    const parallel = this.concurrent(options);
    const list = unwrap(effects);
    if (ts.isCallExpression(list)) {
      const mapped = unwrap(list.expression);
      if (ts.isPropertyAccessExpression(mapped) && REPEATING.has(mapped.name.text)) {
        this.expression(mapped.expression);
        this.repeating(mapped, list, parallel);
        return true;
      }
    }
    const items = ts.isArrayLiteralExpression(list)
      ? list.elements
      : ts.isObjectLiteralExpression(list)
        ? list.properties.flatMap((property) =>
            ts.isPropertyAssignment(property) ? [property.initializer] : [],
          )
        : undefined;
    if (items === undefined) {
      this.expression(list);
      return true;
    }
    if (!parallel) {
      for (const item of items) this.effect(item, true);
      return true;
    }
    this.sideBySide(items, written(this.scope, callee), lineOf(this.scope, call));
    return true;
  }

  private sideBySide(items: ReadonlyArray<TypeScript.Expression>, label: string, line: number) {
    const before = this.ends;
    const after: Array<End> = [];
    this.group({ kind: "parallel", label, line, parallel: false }, () => {
      for (const item of items) {
        this.ends = before.map((end) => ({ ...end, from: end.from, kind: "parallel" }));
        const start = this.nodes.length;
        this.effect(item, true);
        if (this.nodes.length > start) after.push(...this.ends);
      }
    });
    this.ends = after.length === 0 ? before : after;
  }

  /** Whether `{ concurrency }` lets more than one run at a time. */
  private concurrent(options: TypeScript.Expression | undefined): boolean {
    const object = options === undefined ? undefined : unwrap(options);
    if (object === undefined || !ts.isObjectLiteralExpression(object)) return false;
    const value = valueOf(propertyOf(object, "concurrency"));
    if (value === undefined) return false;
    const current = unwrap(value);
    if (ts.isStringLiteralLike(current)) return current.text === "unbounded";
    return (numberOf(this.scope, current) ?? 1) > 1;
  }
}

const compactly = (scope: FileScope, expression: TypeScript.Expression) =>
  written(scope, expression);

/** The body a workflow call hands in, as a function, or nothing when the file does not hold it. */
const bodyOf = (scope: FileScope, body: TypeScript.Expression | undefined) =>
  body === undefined ? undefined : functionOf(scope, body);

/** The `{ … }` a workflow call hands in as its options, or nothing when it is not written out. */
const optionsOf = (
  options: TypeScript.Expression | undefined,
): TypeScript.ObjectLiteralExpression | undefined => {
  const object = options === undefined ? undefined : unwrap(options);
  return object !== undefined && ts.isObjectLiteralExpression(object) ? object : undefined;
};

/** What starts a run, as the nodes of `flow`: each trigger the options list, or a person. */
const triggerEntries = (
  scope: FileScope,
  flow: FlowBuilder,
  options: TypeScript.ObjectLiteralExpression | undefined,
  line: number,
): Array<string> => {
  const triggers = options === undefined ? undefined : valueOf(propertyOf(options, "triggers"));
  const list = triggers === undefined ? undefined : unwrap(triggers);
  const listed = list !== undefined && ts.isArrayLiteralExpression(list) ? list.elements : [];
  const entries: Array<string> = [];
  for (const element of listed) {
    const trigger = triggerOf(scope, element);
    const where = lineOf(scope, element);
    if (trigger === undefined) {
      flow.gaps.push({
        message: "This trigger is not written out in the file, so it is shown as written.",
        line: where,
      });
    }
    const id = flow.node({
      kind: "trigger",
      label: trigger === undefined ? written(scope, element) : triggerText(trigger),
      line: where,
    });
    if (id !== undefined) entries.push(id);
    flow.ends = [];
  }
  if (listed.length === 0) {
    const id = flow.node({ kind: "trigger", label: "started by hand", line });
    if (id !== undefined) entries.push(id);
  }
  return entries;
};

/** The body's steps as the nodes of `flow`, or one opaque node when the file does not hold it. */
const bodyNodes = (
  scope: FileScope,
  flow: FlowBuilder,
  bodyArgument: TypeScript.Expression | undefined,
  line: number,
) => {
  const body = bodyOf(scope, bodyArgument);
  if (body !== undefined) {
    flow.readBody(body);
    return;
  }
  const label = bodyArgument === undefined ? "body" : compactly(scope, bodyArgument);
  flow.node({ kind: "opaque", label, line });
  flow.gaps.push({ message: "The body is not in this file, so its steps are not shown.", line });
  flow.finals.add(flow.ends[0]?.from ?? "");
  flow.finals.delete("");
};

/** `onEnd` runs however the run ends, so every way it can end leads to it. */
const cleanupNode = (
  scope: FileScope,
  flow: FlowBuilder,
  options: TypeScript.ObjectLiteralExpression | undefined,
) => {
  const cleanup = options === undefined ? undefined : propertyOf(options, "onEnd");
  if (cleanup === undefined) return;
  flow.ends = [...flow.finals].map((from) => ({ from, kind: "sequence" }));
  flow.node({
    kind: "step",
    label: "onEnd",
    line: lineOf(scope, cleanup),
    naming: { name: "onEnd" },
    cleanup: true,
  });
};

const graphOf = (scope: FileScope, call: TypeScript.CallExpression): ReadGraph => {
  const [nameArgument, optionsArgument, bodyArgument] = call.arguments;
  const line = calleeLine(scope, unwrap(call.expression));
  const named: Naming = nameArgument === undefined ? {} : namingOf(scope, nameArgument);
  const workflow =
    named.name ??
    named.pattern ??
    (nameArgument === undefined ? "workflow" : compactly(scope, nameArgument));
  const options = optionsOf(optionsArgument);
  const versionValue = options === undefined ? undefined : valueOf(propertyOf(options, "version"));
  const version = versionValue === undefined ? null : (numberOf(scope, versionValue) ?? null);
  const flow = new FlowBuilder(scope);

  const entries = triggerEntries(scope, flow, options, line);
  flow.ends = entries.map((from) => ({ from, kind: "sequence" }));

  // A workflow with a concurrency limit queues for a place in a pool named after it.
  if (options !== undefined && propertyOf(options, "concurrency") !== undefined) {
    flow.node({ kind: "queue", label: `queue ${workflow}`, line, pool: workflow });
  }

  bodyNodes(scope, flow, bodyArgument, line);
  cleanupNode(scope, flow, options);

  const { nodes, edges, groups, gaps } = flow;
  return { line, graph: { workflow, version, entries, nodes, edges, groups, gaps } };
};

const syntaxProblems = (scope: FileScope): ReadonlyArray<WorkflowDefinitionProblem> => {
  // The parser keeps what it could not read here, which the public API has no name for.
  const parsed: TypeScript.SourceFile & {
    readonly parseDiagnostics?: ReadonlyArray<TypeScript.DiagnosticWithLocation>;
  } = scope.file;
  return (parsed.parseDiagnostics ?? []).map((diagnostic) => ({
    message: ts.flattenDiagnosticMessageText(diagnostic.messageText, " "),
    line: scope.file.getLineAndCharacterOfPosition(diagnostic.start).line + 1,
  }));
};

/**
 * One graph for each `T3.workflow(...)` call in `source`, in the order they are written, and
 * what is wrong with the source. The source is parsed and never run.
 */
export const readWorkflowGraphs = (source: string): WorkflowGraphReading => {
  const file = ts.createSourceFile(
    "workflow.ts",
    source,
    ts.ScriptTarget.Latest,
    true,
    ts.ScriptKind.TS,
  );
  const scope = scopeOf(file);
  const graphs: Array<ReadGraph> = [];
  const visit = (node: TypeScript.Node): void => {
    if (ts.isCallExpression(node) && apiNameOf(scope, node.expression) === "workflow") {
      graphs.push(graphOf(scope, node));
    }
    ts.forEachChild(node, visit);
  };
  visit(file);
  return { graphs, problems: syntaxProblems(scope) };
};

/** A registered workflow, and the line of the `T3.workflow(...)` call that registered it when known. */
export interface RegisteredWorkflow {
  readonly name: string;
  readonly version: number;
  readonly line?: number;
}

/**
 * The graph of `target`, one of the workflows its file registered in order: the one read at the
 * line it was registered from, else the one that spells its name and version out, else the one
 * in the same place in the file's order. It carries the registered `name` and `version`.
 */
export const graphFor = (
  reading: WorkflowGraphReading,
  registered: ReadonlyArray<RegisteredWorkflow>,
  target: RegisteredWorkflow,
): WorkflowGraph | undefined => {
  const { graphs } = reading;
  const byLine =
    target.line === undefined ? undefined : graphs.find((read) => read.line === target.line);
  const spelled = graphs.filter(
    (read) => read.graph.workflow === target.name && read.graph.version === target.version,
  );
  const index = registered.findIndex(
    (known) => known.name === target.name && known.version === target.version,
  );
  const byOrder = graphs.length === registered.length ? graphs[index] : undefined;
  const found = byLine ?? (spelled.length === 1 ? spelled[0] : undefined) ?? byOrder;
  return found === undefined
    ? undefined
    : { ...found.graph, workflow: target.name, version: target.version };
};
