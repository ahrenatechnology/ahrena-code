import { DEFAULT_FRAMEWORK_AGENT } from "@t3tools/contracts";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { describe, expect, it } from "vite-plus/test";

import "~/index.css";
import { render } from "../../../test/render";
import { ThreadCoordinator } from "./ThreadCoordinator";

const autoThread = { agentSelection: DEFAULT_FRAMEWORK_AGENT } as EnvironmentThreadShell;
const delegatedAutoThread = {
  agentSelection: DEFAULT_FRAMEWORK_AGENT,
  autoState: { activeAgent: { id: "ahrena-engineering-development:athena" } },
} as EnvironmentThreadShell;

describe("ThreadCoordinator", () => {
  it("#1271/AC-3 shows the fallback name for an Auto chat when no name is given", async () => {
    await using screen = await render(<ThreadCoordinator thread={autoThread} />, {
      locale: "pt-BR",
    });
    await expect
      .element(screen.getByLabelText("Agente coordenador: Ahrena Auto"))
      .toHaveTextContent("Ahrena Auto");
  });

  it("#1271/AC-1 shows the name it is given for an Auto chat, in the text and the label", async () => {
    await using screen = await render(<ThreadCoordinator thread={autoThread} autoName="Ada" />, {
      locale: "pt-BR",
    });
    await expect.element(screen.getByLabelText("Agente coordenador: Ada")).toHaveTextContent("Ada");
  });

  it("#1271/AC-2 shows the given Auto name with the delegated specialist", async () => {
    await using screen = await render(
      <ThreadCoordinator thread={delegatedAutoThread} autoName="Ada" />,
    );
    await expect
      .element(screen.getByLabelText("Coordinating agent: Ada · Athena"))
      .toHaveTextContent("Ada · Athena");
  });

  it("#1271/AC-3 shows the fallback Auto name with the delegated specialist", async () => {
    await using screen = await render(<ThreadCoordinator thread={delegatedAutoThread} />);
    await expect
      .element(screen.getByLabelText("Coordinating agent: Ahrena Auto · Athena"))
      .toHaveTextContent("Ahrena Auto · Athena");
  });
});
