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
import {
  AllModelsButton,
  LocalModelGroup,
  LocalModelMessage,
  LocalModelTriggerValue,
  useTranscribeWithDescription,
  type TranscribeWithHelper,
} from "./LocalModelChoices";
import type { LocalModelGroupState, LocalModelOption } from "./LocalModelChoices.logic";

const WHISPER = "Whisper Large v3 Turbo";
const NEMOTRON = "Nemotron Streaming 3.5";
// The catalog's byte counts; the app shows them as 845 MB and 716 MB.
const MODELS: readonly LocalModelOption[] = [
  { value: "local:whisper", name: WHISPER, size: 886_000_000, installed: false },
  { value: "local:nemotron", name: NEMOTRON, size: 751_000_000, installed: true },
];
// The wireframe's approved decisions leave two names that WCAG 2.5.3 (label in name) wants to contain
// the visible text: an item's name is the catalog name while its visible text adds the hint, and the
// `All models` button is named `Browse all transcription models`. Left to the design owner to decide.
const LABEL_IN_NAME = (selector: string) => ({ rule: "label-content-name-mismatch", selector });
const READY: LocalModelGroupState = { kind: "ready", downloading: false };

/** The `Transcribe with` list around the groups under test: Off and Apple Speech are today's items. */
function TranscribeWithList(props: {
  readonly value?: string;
  readonly onValueChange?: (value: string | null) => void;
  readonly triggerValue?: ReactNode;
  readonly children?: ReactNode;
}) {
  return (
    <Select value={props.value ?? "device"} onValueChange={props.onValueChange}>
      <SelectTrigger aria-label="Transcribe with">
        <SelectValue>{props.triggerValue}</SelectValue>
      </SelectTrigger>
      <SelectPopup>
        <SelectItem value="off">Off</SelectItem>
        <SelectGroup>
          <SelectGroupLabel>On this Mac</SelectGroupLabel>
          <SelectItem value="device">Apple Speech</SelectItem>
        </SelectGroup>
        {props.children}
        <SelectGroup>
          <SelectGroupLabel>On an environment</SelectGroupLabel>
          <SelectItem value="environment:studio">Studio</SelectItem>
        </SelectGroup>
      </SelectPopup>
    </Select>
  );
}

const trigger = () => page.getByRole("combobox", { name: "Transcribe with" });
const option = (name: string) => page.getByRole("option", { name, exact: true });

