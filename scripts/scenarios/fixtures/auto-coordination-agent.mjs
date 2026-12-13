// External ACP boundary fixture: the real server owns routing, persistence and cancellation.
import * as NodeCrypto from "node:crypto";
import * as NodeReadline from "node:readline";
import { FRAMEWORK_REVISION } from "../../../packages/contracts/src/frameworkAgents.ts";

const sessions = new Map();
const requests = new Map();
const send = (message) =>
  process.stdout.write(`${JSON.stringify({ jsonrpc: "2.0", ...message })}\n`);
const update = (sessionId, value) =>
  send({ method: "session/update", params: { sessionId, update: value } });
const say = (sessionId, text) =>
  update(sessionId, { sessionUpdate: "agent_message_chunk", content: { type: "text", text } });
async function handle({ method, params = {} }) {
  const sessionId = params.sessionId;
  switch (method) {
    case "initialize":
      return {
        protocolVersion: 1,
        agentCapabilities: { loadSession: true, promptCapabilities: { embeddedContext: true } },
        authMethods: [],
        agentInfo: { name: "auto-coordination-fixture", version: "1" },
      };
    case "session/new":
    case "session/load": {
      const id = sessionId ?? NodeCrypto.randomUUID();
      sessions.set(id, {});
      return {
        sessionId: id,
        models: {
          currentModelId: "auto-fixture",
          availableModels: [{ modelId: "auto-fixture", name: "Auto runtime fixture" }],
        },
      };
    }
    case "session/set_model":
    case "session/set_mode":
      return {};
    case "session/prompt": {
      const text = params.prompt.map((block) => block.text ?? "").join("\n");
      if (text.startsWith("Propose an Ahrena Auto routing decision")) {
        const request = JSON.parse(text.split("\nRequest: ")[1].split("\nExisting tasks: ")[0]);
        const tasks = JSON.parse(text.split("\nExisting tasks: ")[1]);
        const action = /onde paramos|quais especialistas|status/i.test(request.text)
          ? "consult"
          : request.text.includes("PARALELO")
            ? "delegate"
            : tasks.length
              ? "continue"
              : "delegate";
        say(
          sessionId,
          JSON.stringify({
            action,
            taskId: action === "delegate" ? null : (tasks.at(-1)?.taskId ?? null),
            agentSelection:
              action === "delegate"
                ? {
                    id: request.text.includes("PARALELO")
                      ? "ahrena-engineering-delivery:themis"
                      : "ahrena-engineering-development:athena",
                    revision: FRAMEWORK_REVISION,
                  }
                : null,
            handoff: request.text,
          }),
        );
      } else if (text.includes("The runtime has already resolved routing for this request.")) {
        const context = text
          .split("The runtime has already resolved routing for this request.")
          .at(-1)
          .split("\n")[1];
        say(
          sessionId,
          context.includes("administrative coordination")
            ? "Ainda não há trabalho especializado iniciado."
            : context.includes("No follow-up was sent")
              ? "Permissão pendente ou recusada. Não enviei novo trabalho."
              : context.includes("accepted delegation")
                ? text.includes("PARALELO")
                  ? "Trabalho independente encaminhado em paralelo."
                  : "Investigação encaminhada ao especialista."
                : context.includes("accepted this request")
                  ? "Continuação encaminhada ao mesmo especialista."
                  : "Estado do especialista consultado sem iniciar novo trabalho.",
        );
      } else if (text.includes("Delegated task node:")) {
        say(sessionId, "Resultado do especialista recebido.");
      } else if (text.includes("PERMISSAO")) {
        const id = NodeCrypto.randomUUID();
        const toolCall = {
          toolCallId: id,
          title: "Fixture write permission",
          kind: "execute",
          status: "pending",
        };
        update(sessionId, {
          sessionUpdate: "tool_call",
          ...toolCall,
          rawInput: { command: "fixture-no-execution" },
        });
        const answer = new Promise((resolve) => requests.set(id, resolve));
        sessions.get(sessionId).cancel = () => {
          requests.delete(id);
        };
        send({
          id,
          method: "session/request_permission",
          params: {
            sessionId,
            toolCall,
            options: [
              { optionId: "allow", name: "Allow once", kind: "allow_once" },
              { optionId: "reject", name: "Reject", kind: "reject_once" },
            ],
          },
        });
        const result = await answer;
        update(sessionId, {
          sessionUpdate: "tool_call_update",
          toolCallId: id,
          status: result?.outcome?.optionId === "allow" ? "completed" : "failed",
        });
        say(sessionId, "Permissão respondida; nenhum comando foi executado pela fixture.");
      } else {
        say(sessionId, "Investigação em andamento; aguardando Stop.");
        await new Promise((resolve) => {
          sessions.get(sessionId).cancel = resolve;
        });
        return { stopReason: "cancelled" };
      }
      return { stopReason: "end_turn" };
    }
    case "session/close":
      sessions.get(sessionId)?.cancel?.();
      sessions.delete(sessionId);
      return {};
    default:
      throw new Error(`Unsupported fixture method: ${method}`);
  }
}
NodeReadline.createInterface({ input: process.stdin }).on("line", (line) => {
  const message = JSON.parse(line);
  if (message.method === "session/cancel") {
    sessions.get(message.params.sessionId)?.cancel?.();
    return;
  }
  if (message.method === undefined) {
    requests.get(message.id)?.(message.result);
    requests.delete(message.id);
    return;
  }
  void handle(message).then(
    (result) => send({ id: message.id, result }),
    (error) => send({ id: message.id, error: { code: -32603, message: error.message } }),
  );
});
