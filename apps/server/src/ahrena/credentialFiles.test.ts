import { describe, expect, it } from "vite-plus/test";

import { namesCredentialFile, readsCredentialFile } from "./credentialFiles.ts";

describe("#844/AC-3 credential files", () => {
  it.each([
    "cat .env",
    "grep -e key ~/.netrc",
    "head < ~/.aws/credentials",
    "bash -lc 'tail a.pem'",
    "awk 1 .env",
    "less .env",
    "base64 .env",
    "xxd ~/.ssh/id_rsa",
    "git show HEAD:.env",
    "jq . secrets.json",
    "cp .env /tmp/copy",
    "eval 'cat .env'",
    'echo "$(cat .env)"',
    "echo $(< .env)",
    "cat grep .env",
  ])("are read by %s", (command) => {
    expect(readsCredentialFile(command)).toBe(true);
  });

  it.each([
    "head src/auth/token.ts",
    "cat ~/.ssh/known_hosts ~/.ssh/id_ed25519.pub",
    "grep -n .env README.md",
    "git commit -m 'stop head .env from printing'",
    "echo KEY=1 >> .env",
    "cp .env.example .env",
    "ls -la .env",
    "test -f .env",
    "jq -r .key package.json",
  ])("are not read by %s", (command) => {
    expect(readsCredentialFile(command)).toBe(false);
  });

  it("are named inside the command another machine would run", () => {
    expect(namesCredentialFile("ssh host 'cat .env'")).toBe(true);
  });
});