describe("LocalModelGroup", () => {
  it("lists both models right after Apple Speech, with size and downloaded state", async () => {
    await using _screen = await render(
      <TranscribeWithList>
        <LocalModelGroup environmentLabel={null} state={READY} models={MODELS} />
      </TranscribeWithList>,
    );
    await userEvent.click(trigger());
    await expect.element(page.getByText("Local models", { exact: true })).toBeVisible();
    const options = page.getByRole("option");
    await expect.element(options).toHaveLength(5);
    await expect.element(options.nth(1)).toHaveTextContent("Apple Speech");
    await expect.element(options.nth(2)).toHaveAccessibleName(WHISPER);
    await expect.element(options.nth(3)).toHaveAccessibleName(NEMOTRON);
    await expect.element(options.nth(4)).toHaveTextContent("Studio");
    await expect.element(option(WHISPER)).toHaveAccessibleDescription("845 MB · Not downloaded");
    await expect.element(option(NEMOTRON)).toHaveAccessibleDescription("716 MB · Downloaded");
    expect(await auditAccessibility(document.body, [LABEL_IN_NAME('[role="option"]')])).toEqual([]);
  });

  it("reports the model that is picked, once", async () => {
    const onValueChange = vi.fn();
    await using _screen = await render(
      <TranscribeWithList onValueChange={onValueChange}>
        <LocalModelGroup environmentLabel={null} state={READY} models={MODELS} />
      </TranscribeWithList>,
    );
    await userEvent.click(trigger());
    await userEvent.click(option(NEMOTRON));
    expect(onValueChange).toHaveBeenCalledOnce();
    expect(onValueChange.mock.calls[0]?.[0]).toBe("local:nemotron");
  });

  it("names the environment when there are several, with skeleton hints while one loads and the reason when one cannot run models", async () => {
    await using _screen = await render(
      <TranscribeWithList>
        <LocalModelGroup environmentLabel="Studio" state={READY} models={MODELS} />
        <LocalModelGroup
          environmentLabel="Laptop"
          state={{ kind: "loading" }}
          models={MODELS.map((model) => ({ ...model, value: `laptop:${model.value}` }))}
        />
        <LocalModelGroup
          environmentLabel="Pi"
          state={{ kind: "unsupported" }}
          models={MODELS.map((model) => ({ ...model, value: `pi:${model.value}` }))}
        />
      </TranscribeWithList>,
    );
    await userEvent.click(trigger());
    await expect.element(page.getByText("Local models on Studio")).toBeVisible();
    await expect.element(page.getByText("Local models on Laptop")).toBeVisible();
    await expect.element(page.getByText("Local models on Pi")).toBeVisible();
    const laptop = page.getByRole("group", { name: "Local models on Laptop" });
    await expect
      .element(laptop.getByRole("option").first())
      .toHaveAttribute("aria-disabled", "true");
    expect(document.querySelectorAll('[data-slot="skeleton"]')).toHaveLength(2);
    const pi = page.getByRole("group", { name: "Local models on Pi" });
    await expect.element(pi.getByRole("option").first()).toHaveAttribute("aria-disabled", "true");
    await expect
      .element(pi.getByRole("option").first())
      .toHaveAccessibleDescription("Not available on this environment");
    // Apple Speech and the environment choices stay selectable.
    await expect.element(option("Apple Speech")).not.toHaveAttribute("aria-disabled", "true");
    await expect.element(option("Studio")).not.toHaveAttribute("aria-disabled", "true");
    expect(await auditAccessibility(document.body, [LABEL_IN_NAME('[role="option"]')])).toEqual([]);
  });

  it("disables the models while a download runs and leaves the other choices selectable", async () => {
    const onValueChange = vi.fn();
    await using _screen = await render(
      <TranscribeWithList onValueChange={onValueChange} value="off">
        <LocalModelGroup
          environmentLabel={null}
          state={{ kind: "ready", downloading: true }}
          models={MODELS}
        />
      </TranscribeWithList>,
    );
    await userEvent.click(trigger());
    for (const [name, hint] of [
      [WHISPER, "845 MB · Wait for the current download"],
      [NEMOTRON, "716 MB · Wait for the current download"],
    ] as const) {
      await expect.element(option(name)).toHaveAttribute("aria-disabled", "true");
      await expect.element(option(name)).toHaveAccessibleDescription(hint);
    }
    await userEvent.click(option("Apple Speech"));
    expect(onValueChange.mock.calls.map(([value]) => value)).toEqual(["device"]);
  });
});

