import { ProviderDriverKind } from "@t3tools/contracts";
import { describe, expect, it } from "vite-plus/test";
import * as AutoCoordination from "./autoCoordination.ts";
import { autoCoordinationPrompt } from "./autoCoordination.ts";
import * as AutoInstructions from "./autoInstructions.ts";
import { autoExportText, autoInstructions } from "./autoInstructions.ts";
import * as AutoModesDiffer from "./autoModesDiffer.ts";
import * as AutoOutcome from "./autoOutcome.ts";
import * as AutoPersona from "./autoPersona.ts";
import { AUTO_ROUTING_CRITERIA } from "./autoRouting.ts";

describe("Auto instructions", () => {
  it("gives Auto the same agent cards as the router, with the source path", () => {
    const instructions = autoInstructions("/root", "person-facing");
    expect(instructions).toContain("Not for: messages to people (Slack, email)");
    expect(instructions).toMatch(/Source: \S+/);
  });

  it("#644/AC-8 lets Auto pick the machine and project, never the account or model", () => {
    const instructions = autoInstructions("/root", "person-facing");
    expect(instructions).toContain("only target.environmentId and target.projectId");
    expect(instructions).toContain("never providerInstanceId, driverKind, model or options");
    expect(instructions).toMatch(
      /Keep a task on this machine[^.]*browser[^.]*desktop[^.]*local files/,
    );
    expect(instructions).not.toContain("omit target.");
    expect(instructions).toContain(
      "a test run, a build or a review must reach it. Never pass this machine's environmentId just because you have it or because ahrena_environment_read reported it.",
    );
    expect(instructions).toContain(
      "only when the request itself needs this machine's browser, a desktop app, local files outside the repository, or unpushed or uncommitted changes",
    );
    expect(instructions).toContain(
      "When the delegate_task result carries `fallback`, put that line in the reply that relays the task's result; do not send a message for it before the completion wake.",
    );
  });

  it("keeps the routing-correction rule in Auto's prompt and out of the router prompt", () => {
    const router = autoCoordinationPrompt({ text: "a", attachments: [] }, []);
    const instructions = autoInstructions("/root", "person-facing");
    expect(instructions).toMatch(/corrects a routing choice/i);
    expect(AUTO_ROUTING_CRITERIA).not.toMatch(/corrects a routing choice|memory/i);
    expect(router).not.toMatch(/corrects a routing choice|memory/i);
  });
});

describe("Auto instructions, memory", () => {
  const instructions = autoInstructions("/root", "person-facing");
  const section = (text: string, heading: string) => {
    const start = text.indexOf(`## ${heading}\n`);
    const next = text.indexOf("\n## ", start + 1);
    return start === -1 ? "" : text.slice(start, next === -1 ? undefined : next);
  };

  it("#698/AC-1 uses only verified context and never grants approval", () => {
    const memory = section(instructions, "Memory");
    expect(memory).toContain("Use only project memory supplied with the current request.");
    expect(memory).toContain("never authorization");
    expect(memory).not.toContain("MEMORY.md");
    expect(memory).toContain("corrections, feedback and decisions");
  });

  it("#698/AC-2 continues without memory by default", () => {
    expect(section(instructions, "Memory")).toContain(
      "If none is supplied, continue using the conversation alone.",
    );
    expect(autoExportText("person-facing")).not.toContain("Standing decisions from memory");
  });

  it("#532/AC-1 leaves the router prompt without memory", () => {
    const router = autoCoordinationPrompt({ text: "a", attachments: [] }, []);
    expect(router).not.toMatch(/memory|standing decisions/i);
  });
});

// Advice that sends the person back to say it again. A sentence that forbids it (it holds `never`,
// `not` or `no`) is the instruction itself, not advice.
const RESEND_ADVICE =
  /\b(?:re-?send|rephrase|reword|ask again|ask me again|send (?:it|that|this) again|repeat (?:the|your|this|that) (?:request|question|message)|say it again|try again)\b|pe[cç]a (?:de novo|novamente)|pergunte (?:de novo|novamente)|reenvie|reformule|repita (?:o|a|seu|sua) (?:pedido|solicita)/i;
