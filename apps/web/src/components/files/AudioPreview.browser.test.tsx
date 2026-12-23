import { StrictMode } from "react";
import { describe, expect, it } from "vite-plus/test";
import { cdp } from "vite-plus/test/browser";

import { render } from "../../../test/render";
import { AudioPreview } from "./AudioPreview";

describe("AudioPreview", () => {
  it("cancels the metadata request when an audio chip closes", async () => {
    const session = cdp();
    const requestIds: string[] = [];
    const requested = Promise.withResolvers<string>();
    const canceled = Promise.withResolvers<string>();
    const sent = (event: { requestId: string; request: { url: string } }) => {
      if (event.request.url.includes("/__test-pending/")) {
        requestIds.push(event.requestId);
        requested.resolve(event.requestId);
      }
    };
    const failed = (event: { requestId: string; canceled?: boolean }) => {
      if (event.canceled && requestIds.includes(event.requestId)) canceled.resolve(event.requestId);
    };
    session.on("Network.requestWillBeSent", sent);
    session.on("Network.loadingFailed", failed);
    await session.send("Network.enable");
    try {
      await using screen = await render(
        <StrictMode>
          <AudioPreview src="/__test-pending/audio.mp3" name="audio.mp3" compact />
        </StrictMode>,
      );
      const requestId = await requested.promise;
      await screen.unmount();
      expect(await canceled.promise).toBe(requestId);
      expect(requestIds).toEqual([requestId]);
    } finally {
      session.off("Network.requestWillBeSent", sent);
      session.off("Network.loadingFailed", failed);
      await session.send("Network.disable");
    }
  });
});