describe("LocalModelMessage", () => {
  it("shows the progress, the sentence about the choice, and cancels", async () => {
    const onCancel = vi.fn();
    await using screen = await render(
      <LocalModelMessage
        kind="downloading"
        name={WHISPER}
        size={886_000_000}
        downloaded={221_500_000}
        verifying={false}
        canCancel
        onCancel={onCancel}
      />,
    );
    await expect
      .element(
        screen.getByText(
          `Downloading ${WHISPER} (845 MB). It becomes your choice when the download finishes.`,
        ),
      )
      .toBeVisible();
    await expect.element(screen.getByText("25% downloaded")).toBeVisible();
    await expect
      .element(screen.getByRole("progressbar", { name: `${WHISPER} download progress` }))
      .toHaveAttribute("aria-valuenow", "25");
    expect(await auditAccessibility(screen.container)).toEqual([]);
    await userEvent.click(screen.getByRole("button", { name: `Cancel ${WHISPER} download` }));
    expect(onCancel).toHaveBeenCalledOnce();
  });

  it("says Verifying while the file is checked", async () => {
    await using screen = await render(
      <LocalModelMessage
        kind="downloading"
        name={WHISPER}
        size={886_000_000}
        downloaded={886_000_000}
        verifying
        canCancel
        onCancel={vi.fn()}
      />,
    );
    await expect.element(screen.getByText("Verifying download…")).toBeVisible();
    expect(await auditAccessibility(screen.container)).toEqual([]);
  });

  it.each([
    { previousChoice: NEMOTRON, sentence: `Download cancelled. ${NEMOTRON} is still selected.` },
    { previousChoice: null, sentence: "Download cancelled. Nothing was changed." },
  ])("says a cancelled download changed nothing ($previousChoice)", async (row) => {
    await using screen = await render(
      <LocalModelMessage kind="cancelled" previousChoice={row.previousChoice} />,
    );
    await expect.element(screen.getByText(row.sentence, { exact: true })).toBeVisible();
    expect(await auditAccessibility(screen.container)).toEqual([]);
  });

  it.each([
    {
      reason: "unreachable",
      sentence: `Could not download ${WHISPER}: the environment could not be reached. ${NEMOTRON} is still selected.`,
    },
    {
      reason: "verification",
      sentence: `Could not download ${WHISPER}: the file did not pass verification. ${NEMOTRON} is still selected.`,
    },
    {
      reason: "other",
      sentence: `Could not download ${WHISPER}: something went wrong. ${NEMOTRON} is still selected.`,
    },
  ] as const)(
    "tells a failed download ($reason) in a closed sentence, with Try again",
    async (row) => {
      const onRetry = vi.fn();
      await using screen = await render(
        <LocalModelMessage
          kind="failed"
          name={WHISPER}
          reason={row.reason}
          previousChoice={NEMOTRON}
          onRetry={onRetry}
        />,
      );
      // Only the sentence and the button: no error text or response body from the call reaches the user.
      expect(screen.container.textContent).toBe(`${row.sentence}Try again`);
      expect(await auditAccessibility(screen.container)).toEqual([]);
      await userEvent.click(screen.getByRole("button", { name: "Try again" }));
      expect(onRetry).toHaveBeenCalledOnce();
    },
  );

  it("says nothing was changed when a failed download had no previous choice", async () => {
    await using screen = await render(
      <LocalModelMessage
        kind="failed"
        name={WHISPER}
        reason="other"
        previousChoice={null}
        onRetry={vi.fn()}
      />,
    );
    await expect
      .element(
        screen.getByText(
          `Could not download ${WHISPER}: something went wrong. Nothing was changed.`,
        ),
      )
      .toBeVisible();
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
    const button = screen.getByRole("button", { name: "Browse all transcription models" });
    await expect.element(button).toHaveTextContent("All models");
    expect(await auditAccessibility(screen.container, [LABEL_IN_NAME("button")])).toEqual([]);
    await userEvent.click(button);
    await expect.element(page.getByRole("region", { name: "Transcription models" })).toHaveFocus();
  });
});

describe("trigger and helper", () => {
  function Helper(props: { readonly helper: TranscribeWithHelper }) {
    return <p>{useTranscribeWithDescription(props.helper)}</p>;
  }

  it("shows the chosen model's name in the trigger", async () => {
    await using screen = await render(
      <TranscribeWithList
        value="local:nemotron"
        triggerValue={<LocalModelTriggerValue name={NEMOTRON} />}
      />,
    );
    await expect.element(trigger()).toHaveTextContent(NEMOTRON);
    expect(await auditAccessibility(screen.container)).toEqual([]);
  });

  it.each([
    { helper: { kind: "default" }, text: "Where your speech is turned into text." },
    {
      helper: { kind: "runs-on", modelName: NEMOTRON, environmentLabel: "Studio" },
      text: `${NEMOTRON} runs on Studio.`,
    },
    {
      helper: {
        kind: "unsupported",
        environmentLabel: "Pi",
        reason: "voice transcription is not available on linux-riscv64",
      },
      text: "Pi can’t transcribe audio locally: voice transcription is not available on linux-riscv64. Apple Speech and cloud providers still work.",
    },
  ] as const)("words the helper for $helper.kind", async ({ helper, text }) => {
    await using screen = await render(<Helper helper={helper} />);
    await expect.element(screen.getByText(text, { exact: true })).toBeVisible();
  });
});
