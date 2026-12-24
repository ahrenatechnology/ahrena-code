import { sign, type SignOptions } from "@electron/osx-sign";
import { beforeEach, describe, expect, it, vi } from "vite-plus/test";

import signAppKeepingVpnEngine from "./ahrena-sign-macos.ts";

// oxlint-disable-next-line t3code/no-mock-soup-in-tests -- the signer is a native codesign wrapper; the test only checks the options this hook passes to it.
vi.mock("@electron/osx-sign", () => ({ sign: vi.fn(async () => undefined) }));

const app = "/out/Ahrena Code.app";

const ignoreSeenBySigner = async (callerIgnore?: SignOptions["ignore"]) => {
  await signAppKeepingVpnEngine({ app, ignore: callerIgnore } as SignOptions);
  const [options] = vi.mocked(sign).mock.calls[0]!;
  const ignore = options.ignore;
  if (typeof ignore !== "function") throw new Error("the signer was not given an ignore function");
  return ignore;
};

describe("signAppKeepingVpnEngine", () => {
  beforeEach(() => {
    vi.mocked(sign).mockClear();
  });

  it("leaves the pre-signed engine binaries out of the stock signing", async () => {
    const ignore = await ignoreSeenBySigner();
    expect(ignore(`${app}/Contents/Resources/vpn/openvpn`)).toBe(true);
    expect(ignore(`${app}/Contents/Resources/ssm/session-manager-plugin`)).toBe(true);
  });

  it("#443/AC-1 leaves the pre-signed helper and client out of the stock signing", async () => {
    const ignore = await ignoreSeenBySigner();
    expect(ignore(`${app}/Contents/MacOS/ahrena-vpn-helper`)).toBe(true);
    expect(ignore(`${app}/Contents/MacOS/vpn-helper-client`)).toBe(true);
  });

  it("#696 preserves only the pinned helper paths", async () => {
    const ignore = await ignoreSeenBySigner();
    expect(ignore(`${app}/Contents/Resources/ai-memory/3.7.3/darwin-arm64/ai-memory`)).toBe(true);
    expect(ignore(`${app}/Contents/Resources/other/ai-memory`)).toBe(false);
  });

  it("still signs every other file", async () => {
    const ignore = await ignoreSeenBySigner();
    expect(ignore(`${app}/Contents/MacOS/Ahrena Code`)).toBe(false);
  });

  it("keeps ignoring what the caller's ignore function ignores", async () => {
    const ignore = await ignoreSeenBySigner((filePath) => filePath.endsWith(".skip"));
    expect(ignore(`${app}/Contents/Resources/file.skip`)).toBe(true);
    expect(ignore(`${app}/Contents/Resources/file.keep`)).toBe(false);
  });

  it("passes the rest of the options through", async () => {
    await signAppKeepingVpnEngine({ app } as SignOptions);
    expect(vi.mocked(sign).mock.calls[0]![0].app).toBe(app);
  });
});
