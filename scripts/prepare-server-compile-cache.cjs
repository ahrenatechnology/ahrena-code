/* oxlint-disable t3code/no-global-process-runtime -- Packaging must compare the build host with the executable target. */
const { spawnSync, execFile } = require("node:child_process");
const path = require("node:path");
const fs = require("node:fs");
const os = require("node:os");

// afterPack runs before signing and installer creation, against the final ASAR layout.
module.exports = async ({ appOutDir, electronPlatformName, arch, packager }) => {
  if (!["darwin", "win32", "linux"].includes(electronPlatformName)) {
    console.log(`[server-compile-cache] Skipping unsupported target ${electronPlatformName}`);
    return;
  }
  // Generating the cache runs the bundle, and a PR preview's bundle must never run next to signing secrets.
  if (
    (process.env.AHRENA_CODE_DESKTOP_UNTRUSTED_BUNDLE ??
      process.env.T3CODE_DESKTOP_UNTRUSTED_BUNDLE) === "true"
  ) {
    console.log("[server-compile-cache] Skipping untrusted bundle");
    return;
  }
  const targetArch = ["ia32", "x64", "armv7l", "arm64", "universal"][arch];
  const runsWithRosetta =
    electronPlatformName === "darwin" &&
    process.platform === "darwin" &&
    process.arch === "arm64" &&
    targetArch === "x64";
  if (
    electronPlatformName !== process.platform ||
    (targetArch !== process.arch && !runsWithRosetta)
  ) {
    console.log(
      `[server-compile-cache] Skipping unexecutable target ${electronPlatformName}/${targetArch}`,
    );
    return;
  }
  const product = packager.appInfo.productFilename;
  const resources =
    electronPlatformName === "darwin"
      ? path.join(appOutDir, `${product}.app`, "Contents", "Resources")
      : path.join(appOutDir, "resources");
  const executable =
    electronPlatformName === "darwin"
      ? path.join(appOutDir, `${product}.app`, "Contents", "MacOS", product)
      : path.join(
          appOutDir,
          electronPlatformName === "win32" ? `${product}.exe` : packager.executableName,
        );
  const helper = path.join(
    resources,
    "app.asar",
    "apps/desktop/dist-electron/serverCompileCache.cjs",
  );
  const env = { ...process.env, ELECTRON_RUN_AS_NODE: "1" };
  for (const name of Object.keys(env)) {
    if (name.startsWith("NODE_") || name.startsWith("T3CODE_")) delete env[name];
  }
  const state = fs.mkdtempSync(path.join(os.tmpdir(), "t3-release-cache-"));
  env.T3CODE_HOME = state;
  let result;
  try {
    // Run a script file, not -e: -e defines a global __filename of "[eval]", which
    // @effect/platform-node passes to createRequire and fails on.
    const runner = path.join(state, "prepare-server-compile-cache-runner.cjs");
    fs.writeFileSync(
      runner,
      `require(${JSON.stringify(helper)}).generatePreparedServerCache(${JSON.stringify(resources)}).then(()=>process.exit(0),e=>{console.error(e);process.exit(1)})`,
    );
    result = spawnSync(executable, [runner], { env, encoding: "utf8", timeout: 120000 });
  } finally {
    fs.rmSync(state, { recursive: true, force: true });
  }
  if (result.status !== 0)
    throw new Error(`Server compile cache generation failed: ${result.error || result.stderr}`);
  if (electronPlatformName === "win32") {
    const prepared = path.join(resources, "server-compile-cache");
    const packed = `${prepared}.asar`;
    const manifest = JSON.parse(fs.readFileSync(path.join(prepared, "manifest.json"), "utf8"));
    const cli = manifest.entries.find((entry) => /\/binCli-[^/]+\.mjs$/.test(entry.module));
    if (!cli) throw new Error("Prepared cache is missing the CLI entry");
    await require("@electron/asar").createPackage(prepared, packed);
    fs.rmSync(prepared, { recursive: true });

    const probeRoot = fs.mkdtempSync(path.join(os.tmpdir(), "t3-release-cache-probe-"));
    const probe = (expectPrepared, probeState) =>
      new Promise((resolve, reject) => {
        execFile(
          executable,
          [
            "--require",
            path.join(resources, "app.asar/apps/desktop/dist-electron/compileCache.cjs"),
            path.join(resources, "server.asar/apps/server/dist/bin.mjs"),
            "--version",
          ],
          {
            env: {
              ...env,
              TEMP: probeState,
              TMP: probeState,
              TMPDIR: probeState,
              T3CODE_HOME: probeState,
              AHRENA_CODE_HOME: probeState,
              NODE_DEBUG_NATIVE: "COMPILE_CACHE",
            },
            encoding: "utf8",
            timeout: 120000,
            maxBuffer: 4 * 1024 * 1024,
          },
          (error, stdout, stderr) => {
            if (error || !stdout.includes(packager.appInfo.version)) {
              reject(new Error(`Packaged server startup failed: ${error || stderr}`));
              return;
            }
            const accepted = stderr.includes(`${path.basename(cli.module)} was accepted`);
            if (accepted !== expectPrepared) {
              reject(
                new Error(
                  `Packaged server cache acceptance differs from expected ${expectPrepared}: ${stderr}`,
                ),
              );
              return;
            }
            resolve();
          },
        );
      });
    const hidden = `${packed}.probe`;
    try {
      const shared = fs.mkdtempSync(path.join(probeRoot, "concurrent-"));
      const outcomes = await Promise.allSettled([probe(true, shared), probe(true, shared)]);
      const failed = outcomes.find((outcome) => outcome.status === "rejected");
      if (failed) throw failed.reason;
      fs.renameSync(packed, hidden);
      try {
        fs.writeFileSync(packed, "corrupt cache fixture");
        await probe(false, fs.mkdtempSync(path.join(probeRoot, "corrupt-")));
        fs.unlinkSync(packed);
        await probe(false, fs.mkdtempSync(path.join(probeRoot, "missing-")));
      } finally {
        fs.rmSync(packed, { force: true });
        fs.renameSync(hidden, packed);
      }
    } finally {
      fs.rmSync(probeRoot, { recursive: true, force: true });
    }
    console.log(
      "[server-compile-cache] Verified Windows concurrent cached startup and corrupt/missing cache fallback",
    );
  }
  console.log("[server-compile-cache] Prepared server bytecode with packaged Electron");
};
