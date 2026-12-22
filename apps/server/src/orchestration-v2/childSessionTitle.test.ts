import { describe, expect, it } from "@effect/vitest";
import { FRAMEWORK_AGENTS, OrchestratorMcpTaskRole } from "@t3tools/contracts";

import { checkChildTitle, checkWorkflowStepTitle } from "./childSessionTitle.ts";

const autoDisplayName = "Ahrena Auto";
const check = (title: string | undefined, userMessage?: string) =>
  checkChildTitle({ title, userMessage, autoDisplayName });
const refusal = (title: string | undefined, userMessage?: string) => {
  const result = check(title, userMessage);
  return result.ok ? "accepted" : result.refusal;
};

describe("checkChildTitle", () => {
  it.each([undefined, "", "   ", "\n\t"])(
    "#551/AC-1 refuses a missing or blank title (%j) and says how to fix it",
    (title) => {
      const result = check(title);
      expect(result).toMatchObject({ ok: false, refusal: "missing" });
      if (result.ok) return;
      expect(result.message).toContain("`title` is required");
      expect(result.message).toContain("issue number");
      expect(result.message).toContain("user's language");
    },
  );

  it.each([
    "Tech lead",
    "tech-lead",
    "TechLead",
    "TECH  LEAD",
    "  Tech_Lead. ",
    "Athena",
    "athena",
    "ahrena-engineering-development:athena",
    "Ahrena Auto",
    "auto",
    "ahrena:auto",
  ])("#551/AC-2 refuses %j as a title that only names a role or an agent", (title) => {
    expect(refusal(title)).toBe("role_name");
  });

  it("#551/AC-2 refuses every framework agent's id, short name and role, from the source of truth", () => {
    for (const agent of FRAMEWORK_AGENTS) {
      for (const title of [agent.id, agent.name, agent.role]) {
        expect(refusal(title), title).toBe("role_name");
      }
    }
  });

  it("#551/AC-2 refuses every delegate_task role value, from the contract's source of truth", () => {
    for (const role of OrchestratorMcpTaskRole.literals) {
      expect(refusal(role), role).toBe("role_name");
      expect(refusal(role.toUpperCase()), role).toBe("role_name");
    }
  });

  it("#551/AC-2 refuses the Auto name the person chose", () => {
    expect(checkChildTitle({ title: "  ari ", autoDisplayName: "Ari" })).toMatchObject({
      ok: false,
      refusal: "role_name",
    });
  });

  it("#551/AC-2 refuses a title whose first line only names a role, because lists show only that line", () => {
    expect(refusal("Tech lead\nPlan #551 child titles")).toBe("role_name");
    expect(refusal("\n  Athena \r\nDiagnose the WS connection")).toBe("role_name");
  });

  it("#551/AC-3 refuses a title whose first line copies the start of the message, whatever follows", () => {
    const message = "pode seguir, manda pra Athena começar a implementação do issue 551 agora";
    expect(refusal("pode seguir, manda pra Athena começar\n#551", message)).toBe(
      "copies_user_message",
    );
  });

  it("#551/AC-4 returns the first line of a multi-line title, the one the sidebar shows", () => {
    expect(check("\n  Diagnose WS connection  \n#551 details")).toEqual({
      ok: true,
      title: "Diagnose WS connection",
    });
  });

  it("#551/AC-2 accepts a title that mentions a role but names the work", () => {
    expect(refusal("Athena: plan #551 child titles")).toBe("accepted");
    expect(refusal("Tech lead handoff for the billing export")).toBe("accepted");
  });

  it("#551/AC-3 refuses a title equal to the user's message, ignoring case and whitespace", () => {
    const message = "pode seguir,   manda pra Athena começar a #551";
    expect(refusal("Pode seguir, manda pra Athena começar a #551", message)).toBe(
      "copies_user_message",
    );
  });

  it("#551/AC-3 refuses a title that is a prefix copy of the user's message, cut with an ellipsis or not", () => {
    const message = "pode seguir, manda pra Athena começar a implementação do issue 551 agora";
    expect(refusal("pode seguir, manda pra Athena co…", message)).toBe("copies_user_message");
    expect(refusal("pode seguir, manda pra Athena co...", message)).toBe("copies_user_message");
    expect(refusal("pode seguir, manda pra Athena começar", message)).toBe("copies_user_message");
  });

  it("#551/AC-3 does not take a short title that happens to start the message for a copy", () => {
    expect(refusal("Fix login", "Fix login redirect and also the logout flow")).toBe("accepted");
  });

  it("#551/AC-4 accepts a valid title and returns it trimmed and unchanged", () => {
    const result = check(
      "  Diagnose WS connection + list workstation AWS sessions  ",
      "pode seguir, manda pra Athena",
    );
    expect(result).toEqual({
      ok: true,
      title: "Diagnose WS connection + list workstation AWS sessions",
    });
  });

  it("#551/AC-7 refuses in English, with the cause and how to retry", () => {
    const howToFix =
      'Retry with a short title that names the subject of the work, plus the issue number when there is one, in the user\'s language (for example "Diagnose WS connection + list workstation AWS sessions").';
    const message = (title: string | undefined, userMessage?: string) => {
      const result = check(title, userMessage);
      return result.ok ? "accepted" : result.message;
    };
    expect(message("  ")).toBe(`\`title\` is required and was missing or blank. ${howToFix}`);
    expect(message("Tech lead")).toBe(
      `\`title\` only names a role or an agent, not the work. ${howToFix}`,
    );
    expect(message("Fix the login redirect", "Fix the login redirect")).toBe(
      `\`title\` copies the user's message instead of naming the subject. ${howToFix}`,
    );
  });
});

describe("checkWorkflowStepTitle", () => {
  it.each([undefined, "", "  "])("#551/AC-1 refuses a blank step title (%j)", (title) => {
    expect(checkWorkflowStepTitle(title)).toMatchObject({ ok: false, refusal: "missing" });
  });
  it("#551/AC-1 refuses a step title with no non-blank line", () => {
    expect(checkWorkflowStepTitle("\n \u2028 \r\n")).toMatchObject({
      ok: false,
      refusal: "missing",
    });
  });
  it("#551/AC-4 returns the first line of a multi-line step title", () => {
    expect(checkWorkflowStepTitle("\n fix: write \nmore")).toEqual({
      ok: true,
      title: "fix: write",
    });
  });
  it("#551/AC-4 takes a step's own name, role-like or not", () => {
    expect(checkWorkflowStepTitle(" fix: write ")).toEqual({ ok: true, title: "fix: write" });
  });
});
