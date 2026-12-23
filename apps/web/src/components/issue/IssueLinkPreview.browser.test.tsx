import { expect, it, vi } from "vite-plus/test";

// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- the partial mock is the subject: it waits for the original module, so a static import leading back to it never settles.
vi.mock(import("../ChatMarkdown"), async (importOriginal) => ({ ...(await importOriginal()) }));

it("loads chat markdown through a partial mock, with no static import leading back to it", async () => {
  await expect(import("../ChatMarkdown")).resolves.toHaveProperty("default");
});