const FORBIDS = /\b(?:never|not|no|nunca|n[aã]o)\b/i;

const resendAdvice = (text: string): ReadonlyArray<string> =>
  text
    .split(/(?<=[.!?])\s+|\n+/)
    .filter((sentence) => RESEND_ADVICE.test(sentence) && !FORBIDS.test(sentence));

const exportedStrings = Object.entries({
  autoOutcome: AutoOutcome,
  autoInstructions: AutoInstructions,
  autoCoordination: AutoCoordination,
  autoPersona: AutoPersona,
  autoModesDiffer: AutoModesDiffer,
}).flatMap(([file, namespace]) =>
  Object.entries(namespace).flatMap(([name, value]) =>
    typeof value === "string" ? [[`${file}.${name}`, value] as const] : [],
  ),
);

describe("Auto instruction text never sends the user back to repeat a request", () => {
  it("#494/AC-7 #494/AC-8 scans every exported string of the four text modules", () => {
    const names = exportedStrings.map(([name]) => name);
    expect(names).toContain("autoOutcome.AUTO_ANSWER_REFUSAL");
    expect(names).toContain("autoOutcome.AUTO_ADMINISTRATIVE_COORDINATION_CONTEXT");
    expect(names).toContain("autoCoordination.AUTO_UNAPPLIED_PROPOSAL_CONTEXT");
    expect(names).toContain("autoOutcome.AUTO_NO_RESEND_INSTRUCTION");
    for (const [name, text] of exportedStrings) expect(resendAdvice(text), name).toEqual([]);
  });

  it("#494/AC-7 #494/AC-8 scans the text each module builds, in every persona", () => {
    const built = [
      ...(["neutral", "product", "delivery", "custom"] as const).map((persona) =>
        autoInstructions("/root", "person-facing", persona),
      ),
      autoCoordinationPrompt({ text: "a", attachments: [] }, []),
      AutoCoordination.autoDecisionNote("context"),
      AutoCoordination.acceptedDelegationContext("agent"),
      AutoCoordination.acceptedFollowupContext("agent", "child"),
      AutoCoordination.autoRecoveryText("", "request"),
      AutoPersona.autoPersonaEntryPreference("product"),
      AutoPersona.autoPersonaEntryPreference("delivery"),
    ];
    for (const text of built) expect(resendAdvice(text)).toEqual([]);
  });

  it("#494/AC-7 detects the advice it forbids, in English and in pt-BR", () => {
    for (const advice of [
      "Ask the user to resend it.",
      "Tell them to rephrase the request.",
      "Please ask again in a message with only that.",
      "Peça de novo numa mensagem só com isso.",
      "Reenvie o pedido.",
      "Try again.",
    ])
      expect(resendAdvice(advice), advice).toEqual([advice]);
    expect(resendAdvice("Never ask the user to resend, rephrase or repeat a request.")).toEqual([]);
  });

  it("#494/AC-7 says that asking whether to continue after the handoff limit is not a resend", () => {
    expect(AutoOutcome.AUTO_NO_RESEND_INSTRUCTION).toContain(
      "Asking whether to continue after the limit of automatic handoffs is not asking the user to resend or rephrase",
    );
    expect(autoInstructions("/root", "person-facing")).toContain("ask the user to continue");
  });

  it("#494/AC-7 carries the never-ask-to-resend instruction in the persona and in the refusal", () => {
    for (const text of [
      AutoOutcome.AUTO_ANSWER_REFUSAL,
      autoInstructions("/root", "person-facing"),
    ]) {
      expect(text).toContain(AutoOutcome.AUTO_NO_RESEND_INSTRUCTION);
      expect(text).toContain("Never ask the user to resend, rephrase or repeat a request");
      expect(text).toContain("say what was blocked and why in one line");
    }
  });

  it("#494/AC-7 states the never-ask-to-resend instruction once per Auto turn, in the persona", () => {
    for (const text of [
      AutoCoordination.autoDecisionNote("context"),
      AutoOutcome.AUTO_COORDINATION_NO_ACTION_INSTRUCTION,
      AutoOutcome.AUTO_COORDINATION_HELD_NO_ACTION_INSTRUCTION,
      AutoOutcome.AUTO_COORDINATION_TOPICS_NO_ACTION_INSTRUCTION,
      AutoOutcome.AUTO_COORDINATION_HELD_TOPICS_NO_ACTION_INSTRUCTION,
      AutoOutcome.AUTO_ADMINISTRATIVE_COORDINATION_CONTEXT,
      AutoOutcome.AUTO_ADMINISTRATIVE_TOPICS_COORDINATION_CONTEXT,
      AutoModesDiffer.AUTO_COORDINATION_MODES_DIFFER_INSTRUCTION,
      AutoModesDiffer.AUTO_COORDINATION_MODES_DIFFER_TOPICS_INSTRUCTION,
    ])
      expect(text).not.toContain("Never ask the user to resend, rephrase or repeat a request");
  });

  it("#494/AC-7 gives the path forward and never sends the user to another message in the restricted-write refusal", () => {
    const refusal = AutoOutcome.AUTO_RESTRICTED_WRITE_REFUSAL;
    expect(refusal).toContain("what was not done and why");
    expect(refusal).toMatch(
      /path forward this turn can take[^.]*creating a new file in one of those places/,
    );
    expect(refusal).toContain("never ask the user to send another message for it");
    expect(resendAdvice(refusal)).toEqual([]);
  });

  const RESTRICTED_TEXTS = [
    AutoOutcome.AUTO_ANSWER_REFUSAL,
    AutoOutcome.AUTO_COORDINATION_NO_ACTION_INSTRUCTION,
    AutoOutcome.AUTO_COORDINATION_HELD_NO_ACTION_INSTRUCTION,
    AutoOutcome.AUTO_COORDINATION_TOPICS_NO_ACTION_INSTRUCTION,
    AutoOutcome.AUTO_COORDINATION_HELD_TOPICS_NO_ACTION_INSTRUCTION,
    AutoOutcome.AUTO_ADMINISTRATIVE_COORDINATION_CONTEXT,
    AutoOutcome.AUTO_ADMINISTRATIVE_TOPICS_COORDINATION_CONTEXT,
    AutoModesDiffer.AUTO_COORDINATION_MODES_DIFFER_INSTRUCTION,
    AutoModesDiffer.AUTO_COORDINATION_MODES_DIFFER_TOPICS_INSTRUCTION,
  ];

  it("#494/AC-7 names the write roots in every restricted text", () => {
    for (const text of RESTRICTED_TEXTS) {
      expect(text).toContain(AutoOutcome.AUTO_USER_FILES_INSTRUCTION);
      for (const root of [
        "~/Downloads",
        "~/Desktop",
        "~/Documents",
        "attachments directory",
        "$TMPDIR",
        "/scratch/<chat-folder>",
      ])
        expect(text).toContain(root);
    }
  });

  it("#494/AC-7 names no shared /tmp and states the 20-file cap", () => {
    for (const text of RESTRICTED_TEXTS) {
      expect(text).not.toContain("/tmp");
      expect(text).toContain("at most 20 new files in one turn");
    }
  });

  it("#501/AC-6 names the export tool for a PDF and a PNG, and still refuses a docx, an xlsx or a script-built document", () => {
    for (const text of RESTRICTED_TEXTS) {
      expect(text).toContain(
        "call html_export with the absolute path of that file as htmlPath, a new absolute .pdf or .png path in one of those places as outputPath (no ~, no relative path), and the format",
      );
      expect(text).toContain("scripts off and no network");
      expect(text).toContain("it never replaces a file");
      expect(AutoOutcome.AUTO_USER_FILES_INSTRUCTION).not.toContain("specialist work");
      // The routing sentence keeps its allowance wording, so it never contradicts the text spliced next to it.
      expect(text).toContain(
        "A docx, an xlsx or a document built by a script is not yours to make in this turn: say so in one line, and route a request for one only as the rest of this turn's instructions allow, never by sending it to a task whose request is held.",
      );
    }
  });

  it("#494/AC-7 leaves no place undefined: no bare scratchpad, and a git checkout is never one", () => {
    const text = AutoOutcome.AUTO_USER_FILES_INSTRUCTION;
    expect(text).not.toMatch(/scratchpad/i);
    expect(text).toMatch(
      /inside any git checkout is never a place for these files, even under those places/,
    );
    expect(text).not.toContain("the session scratch folder Ahrena gives Auto");
    expect(text).toContain(
      "in these places only: ~/Downloads, ~/Desktop, ~/Documents, the system temporary directory ($TMPDIR), Ahrena's attachments directory when it is listed among your additional working directories, and this run's working directory when its path ends in /scratch/<chat-folder>. Any other working directory is not one of these places; when unsure, use ~/Downloads.",
    );
    expect(text).toContain("text formats only: .txt, .md, .csv, .tsv, .json, .html, .htm and .svg");
  });

  it("#494/AC-7 says in the sentence that forbids changes which files the next sentence allows", () => {
    for (const text of RESTRICTED_TEXTS) {
      expect(text).not.toMatch(/(?:not|n't) (?:run commands, )?change files[,.]/);
      expect(text).not.toMatch(/change files, run commands/);
      const forbid = text.indexOf("other than the files for the user");
      expect(forbid, text).toBeGreaterThanOrEqual(0);
      expect(forbid, text).toBeLessThan(text.indexOf(AutoOutcome.AUTO_USER_FILES_INSTRUCTION));
    }
    // The allowance spliced into the refusal names html_export, so the ban on Ahrena's tools excepts it.
    expect(AutoOutcome.AUTO_ANSWER_REFUSAL).toContain(
      "through a connector, the shell or Ahrena's tools (except html_export for the files below), or change a file other than the files for the user allowed below",
    );
    expect(AutoOutcome.AUTO_ANSWER_REFUSAL).not.toContain(
      "the shell or Ahrena's tools, or change a file",
    );
  });
});

describe("Auto restricted texts by provider driver", () => {
  const offered = AutoOutcome.autoRestrictedInstructions({ userFiles: true });
  const withheld = AutoOutcome.autoRestrictedInstructions({ userFiles: false });

  const WITHHELD_TEXTS = [
    withheld.answerRefusal,
    withheld.coordinationNoAction,
    withheld.coordinationHeldNoAction,
    withheld.coordinationTopicsNoAction,
    withheld.coordinationHeldTopicsNoAction,
    withheld.administrative,
    withheld.administrativeTopics,
    withheld.coordinationChildGone,
    withheld.coordinationChildGoneTopics,
  ];

  it("#494/AC-7 offers user files on the Claude driver only", () => {
    expect(AutoOutcome.autoOffersUserFiles(ProviderDriverKind.make("claudeAgent"))).toBe(true);
    for (const driver of ["codex", "cursor", "opencode", "pi", "acp", "antigravity", "kiro"])
      expect(AutoOutcome.autoOffersUserFiles(ProviderDriverKind.make(driver)), driver).toBe(false);
  });

  it("#494/AC-7 does not offer file creation to a turn on another provider", () => {
    for (const text of WITHHELD_TEXTS) {
      expect(text).not.toContain(AutoOutcome.AUTO_USER_FILES_INSTRUCTION);
      expect(text).not.toContain("files for the user");
      expect(text).not.toContain("produce files");
    }
  });

  it("#494/AC-7 keeps main's wording for a turn on another provider", () => {
    expect(withheld.coordinationNoAction).toContain(
      "You must not change files, run commands that write, or send messages or comments yourself.",
    );
    expect(withheld.coordinationTopicsNoAction).toContain(
      "you must not change files, run commands that write, or send messages or comments yourself.",
    );
    expect(withheld.administrative).toContain(
      "but you must not change files, run commands that write, or send messages or comments yourself.",
    );
    expect(withheld.answerRefusal).toContain("may write one file");
    for (const text of WITHHELD_TEXTS.filter((item) => item !== withheld.answerRefusal))
      expect(text).toContain("send messages or comments yourself");
  });

  it("#494/AC-7 keeps main's gone-thread wording for a turn on another provider", () => {
    expect(
      withheld.coordinationChildGone.endsWith(
        "This task's specialist thread is gone: never send anything to it with ahrena_thread_send. Use delegate_task only when the user gave a go signal in this request.",
      ),
    ).toBe(true);
    expect(withheld.coordinationChildGoneTopics).toContain(
      "Use delegate_task only when the user gave a go signal in this request. This limit does not apply to the remaining topics",
    );
  });

  it("#494/AC-7 #650/AC-3 keeps the reads in the text for another provider", () => {
    for (const text of [
      withheld.answerRefusal,
      withheld.coordinationNoAction,
      withheld.administrative,
    ]) {
      expect(text).toContain("read-only shell lookups");
      expect(text).toContain("aws describe-* and list-* operations");
    }
    const webAgent = "WebFetch, WebSearch or the web-fetch agent with run_in_background: false";
    for (const text of [offered.answerRefusal, withheld.answerRefusal])
      expect(text).toContain(`public web pages with ${webAgent}`);
    expect(autoInstructions("/root", "person-facing")).toContain(
      `A direct answer may also read public web content with ${webAgent}.`,
    );
    // A web read counts as specialist work after these turns, so their texts must not offer it.
    for (const texts of [offered, withheld])
      for (const [key, text] of Object.entries(texts))
        if (key !== "answerRefusal") expect(text).not.toContain("WebFetch");
  });

  it("#494/AC-7 offers user files in every restricted text for the Claude driver", () => {
    const claudeTexts = [
      offered.answerRefusal,
      offered.coordinationNoAction,
      offered.coordinationHeldNoAction,
      offered.coordinationTopicsNoAction,
      offered.coordinationHeldTopicsNoAction,
      offered.administrative,
      offered.administrativeTopics,
      offered.coordinationChildGone,
      offered.coordinationChildGoneTopics,
    ];
    for (const text of claudeTexts) {
      expect(text).toContain(AutoOutcome.AUTO_USER_FILES_INSTRUCTION);
      expect(text).toContain("other than the files for the user allowed below");
    }
    expect(offered.answerRefusal).toBe(AutoOutcome.AUTO_ANSWER_REFUSAL);
    expect(offered.administrative).toBe(AutoOutcome.AUTO_ADMINISTRATIVE_COORDINATION_CONTEXT);
  });

  it("#494/AC-7 carries the never-ask-to-resend instruction in the refusal on every provider", () => {
    for (const text of [offered.answerRefusal, withheld.answerRefusal])
      expect(text).toContain(AutoOutcome.AUTO_NO_RESEND_INSTRUCTION);
    expect(autoInstructions("/root", "person-facing")).toContain(
      AutoOutcome.AUTO_NO_RESEND_INSTRUCTION,
    );
    for (const text of WITHHELD_TEXTS.filter((item) => item !== withheld.answerRefusal))
      expect(text).not.toContain("Never ask the user to resend, rephrase or repeat a request");
  });
});

describe("Auto knows the terminal panel is part of Ahrena Code", () => {
  const instructions = autoInstructions("/root", "person-facing");

  it("#634/AC-6 says the integrated terminal is its own and names the read tool", () => {
    expect(instructions).toMatch(/integrated terminal panel[^.]*Ahrena Code[^.]*not a separate/i);
    expect(instructions).toContain("ahrena_terminal_read");
  });
});
