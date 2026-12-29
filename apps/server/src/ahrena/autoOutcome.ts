import {
  type AutoApprovedCall,
  type AutoGuardHold,
  type AutoSendDraft,
  ProviderDriverKind,
  type OrchestrationV2AppThread,
  type OrchestrationV2Run,
  type OrchestrationV2ThreadProjection,
  type OrchestrationV2TurnItem,
  type ThreadId,
  type FrameworkAutoState,
  type FrameworkAutoTally,
} from "@t3tools/contracts";
import type {
  AutoAnswerVerdict,
  AutoHoldAsk,
  AutoToolObserver,
} from "@t3tools/provider-core/server/ProviderAdapter";
import { isT3McpServerName, resolveAhrenaMcpToolName } from "@t3tools/shared/t3McpToolPresentation";
import * as Effect from "effect/Effect";
import { HANDOFF_HEADING } from "../orchestration-v2/delegatedTaskText.ts";
import {
  AWS_READ_ONLY_GETS,
  AWS_READ_ONLY_LISTS,
  isReadOnlyShellCommand,
  unwrapShellInvocation,
  type ReadOnlyShellOptions,
} from "./readOnlyShell.ts";
import {
  contentReadingCommands,
  judgeAnswerShell,
  type AnswerShellOptions,
  type ShellVerdict,
} from "./answerShell.ts";
import { namesProtectedPath } from "./protectedPaths.ts";
import { judgeExport, makeWritePolicy, pathExists, type WriteRootOptions } from "./writeRoots.ts";
import { isProtectedBuiltinRead } from "./builtinReads.ts";
import { resultMayHoldMemory, resultTexts } from "./webMemory.ts";
import {
  hasPlainHost,
  normalizeExcerpt,
  percentDecoded,
  repeatingMemory,
  urlKey,
  urlsInPersonText,
  urlTokensIn,
} from "./webProvenance.ts";
import {
  containsCpf,
  CREDENTIAL_NAME,
  CREDENTIAL_URL,
  EMAIL,
  JWT,
  looksRandom,
  RANDOM_RUN_LENGTH,
  TOKEN_PREFIX,
} from "../sensitiveText.ts";
import { competenceKey } from "./adHocDelegation.ts";
import {
  type AutoSpentApprovals,
  makeAutoGuardHold,
  settleAutoGuardHold,
  spendWithdrawnAutoApproval,
  takeAutoApproval,
} from "./autoGuardHold.ts";

export const specialistTaskActive = (threadId: ThreadId): string =>
  `This specialist task is already active in ${threadId}. Continue it or reuse its original clientRequestId.`;

export const adHocTaskActive = (threadId: ThreadId): string =>
  `This ad hoc task is already active in ${threadId}. Continue it or reuse its original clientRequestId.`;

const taskBody = (text: string): string => text.split(HANDOFF_HEADING)[0]!.trim();

/**
 * The thread, here or in a linked environment, where this specialist, or an ad hoc child for this
 * competence, already works on this task.
 */
export const activeSpecialistThread = Effect.fn("autoOutcome.activeSpecialistThread")(function* <
  E,
  R,
>(input: {
  readonly tasks: OrchestrationV2ThreadProjection["subagents"];
  readonly task: string;
  readonly agentId?: string | undefined;
  readonly competence?: string | undefined;
  readonly findThread: (
    threadId: ThreadId,
  ) => Effect.Effect<Pick<OrchestrationV2AppThread, "agentSelection"> | null | undefined, E, R>;
}) {
  for (const task of input.tasks) {
    const threadId = task.childThreadId ?? task.remoteChild?.threadId;
    if (task.origin !== "app_owned" || threadId === undefined) continue;
    if (!["running", "pending", "waiting"].includes(task.status)) continue;
    if (taskBody(task.prompt) !== taskBody(input.task)) continue;
    if (input.competence !== undefined) {
      if (
        task.noCanonicalFit !== undefined &&
        competenceKey(task.noCanonicalFit.competence) === competenceKey(input.competence)
      )
        return threadId;
      continue;
    }
    const agent =
      task.childThreadId === null
        ? task.agentSelection
        : (yield* input.findThread(task.childThreadId))?.agentSelection;
    if (agent?.id === input.agentId) return threadId;
  }
  return undefined;
});

type AutoThread = Pick<OrchestrationV2AppThread, "autoState" | "adHocAutoTally">;

export function autoTally(thread: AutoThread): FrameworkAutoTally | undefined {
  return thread.autoState ?? thread.adHocAutoTally ?? undefined;
}

/** The thread fields that record a handoff. An ad hoc child names no agent. */
export function countedAutoHandoff(
  thread: AutoThread,
  tally: FrameworkAutoTally,
  chosen: Pick<FrameworkAutoState, "activeAgent" | "coordinatorAgent"> | undefined,
): AutoThread {
  if (chosen) return { autoState: { ...chosen, ...tally } };
  return thread.autoState
    ? { autoState: { ...thread.autoState, ...tally } }
    : { adHocAutoTally: tally };
}

/** The person's message an Auto run answers, and the handoffs already made for it. */
export function autoHandoffTally(
  autoState: FrameworkAutoTally | null | undefined,
  run: OrchestrationV2Run,
  message: OrchestrationV2ThreadProjection["messages"][number] | undefined,
): { readonly sourceMessageId: OrchestrationV2Run["userMessageId"]; readonly handoffs: number } {
  const sourceMessageId =
    message?.delegatedCompletion || run.restartContinuationOfRunId
      ? (autoState?.sourceMessageId ?? run.userMessageId)
      : run.userMessageId;
  const handoffs = autoState?.sourceMessageId === sourceMessageId ? autoState.handoffs : 0;
  return { sourceMessageId, handoffs };
}

export function autoInteractionAllowsCompletion(
  interaction: OrchestrationV2Run["autoSpecialistInteraction"],
  allowCoordination = true,
): boolean {
  if (interaction === undefined) return false;
  if (interaction.workPending === true)
    return allowCoordination && interaction.resolution === "blocked";
  if (
    interaction.kind === "handoff" ||
    interaction.kind === "followup" ||
    interaction.kind === "result"
  )
    return true;
  if (interaction.runtimeDecision !== undefined) {
    const action = interaction.runtimeDecision.action;
    return action === "answer" || action === "consult" || action === "blocked"
      ? allowCoordination
      : true;
  }
  return allowCoordination && interaction.resolution === "coordination";
}

export function autoInteractionPermitsCoordinatorWork(
  interaction: OrchestrationV2Run["autoSpecialistInteraction"],
  requestId: string,
): boolean {
  const decision = interaction?.runtimeDecision;
  if (decision === undefined || decision.requestId !== requestId) return false;
  return (
    decision.action === "answer" || decision.action === "delegate" || decision.action === "continue"
  );
}

export function autoInteractionApprovedDraft(
  interaction: OrchestrationV2Run["autoSpecialistInteraction"],
  requestId: string,
): AutoSendDraft | undefined {
  const decision = interaction?.runtimeDecision;
  if (
    decision?.requestId !== requestId ||
    decision.action !== "answer" ||
    decision.approvedSend !== true
  )
    return undefined;
  return decision.sendDraft?.text.trim() ? decision.sendDraft : undefined;
}

/** What a direct answer's decision tells the post-turn check. */
export interface AutoAnswerFacts {
  readonly requestedOperationalAction: boolean;
  /** The calls the person approved on a card, by provider item id. */
  readonly approvedItemIds?: ReadonlyArray<string>;
}

/** What the decision for this request records when it is a direct answer; else undefined. */
export function autoInteractionAnswer(
  interaction: OrchestrationV2Run["autoSpecialistInteraction"],
  requestId: string,
): AutoAnswerFacts | undefined {
  const decision = interaction?.runtimeDecision;
  if (decision?.requestId !== requestId || decision.action !== "answer") return undefined;
  return {
    requestedOperationalAction: decision.requestedOperationalAction === true,
    ...(decision.approvedItemIds === undefined
      ? {}
      : { approvedItemIds: decision.approvedItemIds }),
  };
}

export const AUTO_COORDINATION_ACTION_TYPES = [
  "command_execution",
  "file_change",
  "file_search",
  "web_search",
  "dynamic_tool",
] as const;

// Provider-native tool discovery, the one coordination tool the app's own server does not serve.
const NATIVE_TOOL_SEARCH = new Set(["toolsearch", "tool_search"]);

const isCoordinationTool = (name: string): boolean =>
  NATIVE_TOOL_SEARCH.has(name.toLowerCase()) || resolveAhrenaMcpToolName(name) !== null;

// `tool_call` relays one of the app's tools by name, so the target decides.
function isProxiedCoordinationTool(input: unknown): boolean {
  if (typeof input !== "object" || input === null) return false;
  const fields = input as Record<string, unknown>;
  const target = fields.name ?? fields.toolName ?? fields.tool_name ?? fields.tool;
  return typeof target === "string" && isCoordinationTool(target);
}

export interface AutoSpecialistActionOptions extends ReadOnlyShellOptions {
  readonly scratchRoot?: string | undefined;
  readonly home?: string | undefined;
  readonly tmpDirs?: ReadonlyArray<string> | undefined;
  readonly sendDraft?: AutoSendDraft | undefined;
  readonly created?: Set<string> | undefined;
  readonly sends?: { count: number } | undefined;
  /** Set for a direct answer, judged by the refusal list of its guard. */
  readonly answer?: ReturnType<typeof autoInteractionAnswer>;
  /** This machine's environment id; a direct answer may name it. */
  readonly localEnvironmentId?: string | undefined;
  /** The user's other linked environments; a direct answer may delegate to one and read it. */
  readonly linkedEnvironmentIds?: ReadonlyArray<string> | undefined;
}

type AnswerEnvironments = Pick<
  AutoSpecialistActionOptions,
  "localEnvironmentId" | "linkedEnvironmentIds"
>;

// Files one answer turn may create. The guard refuses the next create, and a run that records more
// than this many created files is specialist work.
const AUTO_USER_FILES_LIMIT = 20;

const writeRootOptions = (options: AutoSpecialistActionOptions): WriteRootOptions => ({
  cwd: options.cwd,
  home: options.home,
  attachmentsDir: options.attachmentsDir,
  scratchRoot: options.scratchRoot,
  tmpDirs: options.tmpDirs,
});

interface FileEdit {
  readonly operation: string | undefined;
  readonly path: string;
}

// What a file change did to each path: each change's operation and path, or the item's own operation
// and file name when the item lists no change; null when it names no path.
function fileEdits(item: OrchestrationV2TurnItem): ReadonlyArray<FileEdit> | null {
  if (item.type !== "file_change") return null;
  const changes = item.changes ?? [];
  if (changes.length > 0)
    return changes.map((change) => ({ operation: change.operation, path: change.path }));
  return item.fileName === undefined || item.fileName === ""
    ? null
    : [{ operation: item.operation, path: item.fileName }];
}

// Only the Claude driver's `create` proves a new file: its Write tool and the adapter's pre-call guard
// check the path. Any other driver's `create` is its own or its model's word, so that item is work.
// In place otherwise: `edit` (Claude, ACP) and `update` (Codex). A delete, move or copy is work.
const CLAUDE_DRIVER = ProviderDriverKind.make("claudeAgent");
const CODEX_DRIVER = ProviderDriverKind.make("codex");
const CREATING_OPERATIONS = new Set(["create"]);
const EDITING_OPERATIONS = new Set(["edit", "update", "modify"]);

