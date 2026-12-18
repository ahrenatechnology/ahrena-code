import type { ReactNode } from "react";
import { describe, expect, it, vi } from "vite-plus/test";
import { page, userEvent } from "vite-plus/test/browser";

import "~/index.css";
import { auditAccessibility } from "../../../test/axe";
import { render } from "../../../test/render";
import {
  Select,
  SelectGroup,
  SelectGroupLabel,
  SelectItem,
  SelectPopup,
  SelectTrigger,
  SelectValue,
} from "../ui/select";
import { AllModelsButton, LocalModelGroup, LocalModelMessage } from "./LocalModelChoices";
import type { LocalModelGroupState, LocalModelOption } from "./LocalModelChoices.logic";

const WHISPER = "Whisper Large v3 Turbo";
const NEMOTRON = "Nemotron Streaming 3.5";
const MODELS: readonly LocalModelOption[] = [
  { value: "local:whisper", name: WHISPER, size: 886_000_000, installed: false },
  { value: "local:nemotron", name: NEMOTRON, size: 751_000_000, installed: true },
];
// An item is named by the catalog name; its visible text adds the size and state hint.
const ITEM_NAME_IS_THE_MODEL = {
  rule: "label-content-name-mismatch",
  selector: '[role="option"]',
};

function TranscribeWithList(props: {
  readonly onValueChange: (value: string | null) => void;
  readonly children: ReactNode;
}) {
  return (
    <Select value="off" onValueChange={props.onValueChange}>
      <SelectTrigger aria-label="Transcribe with">
        <SelectValue />
      </SelectTrigger>
      <SelectPopup>
        <SelectItem value="off">Off</SelectItem>
        <SelectGroup>
          <SelectGroupLabel>On this Mac</SelectGroupLabel>
          <SelectItem value="device">Apple Speech</SelectItem>
        </SelectGroup>
        {props.children}
      </SelectPopup>
    </Select>
  );
}

async function openList(state: LocalModelGroupState) {
  const onValueChange = vi.fn();
  await using stack = new AsyncDisposableStack();
  stack.use(
    await render(
      <TranscribeWithList onValueChange={onValueChange}>
        <LocalModelGroup environmentLabel={null} state={state} models={MODELS} />
      </TranscribeWithList>,
    ),
  );
  await userEvent.click(page.getByRole("combobox", { name: "Transcribe with" }));
  return { screen: stack.move(), onValueChange };
}

describe("LocalModelGroup", () => {
  it("lets the Builder pick a model from the list", async () => {
    const { screen, onValueChange } = await openList({ kind: "ready", downloading: false });
    await using _screen = screen;
    expect(await auditAccessibility(document.body, [ITEM_NAME_IS_THE_MODEL])).toEqual([]);
    await userEvent.click(page.getByRole("option", { name: NEMOTRON, exact: true }));
    expect(onValueChange.mock.calls.map(([value]) => value)).toEqual(["local:nemotron"]);
  });

  it("keeps a second download from starting while one runs", async () => {
    const { screen, onValueChange } = await openList({ kind: "ready", downloading: true });
    await using _screen = screen;
    for (const name of [WHISPER, NEMOTRON]) {
      await expect
        .element(page.getByRole("option", { name, exact: true }))
        .toHaveAttribute("aria-disabled", "true");
    }
    await userEvent.click(page.getByRole("option", { name: "Apple Speech", exact: true }));
    expect(onValueChange.mock.calls.map(([value]) => value)).toEqual(["device"]);
  });
});

describe("LocalModelMessage", () => {
  it.each([
    {
      kind: "downloading",
      message: (
        <LocalModelMessage
          kind="downloading"
          name={WHISPER}
          size={886_000_000}
          downloaded={221_500_000}
          verifying={false}
          canCancel
          onCancel={vi.fn()}
        />
      ),
    },
    {
      kind: "cancelled",
      message: <LocalModelMessage kind="cancelled" previousChoice={NEMOTRON} />,
    },
    {
      kind: "failed",
      message: (
        <LocalModelMessage
          kind="failed"
          name={WHISPER}
          reason="unreachable"
          previousChoice={NEMOTRON}
          onRetry={vi.fn()}
        />
      ),
    },
  ])("has no accessibility violations while $kind", async ({ message }) => {
    await using screen = await render(message);
    expect(await auditAccessibility(screen.container)).toEqual([]);
  });

  it("tells a failed download in a closed sentence and offers Try again", async () => {
    await using screen = await render(
      <LocalModelMessage
        kind="failed"
        name={WHISPER}
        reason="verification"
        previousChoice={NEMOTRON}
        onRetry={vi.fn()}
      />,
    );
    // The sentence and the button are all the Builder reads: no error text or response body.
    expect(screen.container.textContent).toBe(
      `Could not download ${WHISPER}: the file did not pass verification. ${NEMOTRON} is still selected.Try again`,
    );
  });
});

describe("AllModelsButton", () => {
  it("moves focus to the Models row", async () => {
    await using screen = await render(
      <div>
        <AllModelsButton />
        <section id="speech-models" tabIndex={-1} aria-label="Transcription models">
          Models
        </section>
      </div>,
    );
    await userEvent.click(screen.getByRole("button", { name: "All models" }));
    await expect.element(page.getByRole("region", { name: "Transcription models" })).toHaveFocus();
  });
});
