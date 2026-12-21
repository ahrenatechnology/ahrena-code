import { DEFAULT_FRAMEWORK_AGENT } from "@t3tools/contracts";
import type { EnvironmentThreadShell } from "@t3tools/client-runtime/state/models";
import { describe, expect, it } from "vite-plus/test";

import "~/index.css";
import { render } from "../../../test/render";
import { ThreadCoordinator } from "./ThreadCoordinator";

const autoThread = { agentSelection: DEFAULT_FRAMEWORK_AGENT } as EnvironmentThreadShell;

describe("ThreadCoordinator", () => {
  it("shows the fallback name for an Auto chat when no name is given", async () => {
    await using screen = await render(<ThreadCoordinator thread={autoThread} />, {
      locale: "pt-BR",
    });
    await expect
      .element(screen.getByLabelText("Agente coordenador: Ahrena Auto"))
      .toHaveTextContent("Ahrena Auto");
  });

  it("shows the name it is given for an Auto chat, in the text and the label", async () => {
    await using screen = await render(<ThreadCoordinator thread={autoThread} autoName="Ada" />, {
      locale: "pt-BR",
    });
    await expect.element(screen.getByLabelText("Agente coordenador: Ada")).toHaveTextContent("Ada");
  });
});