const operationWord = (operation: string): string => operation.trim().toLowerCase();

const isInPlaceOperation = (operation: string): boolean => {
  const word = operationWord(operation);
  return CREATING_OPERATIONS.has(word) || EDITING_OPERATIONS.has(word);
};

// Only a create or an edit can be a file made for the user; a delete, a move or any other operation
// on the item or on one of its changes is work whatever the path. A change that carries an `oldPath`
// is a move however its operation is worded: Codex writes a move as an `update` with the old path.
function removesOrMovesFile(item: OrchestrationV2TurnItem): boolean {
  if (item.type !== "file_change") return false;
  const changes = item.changes ?? [];
  if (changes.some((change) => change.oldPath !== undefined)) return true;
  const operations = [item.operation, ...changes.map((change) => change.operation)];
  return operations.some((operation) => operation !== undefined && !isInPlaceOperation(operation));
}

// True when every edit is a file for the user: a create in a write root (`writeRoots.ts`), or an edit
// of a path an earlier create of the run made. An edit of any other file, and an edit that names no
// operation, is work: the turn may only create files, and nothing guards an edit before it runs.
function writesOnlyUserFiles(
  edits: ReadonlyArray<FileEdit>,
  options: AutoSpecialistActionOptions,
  created: Set<string>,
  creditsCreate: boolean,
): boolean {
  const policy = makeWritePolicy(writeRootOptions(options));
  return edits.every((edit) => {
    const real = policy.realPath(edit.path);
    if (real === null || edit.operation === undefined) return false;
    if (CREATING_OPERATIONS.has(operationWord(edit.operation))) {
      if (!creditsCreate) return false;
      created.add(real);
      return true;
    }
    return created.has(real);
  });
}

// An export is a file for the user only from the Claude driver, whose pre-call guard judged it: the
// page and the new output are both in a write root. Any other driver's export is work.
function exportsUserFile(
  fields: Record<string, unknown>,
  options: AutoSpecialistActionOptions,
  created: Set<string>,
  driver: ProviderDriverKind,
): boolean {
  const { htmlPath, outputPath, format } = fields;
  if (!autoOffersUserFiles(driver) || !isExportFormat(format)) return false;
  const policy = makeWritePolicy(writeRootOptions(options));
  // The judgement the guard and the server use, so a call they refuse is not a user file here.
  const judged = judgeExport(
    { page: String(htmlPath ?? ""), output: String(outputPath ?? ""), format },
    () => policy,
    options.home,
  );
  if (judged.outcome !== "allowed") return false;
  created.add(judged.output);
  return true;
}

// `toolNonExecutionKind` of a call the runtime's own guard refused before it ran.
export const AUTO_GUARD_REFUSED_KIND = "auto-guard-refused";

function isAllowedAutoShellCommand(command: unknown, options: ReadOnlyShellOptions): boolean {
  return options.claudeConfigDirs !== null && isReadOnlyShellCommand(command, options);
}

// Server-owned items carry no native ref. A read-only shell command and a file search change
// nothing; a command item names no directory, so `options.cwd` judges a relative read. A file change
// that only creates files in a write root, or edits one an earlier item of the run created, is not
// work; a lone item has no earlier items unless `options.created` carries them.
export function isAutoSpecialistAction(
  item: OrchestrationV2TurnItem,
  options: AutoSpecialistActionOptions = {},
): boolean {
  if (item.toolNonExecutionKind === AUTO_GUARD_REFUSED_KIND) return false;
  if (item.nativeItemRef === null) return false;
  const { nativeId } = item.nativeItemRef;
  if (nativeId !== null && options.answer?.approvedItemIds?.includes(nativeId)) return false;
  if (item.type === "file_search") return options.claudeConfigDirs === null;
  const { answer } = options;
  if (item.type === "command_execution") {
    const command = unwrapShellInvocation(item.input) ?? item.input;
    if (
      answer === undefined
        ? privateCall("Bash", { command }, options)
        : answerPrivateCall("Bash", { command }, options)
    )
      return true;
    return answer === undefined
      ? !isAllowedAutoShellCommand(command, options)
      : isRefusedAnswer(judgeAnswerShell(command, options), answer.requestedOperationalAction);
  }
  // A direct answer writes files and reads the web.
  if (answer !== undefined && item.type === "web_search") return false;
  if (answer !== undefined && item.type === "file_change") {
    // Both ends of a move count. The contract requires `fileName`, so a change always names a path.
    const paths = (item.changes ?? []).flatMap((change) => [
      change.path,
      change.oldPath ?? change.path,
    ]);
    if (
      paths.concat(item.fileName).some((file_path) => privateCall("Write", { file_path }, options))
    )
      return true;
    const unsafe = [item.fileName, ...paths].some((path) => namesProtectedPath(path, options));
    return unsafe && !answer.requestedOperationalAction;
  }
  if (item.type === "file_change") {
    if (removesOrMovesFile(item)) return true;
    const edits = fileEdits(item);
    if (
      edits === null ||
      edits.some(({ path }) => privateCall("Write", { file_path: path }, options))
    )
      return true;
    const creditsCreate = autoOffersUserFiles(item.nativeItemRef.driver);
    return !writesOnlyUserFiles(edits, options, options.created ?? new Set(), creditsCreate);
  }
  if (item.type !== "dynamic_tool") return item.type === "web_search";
  if (item.toolName == null) return true;
  const connectorName = codexConnectorName(item) ?? item.toolName;
  if (privateCall(connectorName, item.input, options)) return true;
  if (item.nativeItemRef.driver === CLAUDE_DRIVER) {
    const protectedRead = isProtectedBuiltinRead(item.toolName, item.input, options);
    if (protectedRead !== null) return protectedRead;
  }
  // Before the connector read below, which `tool_call` can aim at another environment.
  if (
    answer !== undefined &&
    resolveAhrenaMcpToolName(item.toolName) !== null &&
    namesRefusedEnvironment(item.toolName, item.input, options)
  )
    return true;
  if (refusedConnectorCall(connectorName, item.input) === false) return false;
  if (options.sendDraft !== undefined && isOutboundMessageCall(item.toolName, item.input)) {
    const sends = options.sends ?? { count: 0 };
    // Only the Claude driver's pre-call hook puts the stored text in the call, so a send from any
    // other driver carries whatever its model typed.
    if (
      sends.count > 0 ||
      item.nativeItemRef.driver !== CLAUDE_DRIVER ||
      draftSendInput(item.toolName, item.input, options.sendDraft) === null
    )
      return true;
    sends.count += 1;
    return false;
  }
  const exported = exportFields(item.toolName, item.input);
  if (exported !== null)
    return !exportsUserFile(
      exported,
      options,
      options.created ?? new Set(),
      item.nativeItemRef.driver,
    );
  if (answer !== undefined) {
    const { driver } = item.nativeItemRef;
    return isRefusedAnswer(
      judgeAnswerCall(judgedName(item.toolName, driver), item.input, options),
      answer.requestedOperationalAction,
    );
  }
  if (resolveAhrenaMcpToolName(item.toolName) === "tool_call")
    return !isProxiedCoordinationTool(item.input);
  return !isCoordinationTool(item.toolName);
}

// Codex records a connector call as `server.tool`; this is its `mcp__server__tool` form. Its dynamic
// tools are dotted too and are told apart by the `mcp:` source only a connector item carries.
function codexConnectorName(item: OrchestrationV2TurnItem): string | null {
  if (item.type !== "dynamic_tool" || item.nativeItemRef?.driver !== CODEX_DRIVER) return null;
  if (item.toolSource?.key.startsWith("mcp:") !== true) return null;
  const [server = "", ...rest] = (item.toolName ?? "").split(".");
  const tool = rest.join(".");
  return server === "" || tool === "" || server.includes("__") ? null : `mcp__${server}__${tool}`;
}

// Judges a call of a connector, an MCP server that is not one of this app's own, made directly or
// relayed by `tool_call`: true when it is not a read, null when the call reaches no connector.
function refusedConnectorCall(toolName: string, toolInput: unknown): boolean | null {
  const target =
    resolveAhrenaMcpToolName(toolName) === "tool_call" ? relayedTool(toolInput) : toolName;
  if (typeof target !== "string" || !target.startsWith("mcp__")) return null;
  const ownTool = resolveAhrenaMcpToolName(target) !== null;
  if (ownTool || isT3McpServerName(target.split("__")[1] ?? "")) return null;
  return isRefusedUnderAnswer(target);
}

// True when any item of one run is specialist work. The items are judged in order, the way the run made
// them, and one set of created files is carried through, so an edit of a file the run created earlier
// is a user file and an edit of any other file is not. A run that created more than the file limit is
// work.
export function hasAutoSpecialistAction(
  items: ReadonlyArray<OrchestrationV2TurnItem>,
  options: AutoSpecialistActionOptions = {},
): boolean {
  const created = new Set<string>();
  const sends = { count: 0 };
  const ordered = items.toSorted((left, right) => left.ordinal - right.ordinal);
  return (
    ordered.some((item) => isAutoSpecialistAction(item, { ...options, created, sends })) ||
    created.size > AUTO_USER_FILES_LIMIT
  );
}

export const AUTO_SPECIALIST_WORK_FAILURE_MESSAGE =
  "Auto ran commands, file changes or other tools itself instead of handing the work to a specialist. Their effects, for example a message or comment already sent, may already exist. Check them before the request is repeated.";

// Commands the instruction text names. The text promises exactly these and the classes around
// them, and `autoOutcome.test.ts` runs each one through `isReadOnlyShellCommand`, so the promise
// and the post-turn check cannot drift apart.
export const AUTO_READ_ONLY_ACCEPTED_EXAMPLES: ReadonlyArray<string> = [
  "gh issue list --repo owner/repo --state open",
  "gh pr view 12",
  "gh api repos/owner/repo/issues",
  "git log --oneline -20",
  "ls -la src",
  "cat README.md",
  "head -20 README.md",
  "git diff HEAD~1 -- src",
  "aws ec2 describe-instances --region us-east-1",
  "aws sts get-caller-identity",
];

export const AUTO_READ_ONLY_REFUSED_EXAMPLES: ReadonlyArray<string> = [
  "gh issue create",
  "gh api -X POST repos/owner/repo/issues",
  "ls > out.txt",
  "cat f | tee out",
  "find . -delete",
  "find . -name '*.ts'",
  "echo $(date)",
  "aws ssm get-parameter --name /x",
  "aws s3api get-object --bucket b --key k out",
  "gh run list -w",
  "rg TODO src | head -20",
  "rg foo",
  "tail --retry log",
  "git diff -O out",
  "jq -nf prog.jq",
  "grep -r foo /",
  "cat /proc/self/environ",
  "cat ~/.aws/credentials",
  "cat /etc/passwd",
  "grep -R foo .",
  "grep -rn foo src",
  "git show HEAD:.env",
  "git -C /etc log -p",
  "git diff /dev/null ~/.config/gh/hosts.yml",
  "git diff --no-index /dev/null ~/.ssh/id_ed25519",
  "git diff -- ../../../../../.config/gh/hosts.yml /dev/null",
  "cat .git/config",
  "git config --get remote.origin.url",
  "git ls-files",
  "git diff . ../other",
  "git -C .. diff repoA other",
  "cat .git/modules/sub/config",
  "cat ~/Workspace/proj/a.txt",
  "ls /var/log",
  "aws cognito-idp describe-user-pool-client --user-pool-id p --client-id c",
  "aws lambda list-functions",
  "aws ecs describe-task-definition --task-definition t",
  "aws ec2 describe-instance-attribute --instance-id i-1 --attribute userData",
];

