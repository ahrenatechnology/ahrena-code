import { describe, expect, it } from "vite-plus/test";
import { page } from "vite-plus/test/browser";

// The stacking levels come from the app's styles. (#286)
import "~/index.css";

import { render } from "../../../test/render";
import { Sheet, SheetPopup, SheetTitle } from "./sheet";

// A dialog's viewport sits at z-50 (see dialog.tsx); a sheet opened from inside one must match it. (#286)
const DIALOG_LEVEL = "50";

function zIndexOf(slot: "sheet-backdrop" | "sheet-viewport"): string {
  const element = document.querySelector(`[data-slot="${slot}"]`);
  if (element === null) throw new Error(`No element with data-slot="${slot}" is mounted.`);
  return getComputedStyle(element).zIndex;
}

describe("Sheet layer", () => {
  it("#286/AC-1 stacks at the sheet level by default", async () => {
    await using _screen = await render(
      <Sheet open>
        <SheetPopup>
          <SheetTitle>Panel</SheetTitle>
        </SheetPopup>
      </Sheet>,
    );
    await expect.element(page.getByRole("dialog", { name: "Panel" })).toBeVisible();

    const sheetLevel = getComputedStyle(document.documentElement)
      .getPropertyValue("--z-sheet")
      .trim();
    expect(sheetLevel).not.toBe("");
    expect(zIndexOf("sheet-backdrop")).toBe(sheetLevel);
    expect(zIndexOf("sheet-viewport")).toBe(sheetLevel);
  });

  it("#286/AC-1 stacks with dialogs when layer is dialog, backdrop and viewport together", async () => {
    await using _screen = await render(
      <Sheet open>
        <SheetPopup layer="dialog">
          <SheetTitle>Panel</SheetTitle>
        </SheetPopup>
      </Sheet>,
    );
    await expect.element(page.getByRole("dialog", { name: "Panel" })).toBeVisible();

    expect(zIndexOf("sheet-backdrop")).toBe(DIALOG_LEVEL);
    expect(zIndexOf("sheet-viewport")).toBe(DIALOG_LEVEL);
  });
});
