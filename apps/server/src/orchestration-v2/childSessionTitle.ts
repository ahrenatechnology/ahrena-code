import { AHRENA_AUTO_ID, FRAMEWORK_AGENTS, OrchestratorMcpTaskRole } from "@t3tools/contracts";

export type ChildTitleRefusal = "missing" | "role_name" | "copies_user_message";

export type ChildTitleCheck =
  | { readonly ok: true; readonly title: string }
  | { readonly ok: false; readonly refusal: ChildTitleRefusal; readonly message: string };

/** A title this short that starts the user's message is a coincidence, not a copy. */
const MIN_PREFIX_COPY_LENGTH = 16;

const HOW_TO_FIX =
  'Retry with a short title that names the subject of the work, plus the issue number when there is one, in the user\'s language (for example "Diagnose WS connection + list workstation AWS sessions").';

const REFUSAL_MESSAGES: Record<ChildTitleRefusal, string> = {
  missing: `\`title\` is required and was missing or blank. ${HOW_TO_FIX}`,
  role_name: `\`title\` only names a role or an agent, not the work. ${HOW_TO_FIX}`,
  copies_user_message: `\`title\` copies the user's message instead of naming the subject. ${HOW_TO_FIX}`,
};

const normalized = (text: string): string => text.normalize("NFKC").toLowerCase();

const trimEdgePunctuation = (text: string): string =>
  text.replace(/^[^\p{L}\p{N}]+|[^\p{L}\p{N}]+$/gu, "");

/** For copies: case, spacing, hyphen and edge punctuation do not make two texts different. */
const comparable = (text: string): string =>
  trimEdgePunctuation(normalized(text).replace(/[\s_-]+/gu, " "));

/** For names: "Tech lead", "tech-lead" and "TechLead" are one name, so separators vanish. */
const comparableName = (text: string): string =>
  trimEdgePunctuation(normalized(text).replace(/[\s_-]+/gu, ""));

const afterColon = (id: string) => id.slice(id.lastIndexOf(":") + 1);

const roleKeys = (autoDisplayName: string): ReadonlySet<string> =>
  new Set(
    [
      ...FRAMEWORK_AGENTS.flatMap((agent) => [
        agent.id,
        afterColon(agent.id),
        agent.name,
        agent.role,
      ]),
      ...OrchestratorMcpTaskRole.literals,
      AHRENA_AUTO_ID,
      afterColon(AHRENA_AUTO_ID),
      autoDisplayName,
    ].map(comparableName),
  );

const withoutEllipsis = (text: string) => text.replace(/(?:…|\.{3})\s*$/u, "");

const copiesUserMessage = (title: string, userMessage: string): boolean => {
  const copy = comparable(withoutEllipsis(title));
  const message = comparable(userMessage);
  if (copy.length === 0 || message.length === 0) return false;
  return copy === message || (copy.length >= MIN_PREFIX_COPY_LENGTH && message.startsWith(copy));
};

const refused = (refusal: ChildTitleRefusal): ChildTitleCheck => ({
  ok: false,
  refusal,
  message: REFUSAL_MESSAGES[refusal],
});

/**
 * Whether a caller-supplied title can name a child session: present, about the work rather
 * than a role or agent, and not a copy of the message that triggered the delegation.
 * Role names come from the framework's own agent list and the person's Auto name.
 */
export const checkChildTitle = (input: {
  readonly title: string | undefined;
  readonly userMessage?: string | undefined;
  readonly autoDisplayName: string;
}): ChildTitleCheck => {
  const title = input.title?.trim();
  if (title === undefined || title.length === 0) return refused("missing");
  if (roleKeys(input.autoDisplayName).has(comparableName(title))) return refused("role_name");
  if (input.userMessage !== undefined && copiesUserMessage(title, input.userMessage))
    return refused("copies_user_message");
  return { ok: true, title };
};