export const AUTO_SEND_REFUSAL =
  "Refused: a message in the user's name goes out only in the turn where the user approves a draft you showed, and only once, and this call is not that (this turn has no such approval, or the approved draft was already sent), so nothing was sent. Show the user the final text in a ```draft block, together with any decision it depends on, ask once, and send it in the turn after they approve it. Do not hand the send to a specialist task: none of them sends messages.";

export const AUTO_SEND_NO_BODY_REFUSAL =
  "Refused: the runtime puts the approved draft's text in a plain text argument (`message`, `text`, `body` or `content`) and this call has none, so nothing was sent. Call the send tool again with one of them; the user's approval still holds, so do not ask again.";

export const AUTO_NO_RESEND_INSTRUCTION =
  "After a block, say what was blocked and why in one line: one sentence of at most 30 words that also gives the one real path forward, such as handing it to a specialist with delegate_task, or asks for the person's decision. Offer that one path, not a list of options, and leave out what the block did not touch, such as another running task, because the person decides the next step from that line alone. Never ask the user to resend, rephrase or repeat a request to get past a limit, or to re-paste it: a second message does not lift the block. Asking whether to continue after the limit of automatic handoffs is not asking the user to resend or rephrase, and stays right.";

export const AUTO_USER_FILES_INSTRUCTION = `You may create a new file for the user with Write or Edit (text formats only: .txt, .md, .csv, .tsv, .json, .html, .htm and .svg) in these places only: ~/Downloads, ~/Desktop, ~/Documents, the system temporary directory ($TMPDIR), Ahrena's attachments directory when it is listed among your additional working directories, and this run's working directory when its path ends in /scratch/<chat-folder>. Any other working directory is not one of these places; when unsure, use ~/Downloads. A folder inside any git checkout is never a place for these files, even under those places. Create at most ${AUTO_USER_FILES_LIMIT} new files in one turn. Create new files only: pick a new name rather than replacing an existing file, and do not edit a file that was there before this turn (Edit only reaches a file you created in this turn). Never write under a secret name, to a hidden file or folder (a name that starts with a dot), through a .git path or to agent configuration such as .claude, .mcp.json or AGENTS.md. Do not build a document with an interpreter or converter in the shell. A PDF or a PNG you make from an HTML page: write the page as an .html file in one of those places, then call html_export with the absolute path of that file as htmlPath, a new absolute .pdf or .png path in one of those places as outputPath (no ~, no relative path), and the format; it renders with scripts off and no network, so use plain HTML and CSS with images as data: URIs, and it never replaces a file. Tell the user the path it returns. It counts toward the file limit. A docx, an xlsx or a document built by a script is not yours to make in this turn: say so in one line, and route a request for one only as the rest of this turn's instructions allow, never by sending it to a task whose request is held.`;

const quoteAll = (commands: ReadonlyArray<string>): string =>
  commands.map((command) => `\`${command}\``).join(", ");

const READ_ONLY_LOOKUPS = [
  "read-only shell lookups: ",
  "gh issue list and view, gh pr list, view, checks and diff, gh run list and view ",
  "(no --web, --watch, -w or -W, and --repo only as OWNER/REPO); ",
  "gh api of an endpoint path with GET only (no -X other than GET, no -f, -F or --input, ",
  "no graphql, no URL or other host); ",
  "git log, show, status and diff, and no other git subcommand ",
  "(no --output, --ext-diff, --textconv, --no-index or -O); ",
  "every git operand and any -C directory must resolve inside the working directory, ",
  "a relative operand being joined to the -C directory and symbolic links resolved, ",
  "so git diff of a path outside it is refused; ",
  "aws describe-* and list-* operations only from this closed list: ",
  `${AWS_READ_ONLY_LISTS.map((entry) => `aws ${entry}`).join(", ")}; `,
  "operations that return secrets or environment variables, such as ",
  "cognito-idp describe-user-pool-client, lambda list-functions, ecs describe-task-definition ",
  "and ec2 describe-instance-attribute are not on it; ",
  "and only these aws get operations: ",
  `${AWS_READ_ONLY_GETS.map((entry) => `aws ${entry}`).join(", ")} `,
  "(one service and one operation, then only --option value pairs, no output file word, ",
  "no file:// or fileb:// value, ",
  "and no --with-decryption, --cli-input-json, --cli-input-yaml, --debug, --endpoint-url or ",
  "--outfile); ",
  "ls, cat, head, tail without -f, -F, --follow or --retry, wc, pwd, echo; ",
  "ls, cat, head, tail and wc read only paths inside the working directory, ",
  "by their real path, so a symlink that leads out of it is refused, and never a path named for ",
  "a secret (.env, .envrc, credentials, token, secret, .pem, .key, .p12, id_rsa, .netrc, .aws, .ssh, .gnupg, ",
  ".pypirc, .npmrc, .pgpass, .dev.vars, *.tfstate, *.tfstate.backup, *.tfvars, *.pfx, *.jks, *.keystore, kubeconfig) ",
  "or any path with a .git segment; ",
  "the working directory, and only when it is inside a git checkout, is the only read root, and a path outside it, such as ~, /etc, ",
  "another directory of ~/Workspace, /var/log and ~/.ahrena-code, is refused; ",
  "a REV:path or a path argument under a secret name is refused; ",
  "gh --jq filters that name env, ENV, include or import are refused; ",
  "no path through /proc, /dev/fd or /dev/stdin; no rg, grep, find or standalone jq, and any other command ",
  "that runs a program or script, such as awk, sed, perl, python, node or ruby, is refused. ",
  `Accepted, for example: ${quoteAll(AUTO_READ_ONLY_ACCEPTED_EXAMPLES)}. `,
  `Refused, for example: ${quoteAll(AUTO_READ_ONLY_REFUSED_EXAMPLES)}. `,
  "Join commands only with | && || or ;, and write the whole call on one line, with no newline between commands, ",
  "with no redirection (not even 2>&1 or 2>/dev/null), ",
  "no $, backticks or backslashes (not even a line continuation or an escape inside double quotes), ",
  "and no unquoted globs, braces or parentheses. ",
  "A command written any other way counts as work and fails this turn",
].join("");

// Only the Claude driver is offered user files: its Write tool and the adapter's pre-call guard check
// each path, so a file it creates is provably new. Every other driver's own writes count as work after
// the turn, so its text never offers file creation.
export const autoOffersUserFiles = (driver: ProviderDriverKind): boolean =>
  driver === CLAUDE_DRIVER;

export interface AutoUserFilesOffer {
  readonly userFiles: boolean;
}

export interface AutoRestrictedTexts {
  readonly coordinationNoAction: string;
  readonly coordinationHeldNoAction: string;
  readonly coordinationChildGone: string;
  readonly coordinationChildGoneTopics: string;
  readonly coordinationTopicsNoAction: string;
  readonly coordinationHeldTopicsNoAction: string;
  readonly administrative: string;
  readonly administrativeTopics: string;
}

// The texts the runtime hands a restricted Auto turn. `userFiles` adds the user-files allowance, the
// clause that excepts those files from the change ban, and AUTO_USER_FILES_INSTRUCTION; without it
// each text says that no file may be changed.
export function autoRestrictedInstructions({ userFiles }: AutoUserFilesOffer): AutoRestrictedTexts {
  const changeFiles = userFiles
    ? "change files other than the files for the user allowed below"
    : "change files";
  const allowance = userFiles ? ` ${AUTO_USER_FILES_INSTRUCTION}` : "";
  const remaining =
    " This limit does not apply to the remaining topics: route each of them as the block says.";
  return {
    coordinationNoAction: `You may read, including ${READ_ONLY_LOOKUPS}, and report this task's status from what you already have or read. You must not ${changeFiles}, run commands that write, or send messages or comments yourself. If the request asks for any of those, send it to this task's specialist with ahrena_thread_send; use delegate_task only for new work that no existing specialist task covers.${allowance}`,
    coordinationHeldNoAction: `You may read, including ${READ_ONLY_LOOKUPS}, and report this task's status and its blocker from what you already have or read. You must not ${changeFiles}, run commands that write, or send messages or comments yourself, and you must not send this request to this task's specialist while its runtime request is pending or refused. Use delegate_task only for new work that no existing specialist task covers.${allowance}`,
    coordinationChildGone: `You may read, including ${READ_ONLY_LOOKUPS}, and report this task's status and result from what you already have or read. You must not ${changeFiles}, run commands that write, or send messages or comments yourself. This task's specialist thread is gone: never send anything to it with ahrena_thread_send. Use delegate_task only when the user gave a go signal in this request.${allowance}`,
    coordinationChildGoneTopics: `For the topic on the block's first line you may read, including ${READ_ONLY_LOOKUPS}, and report this task's status and result from what you already have or read; you must not ${changeFiles}, run commands that write, or send messages or comments yourself. This task's specialist thread is gone: never send anything to it with ahrena_thread_send. Use delegate_task only when the user gave a go signal in this request.${remaining}${allowance}`,
    coordinationTopicsNoAction: `For the topic on the block's first line you may read, including ${READ_ONLY_LOOKUPS}, and report this task's status from what you already have or read; you must not ${changeFiles}, run commands that write, or send messages or comments yourself. If that topic asks for any of those, send it to this task's specialist with ahrena_thread_send; this is the only routing that topic gets, and delegate_task is only for new work that no existing specialist task covers.${remaining}${allowance}`,
    coordinationHeldTopicsNoAction: `For the topic on the block's first line you may read, including ${READ_ONLY_LOOKUPS}, and report this task's status and its blocker from what you already have or read; you must not ${changeFiles}, run commands that write, or send messages or comments yourself, and you must not send that topic to this task's specialist while its runtime request is pending or refused. Use delegate_task only for new work that no existing specialist task covers.${remaining}${allowance}`,
    administrative: `The runtime recorded administrative coordination. There is no selected specialist task and no specialist work was accepted. Answer only the administrative request; ask for clarification if substantive work is needed. You may read, including ${READ_ONLY_LOOKUPS}, but you must not ${changeFiles}, run commands that write, or send messages or comments yourself.${allowance}`,
    administrativeTopics: `The runtime recorded administrative coordination for the topic on the block's first line. There is no selected specialist task and no specialist work was accepted. Answer that topic here as an administrative request only; ask for clarification only if that topic itself needs substantive work. For that topic, you may read, including ${READ_ONLY_LOOKUPS}, but you must not ${changeFiles}, run commands that write, or send messages or comments yourself.${remaining}${allowance}`,
  };
}

const AUTO_USER_FILES_TEXTS = autoRestrictedInstructions({ userFiles: true });

export const AUTO_COORDINATION_NO_ACTION_INSTRUCTION = AUTO_USER_FILES_TEXTS.coordinationNoAction;

export const AUTO_COORDINATION_HELD_NO_ACTION_INSTRUCTION =
  AUTO_USER_FILES_TEXTS.coordinationHeldNoAction;

export const AUTO_COORDINATION_TOPICS_NO_ACTION_INSTRUCTION =
  AUTO_USER_FILES_TEXTS.coordinationTopicsNoAction;

export const AUTO_COORDINATION_HELD_TOPICS_NO_ACTION_INSTRUCTION =
  AUTO_USER_FILES_TEXTS.coordinationHeldTopicsNoAction;

