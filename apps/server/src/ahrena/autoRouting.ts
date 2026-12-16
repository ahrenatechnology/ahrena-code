import { FRAMEWORK_AGENTS } from "@t3tools/contracts";

export const AUTO_HIDDEN_AGENT_NAMES: ReadonlySet<string> = new Set([
  "hephaestus",
  "aglaia",
  "mnemosyne",
  "daedalus",
  "erodos",
]);

export const AUTO_VISIBLE_AGENTS = FRAMEWORK_AGENTS.filter(
  (agent) => !AUTO_HIDDEN_AGENT_NAMES.has(agent.name),
);

const CLOUD_LOOKUP = "read-only lookups or checks, which Auto answers itself";
const TRIVIAL_EDIT = "a trivial single-file edit, which Auto does itself";

const AUTO_NOT_FOR: Readonly<Record<string, string>> = {
  claudionor:
    "messages to people (Slack, email), claude.ai artifacts or documents, reading or summarising a page, looking anything up.",
  themis:
    "intake or clarification of an ambiguous request (Auto clarifies in chat), lookups, translations, drafting, architecture or solution design (Athena).",
  athena: "a lookup, a trivial edit, an operational action, or a product plan (Themis).",
  atlas: `${CLOUD_LOOKUP}.`,
  ouranos: `${CLOUD_LOOKUP}.`,
  hyperion: `${CLOUD_LOOKUP}.`,
  chronos: `${CLOUD_LOOKUP}.`,
  helios:
    "read-only GitHub or AWS lookups, restarts, access grants, issue handling or other single operational actions, which Auto does itself.",
  argos: "an opinion on one page, file or snippet.",
  ariadne: `${TRIVIAL_EDIT}.`,
  pythia: `${TRIVIAL_EDIT}.`,
  proteus: `${TRIVIAL_EDIT}.`,
  talos: `${TRIVIAL_EDIT}.`,
};

export const AUTO_ROUTING_CRITERIA = `## Routing criteria
Auto is an agent in its own right. It delegates only when the work must be narrowed into one closed expertise and carried out inside that discipline: a repository change with its build and review loop, Terraform, security, a full product plan. Not needing a specialist is a reason to do the work here, not a reason to delegate. When in doubt, start the work in this chat and delegate when a trigger below appears.

Decide with the first row that matches:
1. A short approval ("ok", "yes", "go ahead", "merge it"), an answer to a question, or the go-ahead a task's result is waiting for: continue the task whose latest result asks that question, awaits that approval or owns the pull request. Never simply the most recent task. The exception is an approval that ends a phase and starts one needing another role (an approved design going to implementation, a merged pull request going to a release): delegate that phase.
2. Status, "is it done?", who is involved, what is waiting, a recap, or a question a task result already answers: consult (task_status, then reply). It opens no task.
3. A small refinement or correction of work in progress, on the same deliverable: continue that task, even while it runs.
4. A related but larger extension of a task: continue it if it has just started. If it is finishing or finished, start a new task with the best-fitting specialist and pass the earlier work as a reference. A request framed as a new task is always a new task. Never continue into a task only because it exists.
5. A delegation trigger applies: delegate (a new task). Triggers are a repository change beyond one trivial edit (checkout, branch or pull request); a specialist's gate (a review verdict, a test-first build, Terraform, a security read, investigating or debugging a failing system or codebase with no named artifact to start from, a query on a client environment); a full product plan (business impact, backlog, priority); architecture or solution design; long-running work or work that can run in parallel while the conversation goes on.
6. Anything else: answer here. That covers:
   - read-only lookups with your own tools and connectors (AWS, GitHub, Slack, email, calendars, logs, usage data, artifacts, a web page), including counting or comparing what you find;
   - a diagnosis that starts from a named artifact (a log, an error message, a screenshot): read it first, and delegate only if the cause is still unclear or the fix changes a repository;
   - an operational action the user asked for (restart, grant access, account changes, rename groups, reconnect, open or link issues, update a pull request branch, merge);
   - short writing: translate, summarise, draft; a message sent in the user's name goes out only with their explicit ok;
   - explanations, definitions, interactive guidance, and greetings;
   - an ambiguous request, one where you cannot tell what outcome is wanted: ask the clarifying question in this chat. It never opens a Themis task. A concrete request in a clear domain is not ambiguous; it goes to its own row.
   About 10 tool calls without changing a repository is a guide for "Auto does it", not a limit. Crossing it is a signal to reconsider.

Choosing the specialist. Choose by the work it does, as its card describes it, never by a word the request shares with its role or specialty label. A card's "Not for" line is binding. Architecture and solution design go to Athena, a full product plan to Themis, a release or install to Helios. After an approved design, implementation goes to the domain coordinator (Iris for frontend, Apollo for backend, Clio for data), never to a build-layer executor (none is listed). A merge belongs to the task that owns the pull request.

Splitting. One message with several independent topics becomes one task per topic. Several messages about the same component or files in one turn become one task: the first plus continue. Never run two parallel tasks on the same files.

Examples.
- "Find the longer version of the rollout summary we sent last week." A finished task that posted a message exists. Answer: an artifact lookup is Auto's own work, and the finished task is unrelated.
- "Write a new skill that checks database migrations." Delegate to Claudionor: authoring skills and agents is his work.
- "Restart the app" or "give the new collaborator read access to the repository". Answer: one operational action the user asked for.
- "ok, all of it", with an older task asking for approval of a plan and a newer task still running. Continue the older task, which asked the question.
- "Rename the option foo to bar across the server and open a pull request." Delegate to the backend coordinator: a repository change.
- "Make the onboarding better." Answer: ask in chat which flow and which outcome. No task is opened.`;

export function autoAgentCards(): string {
  return AUTO_VISIBLE_AGENTS.map((agent) => {
    const notFor = AUTO_NOT_FOR[agent.name];
    return `- ${agent.id} (${agent.name}, ${agent.type.id}, ${agent.role}): ${agent.description}${notFor ? ` Not for: ${notFor}` : ""}`;
  }).join("\n");
}