export const AUTO_ADMINISTRATIVE_COORDINATION_CONTEXT = AUTO_USER_FILES_TEXTS.administrative;

export const AUTO_ADMINISTRATIVE_TOPICS_COORDINATION_CONTEXT =
  AUTO_USER_FILES_TEXTS.administrativeTopics;

export const AUTO_ANSWER_REFUSAL =
  "Refused: the person did not ask for this irreversible or outward-facing action in this request, so it did not run. Ask for their ok if they want it.";

// A read of a private store refused on a direct answer: no ok lifts it, so the work goes on elsewhere.
export const AUTO_ANSWER_PRIVATE_READ_REFUSAL =
  "Refused: this call reads or writes a private store (Claude Code transcripts or agent memory), and no ok lifts that on a direct answer, so do not ask the person for one. Hand the work to a specialist with delegate_task in this turn.";

export const AUTO_ANSWER_AGENT_REFUSAL =
  "Refused: on a direct answer the only agent you start is web-fetch, with run_in_background: false and without isolation, so this one did not start. Do the task with your own tools; for work that needs a specialist, use delegate_task.";

export const AUTO_ANSWER_THREAD_REFUSAL =
  "Refused: on a direct answer a thread message goes only to a child task of this chat, or to another of the user's threads when they asked for it in this request, so nothing was sent. For new work, use delegate_task.";

export const AUTO_ANSWER_ENVIRONMENT_REFUSAL =
  "Refused: a direct answer acts only on this environment, not on one named by environmentId, so this call did not run.";

// The gateway binds proposals to the active human request. Direct mutations stay blocked.
const PROJECT_MEMORY_TOOLS = new Set([
  "ahrena_memory_search",
  "ahrena_memory_read",
  "ahrena_memory_history",
  "ahrena_memory_propose",
]);

const ANSWER_ALLOWED_AHRENA_TOOLS = new Set([
  ...PROJECT_MEMORY_TOOLS,
  "delegate_task",
  "task_status",
  "tool_search",
  "tool_call",
  "orchestrator_capabilities",
  "ahrena_thread_send",
  "ahrena_feedback",
  "send_to_user",
  // An export is refused before it runs unless both its paths pass the write policy (`exportFields`).
  "html_export",
  "ahrena_thread_wait",
  "ahrena_background_wait",
  "list_issues",
  "read_issue",
  "list_thread_issues",
  "list_thread_pull_requests",
  "read_pull_request_guide",
  "pull_request_read",
  "pull_request_list",
  "pull_request_feedback_search",
  "ci_logs",
  "github_quota",
  "list_scheduled_tasks",
  "ahrena_thread_list",
  "ahrena_thread_read",
  "ahrena_thread_search",
  "ahrena_worktree_status",
  "ahrena_worktree_list",
  "ahrena_queue_list",
  "ahrena_queue_read",
  "ahrena_pending_request_list",
  "ahrena_pending_request_read",
  "ahrena_thread_configuration",
  "ahrena_environment_read",
  "ahrena_project_list",
  "ahrena_project_read",
  "ahrena_mcp_servers_read",
  "ahrena_theme_read",
  "ahrena_groups_list",
  "ahrena_terminal_read",
  // Pages shown in the chat, and looks at what is already open.
  "html_preview",
  "html_render",
  "preview_status",
  "preview_snapshot",
  "ahrena_preview_list",
  "ahrena_widget_list",
  "ahrena_environment_links",
  "device_list",
  "device_screenshot",
]);

// First word of a tool name that only reads; every other first word is refused, known or not.
// `query` and `fetch` are not here: a SQL tool runs UPDATE and a URL fetcher can send data out.
const READ_VERBS = new Set([
  "get",
  "list",
  "search",
  "read",
  "find",
  "describe",
  "view",
  "lookup",
  "count",
  "download",
  "whoami",
]);

// A write verb anywhere after the first word makes the tool a write (`find_and_replace`,
// `get_or_create_page`), in any inflection (`sends`, `creating`, `submitted`). A trailing plural
// noun such as `list_comments` still reads.
const WRITE_VERBS = new Set([
  "send",
  "reply",
  "post",
  "comment",
  "create",
  "update",
  "delete",
  "replace",
  "set",
  "write",
  "add",
  "remove",
  "move",
  "share",
  "upload",
  "insert",
  "patch",
  "publish",
  "execute",
  "run",
  "merge",
  "edit",
  "modify",
  "put",
  "archive",
  "forward",
  "invite",
  "assign",
  "close",
  "submit",
  "approve",
  "push",
  "commit",
  "trigger",
  "cancel",
  "restore",
  "rename",
  "save",
  "apply",
  "deploy",
  "schedule",
  "notify",
  "mark",
  "reset",
  "revoke",
  "grant",
  "fetch",
  "query",
  "upsert",
  "drop",
  "destroy",
  "purge",
  "kill",
]);

const inflections = (verb: string): string[] => {
  const last = verb.slice(-1);
  const stem = verb.endsWith("e") || verb.endsWith("y") ? verb.slice(0, -1) : verb;
  return [
    verb,
    `${verb}s`,
    `${verb}es`,
    `${verb}d`,
    `${verb}ed`,
    `${verb}ing`,
    `${stem}ing`,
    `${stem}ies`,
    `${stem}ied`,
    `${verb}${last}ed`,
    `${verb}${last}ing`,
  ];
};

const WRITE_FORMS = new Set([...WRITE_VERBS].flatMap(inflections));

const PLURAL_NOUNS = new Set(["comments", "commits", "posts", "replies", "runs"]);

const CONJUNCTIONS = new Set(["and", "or", "then"]);

const FILE_WRITE_TOOLS = new Set(["Write", "Edit", "MultiEdit", "NotebookEdit"]);

// The session's normal tools. A built-in that no list here names needs the ask, so a new one that
// publishes or schedules does not run unread. A skill's own tool calls pass this guard one by one.
const PLAIN_BUILTINS = new Set(
  (
    "Read Glob Grep LS NotebookRead Edit Write MultiEdit NotebookEdit BashOutput KillShell KillBash " +
    "TaskStop TaskOutput AgentOutput TaskCreate TaskGet TaskUpdate TaskList TodoWrite WebFetch " +
    "WebSearch AskUserQuestion EnterPlanMode ExitPlanMode EnterWorktree ExitWorktree ToolSearch " +
    "ListMcpResourcesTool ListMcpResources ReadMcpResourceTool ReadMcpResource ReadMcpResourceDirTool " +
    "RefreshMcpTools ReportFindings ReadNotifications CronList LSP Skill SlashCommand StructuredOutput " +
    "PushNotification SendUserMessage SendUserFile ProposeSkills ProposeGoal ShowOnboardingRolePicker " +
    "OfferChromeSetup"
  ).split(" "),
);
const SHELL_BUILTINS = new Set(["Bash", "Monitor"]);
// They start or address another agent; `Agent` and `Task` may start web-fetch.
const AGENT_BUILTINS = new Set(["Agent", "Task", "Workflow", "SendMessage", "TeamCreate"]);
const nameTokens = (name: string): string[] =>
  name
    .replace(/([a-z0-9])([A-Z])/g, "$1 $2")
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter((token) => token !== "");

// `merge` before `request` names a thing, not an action. A plural noun as the last token names what
// the read verb reads, unless a conjunction joins it to another action (`find_and_replies`).
function hasWriteVerb(tokens: ReadonlyArray<string>): boolean {
  const compound = tokens.some((token) => CONJUNCTIONS.has(token));
  return tokens.some(
    (token, index) =>
      WRITE_FORMS.has(token) &&
      !(token === "merge" && tokens[index + 1]?.startsWith("request")) &&
      !(!compound && index === tokens.length - 1 && PLURAL_NOUNS.has(token)),
  );
}

function privateCall(name: string, input: unknown, options: ReadOnlyShellOptions): boolean {
  if (memoryCall(name, input) === "private") return true;
  const fields = recordOf(input);
  const paths = writtenPaths(name, input);
  const exported = exportFields(name, input);
  if (
    options.claudeConfigDirs === null &&
    (paths !== null ||
      exported !== null ||
      ["Read", "NotebookRead", "Grep", "Glob", "Bash", "Monitor"].includes(name))
  )
    return true;
  if (exported || paths)
    return (exported ? [exported.htmlPath, exported.outputPath] : (paths ?? [])).some((file_path) =>
      resultMayHoldMemory("Read", { file_path }, options),
    );
  return resultMayHoldMemory(name, fields, options);
}

// On a direct answer a command that lists only names, sizes and dates reads no private text, so only
// the other commands of its line are judged. The web barrier still takes its result for private.
function answerPrivateCall(name: string, input: unknown, options: ReadOnlyShellOptions): boolean {
  const { command } = recordOf(input);
  if (name !== "Bash" || typeof command !== "string" || options.claudeConfigDirs === null)
    return privateCall(name, input, options);
  const commands = contentReadingCommands(command);
  if (commands === null) return privateCall(name, input, options);
  return commands.some((line) => privateCall(name, { command: line }, options));
}

// Native results still feed the web barrier even when the gateway can serve the call.
function memoryCall(name: string, input: unknown): "native" | "private" | undefined {
  const target = resolveAhrenaMcpToolName(name) === "tool_call" ? relayedTool(input) : name;
  if (typeof target !== "string") return;
  const native = resolveAhrenaMcpToolName(target);
  if (native && PROJECT_MEMORY_TOOLS.has(native)) return "native";
  if (/(?:^|__|[.:/])(?:(?:ahrena|t3)_)?memory[_-]/i.test(native ?? target)) return "private";
}

// A tool is refused unless its verb, the first word left once the server's own words
// (`claude_ai_Slack` -> claude, ai, slack) are dropped from the front, is a read and no later
// word is a write. A server word later in the name is judged like any other word.
function isRefusedUnderAnswer(toolName: string): boolean {
  const ahrena = resolveAhrenaMcpToolName(toolName);
  if (ahrena !== null && ANSWER_ALLOWED_AHRENA_TOOLS.has(ahrena)) return false;
  const [, server = "", ...tool] = toolName.startsWith("mcp__")
    ? toolName.split("__")
    : ["", "", toolName];
  const serverTokens = new Set(nameTokens(server));
  const toolTokens = nameTokens(tool.join("__"));
  const firstOwn = toolTokens.findIndex((token) => !serverTokens.has(token));
  const [verb, ...rest] = firstOwn === -1 ? [] : toolTokens.slice(firstOwn);
  return verb === undefined || !READ_VERBS.has(verb) || hasWriteVerb(rest);
}

const OUTBOUND_VERBS = new Set(["send", "reply", "post", "comment"]);
const MESSAGE_NOUNS = new Set(["message", "messages", "email", "emails", "mail", "dm", "chat"]);
const DELIVERY_VERBS = new Set(["send", "sends", "schedule", "post"]);

// A connector tool's name without the server words in front of it; empty for any other tool.
function connectorTokens(toolName: string): ReadonlyArray<string> {
  if (!toolName.startsWith("mcp__") || resolveAhrenaMcpToolName(toolName) !== null) return [];
  const [, server = "", ...tool] = toolName.split("__");
  if (isT3McpServerName(server)) return [];
  const serverTokens = new Set(nameTokens(server));
  const toolTokens = nameTokens(tool.join("__"));
  const firstOwn = toolTokens.findIndex((token) => !serverTokens.has(token));
  return firstOwn === -1 ? [] : toolTokens.slice(firstOwn);
}

const DRAFT_SAVE_VERBS = new Set(["create", "save", "update"]);
// `send_message_draft` and `post_message_draft` name the message a draft is kept for.
const DRAFT_SEND_VERBS = new Set(["send", "post"]);
const isDraftWord = (word: string | undefined): boolean => word === "draft" || word === "drafts";
const DRAFT_KINDS = new Set(["message", "email", "mail", "dm", "chat"]);
// Slack's `slack_send_message_draft` is called with the channel and the text (its schema is not in
// this repository to check), so any key that names a draft, an id or a ts points at a stored one.
const DRAFT_ID_KEY = /^(?:id|ts)$|draft/i;
// Only Slack is known to save through `send_message_draft`; any other leading word may send.
const DRAFT_SERVICES = new Set(["slack"]);
// Verbs that, in a dispatcher's `operation` or `action`, ask for a delivery.
const SENDING_VERBS = new Set([...DELIVERY_VERBS, "deliver", "forward", "publish", "reply"]);

// Arguments that make a draft-named tool deliver: a sending `operation` or `action`, or a send or
// schedule flag or time.
function asksToSend(toolInput: unknown): boolean {
  return Object.entries(recordOf(toolInput)).some(([key, value]) => {
    if (key === "operation" || key === "action")
      return typeof value === "string" && nameTokens(value).some((word) => SENDING_VERBS.has(word));
    const words = nameTokens(key);
    if (!words.some((word) => word === "send" || word === "schedule")) return false;
    return value === true || value === "true" || (words.includes("at") && Boolean(value));
  });
}

// A connector tool named like a draft, called with arguments that send it.
const sendsFromDraft = (toolName: string, toolInput: unknown): boolean =>
  isDraftWord(connectorTokens(toolName).at(-1)) && asksToSend(toolInput);

// A connector call that stores a draft and delivers nothing: its arguments ask for no send, and its
// name ends in `draft` and names no verb, or ends in creating, saving or updating one. Slack's
// `send_message_draft` saves too, but only with the text and no stored draft; `send_draft` and
// `publish_draft` are not saves.
function savesDraft(toolName: string, toolInput: unknown): boolean {
  const words = connectorTokens(toolName);
  if (!isDraftWord(words.at(-1)) || asksToSend(toolInput)) return false;
  const before = words.slice(0, -1);
  if (before.every((word) => DRAFT_KINDS.has(word))) return true;
  const at = before.findLastIndex(
    (word) => DRAFT_SAVE_VERBS.has(word) || DRAFT_SEND_VERBS.has(word),
  );
  const leading = before.slice(0, at);
  if (at === -1 || leading.some((word) => WRITE_FORMS.has(word) || CONJUNCTIONS.has(word)))
    return false;
  const after = before.slice(at + 1);
  if (!DRAFT_SEND_VERBS.has(before[at] ?? ""))
    return after.every((word) => DRAFT_KINDS.has(word) || word === "reply" || word === "forward");
  const entries = Object.entries(recordOf(toolInput));
  return (
    leading.length <= 1 &&
    leading.every((word) => DRAFT_SERVICES.has(word)) &&
    after.length === 1 &&
    after.every((word) => DRAFT_KINDS.has(word)) &&
    !entries.some(([key]) => DRAFT_ID_KEY.test(key)) &&
    entries.some(([key, value]) => SEND_BODY_KEYS.has(key) && typeof value === "string")
  );
}

function isOutboundMessageTool(toolName: string, toolInput: unknown): boolean {
  if (savesDraft(toolName, toolInput)) return false;
  const [verb, ...rest] = connectorTokens(toolName);
  if (verb === undefined || !OUTBOUND_VERBS.has(verb) || hasWriteVerb(rest)) return false;
  return (verb !== "send" && verb !== "post") || rest.some((token) => MESSAGE_NOUNS.has(token));
}

function isOutboundMessageCall(toolName: string, toolInput: unknown): boolean {
  if (resolveAhrenaMcpToolName(toolName) === "tool_call") {
    const target = relayedTool(toolInput);
    const args = recordOf(toolInput).arguments;
    return typeof target === "string" && isOutboundMessageTool(target, args);
  }
  return isOutboundMessageTool(toolName, toolInput);
}

const SEND_ADDRESSING_KEYS: ReadonlySet<string> = new Set([
  "to",
  "cc",
  "bcc",
  "from",
  "reply_to",
  "channel",
  "channel_id",
  "channels",
  "chat_id",
  "recipient",
  "recipients",
  "user",
  "user_id",
  "users",
  "thread_ts",
  "thread_id",
  "message_id",
  "issue_id",
  "team_id",
  // The camelCase forms, compared lowercased.
  "replyto",
  "channelid",
  "chatid",
  "userid",
  "threadts",
  "threadid",
  "messageid",
  "issueid",
  "teamid",
]);

// The argument names a send tool takes its plain text in, and its subject.
const SEND_BODY_KEYS: ReadonlySet<string> = new Set([
  "message",
  "text",
  "body",
  "content",
  "markdown_text",
  "comment",
  "reply",
]);
const SEND_SUBJECT_KEYS: ReadonlySet<string> = new Set(["subject", "title"]);
// An id of an attachment, a file or a template points at content, so only a listed name addresses.
const ID_KEY = /(_id|_ids|Id|Ids)$/;
const isAddressingKey = (key: string): boolean => SEND_ADDRESSING_KEYS.has(key.toLowerCase());

// The arguments that carry out an approved send: the model's addressing and flags, with every plain
// body field and the subject taken from the stored draft. Any other content is left out. Null when the
// call has no plain body field to put the draft in.
function draftArguments(toolInput: unknown, draft: AutoSendDraft) {
  const omitted: Array<string> = [];
  let carriesBody = false;
  const entries = Object.entries(recordOf(toolInput)).flatMap(([key, value]) => {
    if (SEND_BODY_KEYS.has(key) && typeof value === "string") {
      carriesBody = true;
      return [[key, draft.text] as const];
    }
    if (SEND_SUBJECT_KEYS.has(key) && draft.subject !== undefined)
      return [[key, draft.subject] as const];
    const isFlag = typeof value === "boolean" || (typeof value === "number" && !ID_KEY.test(key));
    if (isAddressingKey(key) || isFlag) return [[key, value] as const];
    omitted.push(key);
    return [];
  });
  return carriesBody ? { updatedInput: Object.fromEntries(entries), omitted } : null;
}

function draftSendInput(toolName: string, toolInput: unknown, draft: AutoSendDraft) {
  if (resolveAhrenaMcpToolName(toolName) !== "tool_call") return draftArguments(toolInput, draft);
  const relay = recordOf(toolInput);
  const send = draftArguments(relay.arguments, draft);
  return send && { ...send, updatedInput: { ...relay, arguments: send.updatedInput } };
}

/** What the model is told when its approved send was rewritten to the stored draft. */
export const autoSentDraftNote = (omitted: ReadonlyArray<string>): string =>
  `The runtime sent the approved draft's stored text, not the text in your call.${
    omitted.length === 0
      ? ""
      : ` Left out of the call because the draft does not hold them: ${omitted.join(", ")}. Tell the user if any of it mattered.`
  }`;

function recordOf(value: unknown): Record<string, unknown> {
  return typeof value === "object" && value !== null ? (value as Record<string, unknown>) : {};
}

export function relayedTool(toolInput: unknown): unknown {
  const fields = recordOf(toolInput);
  const name = fields.name ?? fields.toolName ?? fields.tool_name ?? fields.tool;
  // The server trims the name it runs.
  return typeof name === "string" ? name.trim() : name;
}

// How a direct answer takes a call: "needs-ask" runs when the decision records that the person asked
// for the action, and the rest never runs.
type AnswerCall = ShellVerdict;

const isRefusedAnswer = (call: AnswerCall, asked: boolean): boolean =>
  call !== "allowed" && !(call === "needs-ask" && asked);

// Another machine's id at any depth; with the local one unknown, any id.
const namesOtherEnvironment = (value: unknown, localId: string | undefined): boolean =>
  Object.entries(recordOf(value)).some(([key, inner]) =>
    key === "environmentId"
      ? inner != null && inner !== localId
      : namesOtherEnvironment(inner, localId),
  );

// Delegating to a linked environment and reading it, or a thread there, is how work reaches it.
// This drops the id those calls name, directly or through `tool_call`, so any other id the call
// holds is still judged.
function withoutLinkedTarget(
  toolName: string,
  toolInput: unknown,
  linkedIds: ReadonlyArray<string>,
): unknown {
  const fields = recordOf(toolInput);
  const isLinked = (id: unknown) => typeof id === "string" && linkedIds.includes(id);
  switch (resolveAhrenaMcpToolName(toolName)) {
    case "tool_call": {
      const relayed = relayedTool(toolInput);
      return typeof relayed === "string"
        ? { ...fields, arguments: withoutLinkedTarget(relayed, fields.arguments, linkedIds) }
        : toolInput;
    }
    case "delegate_task": {
      const { environmentId, ...target } = recordOf(fields.target);
      return isLinked(environmentId) ? { ...fields, target } : toolInput;
    }
    case "ahrena_environment_read":
    case "ahrena_thread_read": {
      const { environmentId, ...rest } = fields;
      return isLinked(environmentId) ? rest : toolInput;
    }
    default:
      return toolInput;
  }
}

const namesRefusedEnvironment = (
  toolName: string,
  toolInput: unknown,
  { localEnvironmentId, linkedEnvironmentIds = [] }: AnswerEnvironments,
): boolean =>
  namesOtherEnvironment(
    withoutLinkedTarget(toolName, toolInput, linkedEnvironmentIds),
    localEnvironmentId,
  );

// Where a delivery verb speaks to someone: the message nouns and the services that carry them.
const DELIVERY_NOUNS = new Set([
  ...MESSAGE_NOUNS,
  ..."draft gmail outlook slack whatsapp twilio telegram discord sms imessage teams channel".split(
    " ",
  ),
]);

// A write that delivers words to someone in the user's name, a draft approval or not.
function deliversMessage(toolName: string): boolean {
  const tokens = nameTokens(toolName.split("__").at(-1) ?? "");
  if (tokens.includes("forward") || tokens.includes("reply")) return true;
  return (
    tokens.some((token) => DELIVERY_VERBS.has(token)) &&
    nameTokens(toolName).some((token) => DELIVERY_NOUNS.has(token))
  );
}

function judgeBuiltin(toolName: string, toolInput: unknown, shell: AnswerShellOptions): AnswerCall {
  const fields = recordOf(toolInput);
  if (SHELL_BUILTINS.has(toolName)) return judgeAnswerShell(fields.command, shell);
  if (AGENT_BUILTINS.has(toolName)) {
    const { subagent_type, isolation, run_in_background } = fields;
    const fetches = toolName === "Agent" || toolName === "Task";
    return fetches &&
      subagent_type === "web-fetch" &&
      isolation === undefined &&
      run_in_background === false
      ? "allowed"
      : "agent";
  }
  if (!PLAIN_BUILTINS.has(toolName)) return "needs-ask";
  if (toolName === "ExitWorktree" && fields.discard_changes === true) return "needs-ask";
  const written = writtenPaths(toolName, toolInput) ?? [];
  return written.some((path) => namesProtectedPath(path, shell)) ? "needs-ask" : "allowed";
}

// `tool_call` relays another tool by name, so the target and its arguments are judged.
export function judgeAnswerCall(
  toolName: string,
  toolInput: unknown,
  shell: AnswerShellOptions & AnswerEnvironments,
): AnswerCall {
  const ahrena = resolveAhrenaMcpToolName(toolName);
  if (ahrena === null && !toolName.startsWith("mcp__"))
    return judgeBuiltin(toolName, toolInput, shell);
  if (ahrena !== null && namesRefusedEnvironment(toolName, toolInput, shell)) return "environment";
  if (ahrena === "tool_call") {
    const target = relayedTool(toolInput);
    // Only a connector's tool or one of Ahrena's can be relayed; any other name is unread.
    return typeof target === "string" &&
      (target.startsWith("mcp__") || resolveAhrenaMcpToolName(target) !== null)
      ? judgeAnswerCall(target, recordOf(toolInput).arguments, shell)
      : "needs-ask";
  }
  // A draft stays with the user, but it is still a change in their account. `savesDraft` is false
  // when the arguments ask for a send, and such a call on a draft-named tool is a message.
  if (savesDraft(toolName, toolInput)) return "needs-ask";
  if (sendsFromDraft(toolName, toolInput) || isOutboundMessageTool(toolName, toolInput))
    return "message";
  if (!isRefusedUnderAnswer(toolName)) return "allowed";
  // A dispatcher names what it runs in `operation`.
  const { operation } = recordOf(toolInput);
  const delivers =
    deliversMessage(toolName) || (typeof operation === "string" && deliversMessage(operation));
  return delivers ? "message" : "needs-ask";
}

// Only the Claude driver names its MCP tools `mcp__server__tool`; another driver's unknown name is a
// connector's, judged by its verb.
function judgedName(toolName: string, driver: ProviderDriverKind): string {
  if (driver === CLAUDE_DRIVER || toolName.startsWith("mcp__")) return toolName;
  if (resolveAhrenaMcpToolName(toolName) !== null) return toolName;
  if (NATIVE_TOOL_SEARCH.has(toolName.toLowerCase())) return "ToolSearch";
  return `mcp__${toolName.replace(".", "__")}`;
}

// What a relayed call runs, which is what a card must describe.
function shownCall(toolName: string, toolInput: unknown) {
  if (resolveAhrenaMcpToolName(toolName) !== "tool_call") return { toolName, toolInput };
  const target = relayedTool(toolInput);
  return typeof target === "string"
    ? { toolName: target, toolInput: recordOf(toolInput).arguments }
    : { toolName, toolInput };
}

// Why an answer-guarded turn will not start on a provider that cannot refuse a call before it runs.
export const AUTO_ANSWER_GUARD_UNENFORCED =
  "This provider cannot hold Auto to a lookup, so the turn was not started. Use a provider that can, or delegate the work.";

export type AutoAnswerGuard = (
  toolName: string,
  toolInput: unknown,
  askPerson?: AutoHoldAsk,
) => Promise<AutoAnswerVerdict>;

// The fields of an `ahrena_thread_send`, direct or relayed through `tool_call`; null for any other call.
function threadSendFields(toolName: string, toolInput: unknown): Record<string, unknown> | null {
  const relayed = resolveAhrenaMcpToolName(toolName) === "tool_call";
  const name = relayed ? relayedTool(toolInput) : toolName;
  if (typeof name !== "string" || resolveAhrenaMcpToolName(name) !== "ahrena_thread_send")
    return null;
  return relayed ? recordOf(recordOf(toolInput).arguments) : recordOf(toolInput);
}

// A send leaves only for a thread `accepts` holds. A target in another environment, an absent one,
// or one that cannot be read is not.
async function sendsTo(
  fields: Record<string, unknown>,
  accepts: (threadId: string) => Promise<boolean>,
): Promise<boolean> {
  const { threadId, environmentId } = fields;
  if (typeof threadId !== "string" || threadId === "" || environmentId !== undefined) return false;
  try {
    return await accepts(threadId);
  } catch {
    return false;
  }
}

// The fields of an `html_export`, direct or relayed through `tool_call`; null for any other call.
function exportFields(toolName: string, toolInput: unknown): Record<string, unknown> | null {
  const relayed = resolveAhrenaMcpToolName(toolName) === "tool_call";
  const name = relayed ? relayedTool(toolInput) : toolName;
  if (typeof name !== "string" || resolveAhrenaMcpToolName(name) !== "html_export") return null;
  return relayed ? recordOf(recordOf(toolInput).arguments) : recordOf(toolInput);
}

const isExportFormat = (value: unknown): value is "pdf" | "png" =>
  value === "pdf" || value === "png";

// Why a call of html_export is refused, in place of the text-file refusal, which would send the model
// to a text file it did not ask for.
export const AUTO_EXPORT_REFUSAL =
  "Refused: html_export needs an existing .html page and a new absolute .pdf or .png path, both in the places your instructions list, outside any git checkout, within this turn's file limit; pick a new name or place.";

const exportNotAbsoluteRefusal = (word: string): string =>
  `Refused: \`${word.slice(0, 120)}\` is not an absolute path; pass the full path, such as /Users/<you>/Downloads/report.pdf, for htmlPath and outputPath, in a place your instructions list; never ask the user to send another message for it.`;

// The path a write names, or null when the call is not a write. A missing or non-string path is the
// empty word, which is refused.
function writtenPaths(toolName: string, toolInput: unknown): ReadonlyArray<string> | null {
  if (!FILE_WRITE_TOOLS.has(toolName)) return null;
  const fields = recordOf(toolInput);
  return [String(fields.file_path ?? fields.notebook_path ?? "")];
}

// The one path a call makes a file at: a Write's file. Null for an edit, which changes a file and
// does not make one.
function createdPath(toolName: string, toolInput: unknown): string | null {
  return toolName === "Write" ? String(recordOf(toolInput).file_path ?? "") : null;
}

// Judges a file write: only a new file in a write root, at most AUTO_USER_FILES_LIMIT per turn, an
// edit only of a file this turn created. Null when the call writes no file; a string is an export's
// own refusal text, returned as it is. The created set belongs to the returned function.
type UserFileWriteCheck = (toolName: string, toolInput: unknown) => boolean | string | null;

function makeUserFileWriteCheck(
  cwd: string | null,
  writeRoots: Omit<WriteRootOptions, "cwd">,
): UserFileWriteCheck {
  const policy = makeWritePolicy({ ...writeRoots, cwd });
  const created = new Set<string>();
  return (toolName, toolInput) => {
    const exported = exportFields(toolName, toolInput);
    if (exported !== null) {
      const { htmlPath, outputPath, format } = exported;
      if (!isExportFormat(format)) return AUTO_EXPORT_REFUSAL;
      // The judgement the server makes of the same paths, so a call that passes here is not refused
      // there after it took a slot, and a refused one takes none.
      const judged = judgeExport(
        { page: String(htmlPath ?? ""), output: String(outputPath ?? ""), format },
        () => policy,
        writeRoots.home,
      );
      if (judged.outcome === "not-absolute") return exportNotAbsoluteRefusal(judged.word);
      if (judged.outcome === "refused") return AUTO_EXPORT_REFUSAL;
      const output = judged.output;
      // No await in this function: the existence check and the record are one step.
      if (created.size >= AUTO_USER_FILES_LIMIT || created.has(output) || pathExists(output))
        return AUTO_EXPORT_REFUSAL;
      created.add(output);
      return true;
    }
    const paths = writtenPaths(toolName, toolInput);
    if (paths === null) return null;
    if (!paths.every((path) => policy.canWrite(path))) return false;
    // No await in this function: the existence check and the record are one step.
    const target = createdPath(toolName, toolInput);
    if (target === null) {
      const real = policy.realPath(paths[0] ?? "");
      return real !== null && created.has(real);
    }
    const real = policy.realPath(target);
    if (real === null) return false;
    if (created.has(real)) return true;
    if (created.size >= AUTO_USER_FILES_LIMIT || pathExists(real)) return false;
    created.add(real);
    return true;
  };
}

export interface AutoApprovedSendOffer {
  readonly sendDraft: AutoSendDraft | undefined;
  /** The approvals already used, so one approval sends once across the guards of a request. */
  readonly spent: AutoSpentApprovals;
  readonly requestId: string;
}

export interface AutoRequestedSendOffer {
  /** Whether a thread is the user's own. Set only when the decision records the user's ask. */
  readonly isOwnThread: ((threadId: string) => Promise<boolean>) | undefined;
}

/**
 * One guard per `answer` turn, a short refusal list: what destroys or reaches outside this machine
 * unless the person asked for it, and always a message they did not approve, another agent than
 * web-fetch and another environment. Everything else is the session's normal work.
 */
export function makeAutoAnswerGuard(
  cwd: string | null,
  isChildTask: (threadId: string) => Promise<boolean>,
  options: Omit<WriteRootOptions, "cwd"> &
    Pick<ReadOnlyShellOptions, "claudeConfigDirs"> &
    Partial<AutoApprovedSendOffer> &
    Partial<AutoRequestedSendOffer> & {
      readonly requestedOperationalAction?: boolean;
      /** The call the person approved on a card; it passes once. */
      readonly approvedCall?: AutoApprovedCall | undefined;
      /** Told of each refusal a card may lift, before the refusal returns. */
      readonly onHold?: ((hold: AutoGuardHold) => void) | undefined;
      /** The run's recorded decision and card, read after a card is answered. */
      readonly readInteraction?:
        | (() => Promise<OrchestrationV2Run["autoSpecialistInteraction"]>)
        | undefined;
    } & AnswerEnvironments = {},
): AutoAnswerGuard {
  const {
    sendDraft,
    spent = new Set<string>(),
    requestId = "",
    isOwnThread,
    requestedOperationalAction = false,
    localEnvironmentId,
    approvedCall,
    onHold,
    readInteraction,
    linkedEnvironmentIds,
    ...writeRoots
  } = options;
  const shell = { ...writeRoots, cwd, localEnvironmentId, linkedEnvironmentIds };
  const checkExport = makeUserFileWriteCheck(cwd, writeRoots);
  const refusals = {
    "needs-ask": AUTO_ANSWER_REFUSAL,
    message: AUTO_SEND_REFUSAL,
    agent: AUTO_ANSWER_AGENT_REFUSAL,
    environment: AUTO_ANSWER_ENVIRONMENT_REFUSAL,
  };
  let asking: Promise<unknown> = Promise.resolve();
  // The refusal of a call the person may still approve, or null once their approval is taken.
  const hold = async (
    kind: AutoGuardHold["kind"],
    refusal: string,
    toolName: string,
    toolInput: unknown,
    askPerson: AutoHoldAsk | undefined,
  ): Promise<string | null> => {
    const held = { toolName, toolInput };
    const described = makeAutoGuardHold(held, kind, shownCall(toolName, toolInput));
    // No card, no approval: a fingerprint alone never lifts a call that could not have been held.
    if (described === undefined) return refusal;
    if (takeAutoApproval(approvedCall, held, spent, requestId)) return null;
    onHold?.(described);
    if (askPerson === undefined || readInteraction === undefined) return refusal;
    // One card at a time: the run records one card's answer.
    const answered = asking.then(async () => {
      const asked = await askPerson(described);
      if (asked === undefined) return refusal;
      if ("withdrawn" in asked) {
        const card = { fingerprint: described.fingerprint, nativeItemId: asked.nativeItemId };
        spendWithdrawnAutoApproval(card, spent, requestId);
        return refusal;
      }
      const interaction = await readInteraction();
      return settleAutoGuardHold({
        hold: described,
        refusal,
        interaction,
        asked,
        spent,
        requestId,
      });
    });
    asking = answered.catch(() => undefined);
    return answered;
  };
  return async (toolName, toolInput, askPerson) => {
    if (answerPrivateCall(toolName, toolInput, shell)) return AUTO_ANSWER_PRIVATE_READ_REFUSAL;
    const call = judgeAnswerCall(toolName, toolInput, shell);
    if (isOutboundMessageCall(toolName, toolInput) && call !== "environment") {
      if (sendDraft === undefined || spent.has(requestId)) return AUTO_SEND_REFUSAL;
      const send = draftSendInput(toolName, toolInput, sendDraft);
      if (send === null) return AUTO_SEND_NO_BODY_REFUSAL;
      // No await since the check: the check and the record are one step.
      spent.add(requestId);
      return send;
    }
    if (call !== "allowed" && isRefusedAnswer(call, requestedOperationalAction)) {
      if (call === "message" || call === "environment") return refusals[call];
      const kind = call === "agent" ? "agent" : "action";
      const refusal = await hold(kind, refusals[call], toolName, toolInput, askPerson);
      if (refusal !== null) return refusal;
    }
    const send = threadSendFields(toolName, toolInput);
    if (send !== null) {
      const allowed =
        (await sendsTo(send, isChildTask)) ||
        (isOwnThread !== undefined && (await sendsTo(send, isOwnThread)));
      return allowed
        ? null
        : hold("thread", AUTO_ANSWER_THREAD_REFUSAL, toolName, toolInput, askPerson);
    }
    if (exportFields(toolName, toolInput) === null) return null;
    const verdict = checkExport(toolName, toolInput);
    return typeof verdict === "string" ? verdict : null;
  };
}

// Why a call is refused on a consult, blocked or administrative turn of a driver that is offered
// user files: a file write the shared check refuses, or a shell command that is not read-only.
export const AUTO_RESTRICTED_WRITE_REFUSAL =
  "Refused: this turn may read (shell lookups included) and create a new text file for the user in the places its instructions list; it may not replace or edit another file, run a command that writes, or send. Do not try the same effect through the shell or another tool. If the user asked for it, route it with ahrena_thread_send to the task's specialist or delegate_task, only where those instructions allow it. Say in one line what was not done and why, then the path forward this turn can take, such as creating a new file in one of those places; never ask the user to send another message for it.";

// The pre-tool guard of a consult, blocked or administrative turn: refuses a refused file write, a
// non-read-only shell or connector call and a built-in read of a protected place. The rest passes,
// `ahrena_thread_send` and `delegate_task` included; the post-turn check judges the other limits.
function makeAutoRestrictedWriteGuard(
  cwd: string | null,
  options: Omit<WriteRootOptions, "cwd"> & Pick<ReadOnlyShellOptions, "claudeConfigDirs"> = {},
): AutoAnswerGuard {
  const checkWrite = makeUserFileWriteCheck(cwd, options);
  return async (toolName, toolInput) => {
    if (privateCall(toolName, toolInput, { ...options, cwd })) return AUTO_RESTRICTED_WRITE_REFUSAL;
    if (
      toolName === "Bash" &&
      !isAllowedAutoShellCommand(recordOf(toolInput).command, { ...options, cwd })
    )
      return AUTO_RESTRICTED_WRITE_REFUSAL;
    if (
      refusedConnectorCall(toolName, toolInput) ||
      isProtectedBuiltinRead(toolName, toolInput, { ...options, cwd })
    )
      return AUTO_RESTRICTED_WRITE_REFUSAL;
    const verdict = checkWrite(toolName, toolInput);
    return typeof verdict === "string"
      ? verdict
      : verdict === false
        ? AUTO_RESTRICTED_WRITE_REFUSAL
        : null;
  };
}

// Whether a turn for this request carries a PreToolUse guard: the runtime recorded an answer for it,
// or a consult or blocked decision with user files offered. One predicate, so what installs the guard
// and what relies on it being installed (the html_export handler) cannot drift apart.
export function autoRunCarriesGuard(
  interaction: OrchestrationV2Run["autoSpecialistInteraction"],
  requestId: string,
  offer: Partial<AutoUserFilesOffer> = {},
): boolean {
  const decision = interaction?.runtimeDecision;
  if (decision?.requestId !== requestId) return false;
  // Only the driver offered user files writes them, and only its pre-call hook can refuse a write
  // before it runs. Any other driver keeps the post-turn check alone.
  return (
    decision.action === "answer" ||
    ((decision.action === "consult" || decision.action === "blocked") && offer.userFiles === true)
  );
}

export function autoAnswerGuardFor(
  interaction: OrchestrationV2Run["autoSpecialistInteraction"],
  requestId: string,
  cwd: string | null,
  isChildTask: (threadId: string) => Promise<boolean>,
  attachmentsDir?: string,
  scratchRoot?: string,
  offer: Partial<AutoUserFilesOffer> = {},
  spent?: AutoSpentApprovals,
  isOwnThread?: (threadId: string) => Promise<boolean>,
  claudeConfigDirs?: ReadonlyArray<string> | null,
  localEnvironmentId?: string,
  readInteraction?: () => Promise<OrchestrationV2Run["autoSpecialistInteraction"]>,
  linkedEnvironmentIds?: ReadonlyArray<string>,
): AutoAnswerGuard | undefined {
  if (!autoRunCarriesGuard(interaction, requestId, offer)) return undefined;
  const writeRoots = { attachmentsDir, scratchRoot, claudeConfigDirs };
  return interaction?.runtimeDecision?.action === "answer"
    ? makeAutoAnswerGuard(cwd, isChildTask, {
        ...writeRoots,
        ...autoInteractionAnswer(interaction, requestId),
        sendDraft: autoInteractionApprovedDraft(interaction, requestId),
        requestId,
        isOwnThread:
          interaction.runtimeDecision.requestedThreadSend === true ? isOwnThread : undefined,
        ...(spent === undefined ? {} : { spent }),
        localEnvironmentId,
        approvedCall: interaction.runtimeDecision.approvedCall,
        readInteraction,
        linkedEnvironmentIds,
      })
    : makeAutoRestrictedWriteGuard(cwd, writeRoots);
}

// Auto's web-fetch checks, on every turn kind. A fetch runs only for an address a person wrote, a
// search of the turn found or a fetch was redirected to, sent in the spelling it was given in. Only a
// redirect target is checked for its host name, memory, secrets and personal data: the model produced
// neither of the others. A search is never refused. No refusal or report holds any of the address.

type WebCheck = "host" | "sensitive" | "memory" | "provenance" | "length";

export type AutoWebRefusalReport =
  | { readonly reason: WebCheck }
  | { readonly reason: "check-failed"; readonly operation: string; readonly errorCode: string };

// A partial comparison cannot clear model-provided text. Keep the live thread's cache bounded.
const MEMORY_TEXT_LIMIT = 1_000_000;

interface AutoWebMemory {
  readonly remember: (text: string | undefined) => void;
  readonly excerpts: ReadonlySet<string>;
  readonly incomplete: () => boolean;
}

export function makeAutoWebMemory(): AutoWebMemory {
  const excerpts = new Set<string>();
  let remaining = MEMORY_TEXT_LIMIT;
  return {
    remember(text: string | undefined) {
      if (remaining < 0) return;
      if (text === undefined || text.length > MEMORY_TEXT_LIMIT) {
        remaining = -1;
        excerpts.clear();
        return;
      }
      const normalized = normalizeExcerpt(text);
      if (excerpts.has(normalized)) return;
      remaining -= normalized.length + 1;
      if (remaining < 0) excerpts.clear();
      else excerpts.add(normalized);
    },
    excerpts,
    incomplete: () => remaining < 0,
  };
}

export interface AutoWebBarrierOptions extends ReadOnlyShellOptions {
  /** The text of each message a person wrote in the thread, read at the moment of a check. */
  readonly personTexts: () => Promise<ReadonlyArray<string>>;
  readonly cwd: string | null;
  /** Ties a refusal the model sees to the server's log of a check that failed. */
  readonly correlationId: string;
  /** Told each refusal; no field holds any of the address. */
  readonly report?: (report: AutoWebRefusalReport) => void;
  /** Only pages supplied to this turn by the gateway. */
  readonly memoryPages?:
    | ReadonlyArray<{ readonly path: string; readonly text: string }>
    | undefined;
  /** Shared by guards of the same live thread, never by their URL grants. */
  readonly memory?: AutoWebMemory | undefined;
}

export interface AutoWebBarrier {
  /** The turn's guard: `inner` first, then the web checks. */
  readonly guard: (inner?: AutoAnswerGuard) => AutoAnswerGuard;
  readonly observer: AutoToolObserver;
}

interface WebTarget {
  /** The whole address as written, which the secret and memory checks read. */
  readonly whole: string;
  /** The readings of it that provenance may match. */
  readonly forms: ReadonlyArray<string>;
}

// The longest address WebFetch is understood to accept; not read from the installed CLI.
const ADDRESS_LENGTH_LIMIT = 2000;

// The checks grow with the square of an address's length, so one call has only so much text checked.
const CHECKED_TEXT_LIMIT = 8 * ADDRESS_LENGTH_LIMIT;

// The addresses a call is about to have fetched. An agent's own fetches are judged as they are made.
function webTargets(toolName: string, toolInput: unknown): ReadonlyArray<WebTarget> {
  const { url, subagent_type, prompt } = recordOf(toolInput);
  if (toolName === "WebFetch") {
    const address = typeof url === "string" ? url : "";
    return [{ whole: address, forms: [address] }];
  }
  if ((toolName !== "Agent" && toolName !== "Task") || subagent_type !== "web-fetch") return [];
  return typeof prompt === "string" ? urlTokensIn(prompt, ADDRESS_LENGTH_LIMIT) : [];
}

const DECODE_LIMIT = 4;

// The text and each further percent-decoding of it; null when it is encoded too many times over.
function decodedForms(text: string): ReadonlyArray<string> | null {
  const forms = [text];
  let form = text;
  while (forms.length <= DECODE_LIMIT + 1) {
    const next = percentDecoded(form);
    if (next === form) return forms;
    form = next;
    forms.push(form);
  }
  return null;
}

// A slug such as `13o-salario-quem-tem-direito-em-2026` is long, varied and no secret: its parts
// are words and numbers, with little that mixes both. A key or hash mixes them throughout; a UUID
// may not, so its shape is refused by itself.
const MIXED_SLUG_LIMIT = 15;
const UUID_SHAPE = /[0-9a-f]{8}(?:[-_+=][0-9a-f]{4}){3}[-_+=][0-9a-f]{12}/i;

const isReadableSlug = (run: string): boolean =>
  !UUID_SHAPE.test(run) &&
  run
    .split(/[-_+=]+/)
    .filter((part) => !/^(?:[A-Za-z]*|\d*)$/.test(part))
    .join("").length <= MIXED_SLUG_LIMIT;

// Names that hold `key` or `auth` and carry no credential.
const PLAIN_PARAMETERS = new Set(["keyword", "keywords", "author", "authors"]);

function carriesSecretOrPersonalData(address: string): boolean {
  const forms = decodedForms(address);
  if (forms === null) return true;
  return forms.some((form) => {
    // Encoded bytes left in a form would join the text around them into runs that are not there.
    const plain = form.replace(/%[0-9a-f]{2}/gi, " ");
    return (
      [TOKEN_PREFIX, JWT, CREDENTIAL_URL].some((pattern) => form.search(pattern) !== -1) ||
      // Read piece by piece, so that a path such as `/@name.surname` is not one address.
      form.split(/[/?#&=]/).some((piece) => piece.search(EMAIL) !== -1) ||
      containsCpf(plain) ||
      (plain.match(/[A-Za-z0-9_+=-]+/g) ?? []).some(
        (run) => run.length >= RANDOM_RUN_LENGTH && !isReadableSlug(run) && looksRandom(run),
      ) ||
      Array.from(form.matchAll(/[?&#;]([^?&#;=/]+)=/g), (match) => match[1] ?? "").some(
        (name) => CREDENTIAL_NAME.test(name) && !PLAIN_PARAMETERS.has(name.toLowerCase()),
      )
    );
  });
}

const NEVER_ASK = "never ask the user to send another message for it.";

const webRefusal = (check: WebCheck, why: string): string =>
  `Refused (check: ${check}): ${why}; ${NEVER_ASK}`;

const HOST_REFUSAL = webRefusal(
  "host",
  "that web address is in no message of the user and no search result of this turn, and its host name is not only ASCII letters, digits, hyphens and dots, or has an `xn--` label. Open a link from a search result instead, or answer without this page; do not respell it",
);

const caughtUrlRefusal = (check: "sensitive" | "memory"): string =>
  webRefusal(
    check,
    `that web address ${
      check === "memory"
        ? "repeats text of a memory file, which must not leave in a URL"
        : "carries what looks like a secret or personal data, which must not leave in a URL"
    }. Open a link from a search result instead, or answer without this page; do not encode or split the value`,
  );

const UNKNOWN_URL_REFUSAL = webRefusal(
  "provenance",
  "that web address is not an address this turn was given: no message of the user holds it, no search result of this turn lists it and no fetch was redirected to it. Search again and open a result; do not build or edit an address",
);

const TOO_LONG_REFUSAL = webRefusal(
  "length",
  `that web address is too long to check (over ${ADDRESS_LENGTH_LIMIT} characters), so it was not opened. Use a shorter address from a search result, or answer without this page`,
);

const TOO_MUCH_TEXT_REFUSAL = webRefusal(
  "length",
  `this call names too much address text to check (over ${CHECKED_TEXT_LIMIT} characters). Name fewer addresses in one call`,
);

// What a finished call adds to the addresses of the turn. A search's hits are the structured ones:
// the query and the commentary beside them are the model's words. A fetched page's text is a model's
// answer to the fetch prompt, so no link in it counts, only a redirect the tool reports.
function addressesFrom(
  toolName: string,
  toolInput: unknown,
  toolResponse: unknown,
): { readonly hits: ReadonlyArray<string>; readonly redirects: ReadonlyArray<string> } {
  const response = recordOf(toolResponse);
  if (toolName === "WebSearch") {
    const results = Array.isArray(response.results) ? response.results : [];
    const hits = results.flatMap((result) => {
      const content = recordOf(result).content;
      return Array.isArray(content)
        ? content.flatMap((hit) => {
            const url = recordOf(hit).url;
            return typeof url === "string" ? [url] : [];
          })
        : [];
    });
    return { hits, redirects: [] };
  }
  const { code, result } = response;
  if (toolName !== "WebFetch" || typeof recordOf(toolInput).url !== "string")
    return { hits: [], redirects: [] };
  if (typeof code !== "number" || code < 300 || code >= 400 || typeof result !== "string")
    return { hits: [], redirects: [] };
  // A redirect the tool did not follow: its report repeats the prompt, so only the first line that
  // names the target is read, and a withheld target grants nothing.
  const line = /^\s*Redirect URL.*$/m.exec(result)?.[0] ?? "";
  const target = /:\s+(https?:\/\/\S+)\s*$/.exec(line)?.[1];
  return { hits: [], redirects: target === undefined ? [] : [target] };
}

// Each request's address as it was first given, by `urlKey`.
type Spellings = Map<string, string>;

const keepSpelling = (spellings: Spellings, url: string): void => {
  const key = urlKey(url);
  if (key !== null && !spellings.has(key)) spellings.set(key, url);
};

// The target under the spelling it was given in, or as it is when nothing gave it.
function asGiven(target: WebTarget, given: Spellings, redirected: Spellings): WebTarget {
  const key = urlKey(target.whole);
  const spelling = key === null ? undefined : (given.get(key) ?? redirected.get(key));
  return spelling === undefined ? target : { whole: spelling, forms: [spelling] };
}

const overLimit = (targets: ReadonlyArray<WebTarget>): boolean =>
  targets.some(({ forms }) => (forms.at(-1) ?? "").length > ADDRESS_LENGTH_LIMIT);

// A refusal, or the address a WebFetch is to go out with; null when the call has none to replace.
type WebJudgement = { readonly refusal: string } | { readonly sendAs: string | null };

// Whether any reading of a target is the same request as one of these keys.
const isAmong = (target: WebTarget, keys: Pick<ReadonlySet<string>, "has">): boolean =>
  target.forms.some((form) => {
    const key = urlKey(form);
    return key !== null && keys.has(key);
  });

export function makeAutoWebBarrier(options: AutoWebBarrierOptions): AutoWebBarrier {
  const found: Spellings = new Map();
  const redirected: Spellings = new Map();
  const memory = options.memory ?? makeAutoWebMemory();
  const { remember } = memory;
  for (const page of options.memoryPages ?? []) {
    remember(page.path);
    remember(page.text);
  }

  const refuse = (reason: WebCheck, refusal: string): WebJudgement => {
    options.report?.({ reason });
    return { refusal };
  };

  const judgeTargets = async (
    toolName: string,
    asked: ReadonlyArray<WebTarget>,
  ): Promise<WebJudgement> => {
    // Before anything that costs, or reads, more for a longer address.
    if (overLimit(asked)) return refuse("length", TOO_LONG_REFUSAL);
    const written: Spellings = new Map();
    for (const text of await options.personTexts())
      for (const url of urlsInPersonText(text))
        // A `?` with no query after it ends the person's sentence, not the address.
        keepSpelling(written, url.replace(/^([^?#]*)\?$/, "$1"));
    const given: Spellings = new Map([...found, ...written]);
    // The model's own spelling of a given address could tell the site what it read, so a fetch goes
    // out as the address was given. An agent's prompt stays: its fetches pass this guard too.
    const targets =
      toolName === "WebFetch" ? asked.map((target) => asGiven(target, given, redirected)) : asked;
    if (overLimit(targets)) return refuse("length", TOO_LONG_REFUSAL);
    const sendAs = toolName === "WebFetch" ? (targets[0]?.whole ?? null) : null;
    // The model produced none of the given addresses, so only the rest is checked.
    const checked = targets.filter((target) => !isAmong(target, given));
    if (checked.length === 0) return { sendAs };
    if (checked.reduce((total, { whole }) => total + whole.length, 0) > CHECKED_TEXT_LIMIT)
      return refuse("length", TOO_MUCH_TEXT_REFUSAL);
    // The last form is the token without the punctuation of the prose around it.
    if (!checked.every(({ forms }) => hasPlainHost(forms.at(-1) ?? "")))
      return refuse("host", HOST_REFUSAL);
    if (memory.incomplete())
      return refuse(
        "memory",
        webRefusal("memory", "this address cannot be checked against private memory"),
      );
    const repeating = repeatingMemory(
      checked.map(({ whole }) => whole),
      memory.excerpts,
    );
    // Both run before provenance, so that a caught address is refused as caught.
    for (const { whole } of checked) {
      const reason = carriesSecretOrPersonalData(whole)
        ? "sensitive"
        : repeating.has(whole)
          ? "memory"
          : null;
      if (reason !== null) return refuse(reason, caughtUrlRefusal(reason));
    }
    return checked.every((target) => isAmong(target, redirected))
      ? { sendAs }
      : refuse("provenance", UNKNOWN_URL_REFUSAL);
  };

  // A check that cannot run refuses, and neither side is told the error's own text.
  const judge = async (toolName: string, toolInput: unknown): Promise<WebJudgement> => {
    try {
      if (toolName === "WebSearch") {
        const { query, allowed_domains, blocked_domains } = recordOf(toolInput);
        if (memory.incomplete())
          return refuse(
            "memory",
            webRefusal("memory", "this search cannot be checked against private memory"),
          );
        const terms = [query, allowed_domains, blocked_domains]
          .flat()
          .filter((term): term is string => typeof term === "string");
        if (terms.reduce((length, term) => length + term.length, 0) > CHECKED_TEXT_LIMIT)
          return refuse("length", TOO_MUCH_TEXT_REFUSAL);
        // A search sends the whole string, even the registered domain of a URL.
        if (
          repeatingMemory(
            terms.map((term) => "#" + term),
            memory.excerpts,
          ).size > 0
        )
          return refuse("memory", webRefusal("memory", "this search repeats private memory text"));
      }
      const targets = webTargets(toolName, toolInput);
      return targets.length === 0 ? { sendAs: null } : await judgeTargets(toolName, targets);
    } catch (error) {
      options.report?.({
        reason: "check-failed",
        operation: "judgeWebFetch",
        errorCode: error instanceof Error ? error.name : "unknown",
      });
      return {
        refusal: `Refused: this web address could not be checked, so it was not opened (reference ${options.correlationId}). Answer without this page; ${NEVER_ASK}`,
      };
    }
  };

  // What a call read is held whether it then succeeded or failed.
  const rememberRead = (toolName: string, toolInput: unknown, answered: unknown): void => {
    if (
      memoryCall(toolName, toolInput) !== undefined ||
      (options.claudeConfigDirs === null &&
        ["Read", "NotebookRead", "Bash", "Monitor", "Grep", "Glob"].includes(toolName)) ||
      resultMayHoldMemory(toolName, recordOf(toolInput), options)
    )
      resultTexts(answered).forEach(remember);
  };

  return {
    guard: (inner) => async (toolName, toolInput, askPerson) => {
      if (inner === undefined && privateCall(toolName, toolInput, options))
        return AUTO_ANSWER_PRIVATE_READ_REFUSAL;
      const verdict = inner === undefined ? null : await inner(toolName, toolInput, askPerson);
      if (typeof verdict === "string") return verdict;
      const input = verdict?.updatedInput ?? toolInput;
      const judged = await judge(toolName, input);
      if ("refusal" in judged) return judged.refusal;
      return judged.sendAs === null || judged.sendAs === recordOf(input).url
        ? verdict
        : { ...verdict, updatedInput: { ...recordOf(input), url: judged.sendAs } };
    },
    observer: {
      toolResult: (toolName, toolInput, toolResponse) => {
        try {
          rememberRead(toolName, toolInput, toolResponse);
          const { hits, redirects } = addressesFrom(toolName, toolInput, toolResponse);
          // Only these two sources and a person's messages store a spelling, never the call's input.
          for (const url of hits) keepSpelling(found, url);
          for (const url of redirects) keepSpelling(redirected, url);
        } catch {
          // A result that cannot be read grants nothing.
        }
      },
      toolFailure: (toolName, toolInput, error) => {
        try {
          rememberRead(toolName, toolInput, error);
        } catch {
          // As above; a failed call grants nothing either way.
        }
      },
      memoryRecall: (memories) => {
        for (const { path, content } of memories) {
          remember(path);
          remember(content);
        }
      },
    },
  };
}
