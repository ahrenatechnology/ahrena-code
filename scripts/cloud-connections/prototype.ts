// @effect-diagnostics nodeBuiltinImport:off globalTimers:off globalFetch:off - native fixture harness owns disposable children and unauthenticated loopback probes.
import * as NodeChildProcess from "node:child_process";
import * as NodeURL from "node:url";
import { planTunnel, type CloudTarget } from "./plan.ts";
import { assessVpnPlacement } from "./isolation.ts";

export async function openFixtureTunnel(input: {
  target: CloudTarget;
  environmentId: string;
  reportedEnvironmentId?: string;
}) {
  planTunnel({ ...input, localPort: 40000, remotePort: 3773 });
  const child = NodeChildProcess.spawn(
    process.execPath,
    [
      NodeURL.fileURLToPath(new URL("../fixtures/cloud-tunnel/worker.js", import.meta.url)),
      input.reportedEnvironmentId ?? input.environmentId,
    ],
    { stdio: ["ignore", "pipe", "ignore"], env: {} },
  );
  let exited = false;
  const exit = new Promise<void>((resolve) =>
    child.once("close", () => {
      exited = true;
      resolve();
    }),
  );
  const close = async () => {
    if (!exited) child.kill("SIGTERM");
    const timer = setTimeout(() => {
      if (!exited) child.kill("SIGKILL");
    }, 1000);
    try {
      await exit;
    } finally {
      clearTimeout(timer);
    }
  };
  try {
    const localPort = await new Promise<number>((resolve, reject) => {
      let text = "";
      const timer = setTimeout(() => reject(new Error("Fixture readiness timed out")), 5000);
      const finish = (error?: Error, value?: number) => {
        clearTimeout(timer);
        child.stdout.removeAllListeners("data");
        if (error) reject(error);
        else resolve(value!);
      };
      child.once("error", () => finish(new Error("Fixture could not start")));
      child.once("exit", () => finish(new Error("Fixture exited")));
      child.stdout.on("data", (chunk: Buffer) => {
        text += chunk.toString("utf8");
        if (text.length > 4096) return finish(new Error("Fixture response exceeded limit"));
        if (!text.includes("\n")) return;
        try {
          const value: unknown = JSON.parse(text.trim());
          if (
            !value ||
            typeof value !== "object" ||
            !("port" in value) ||
            typeof value.port !== "number" ||
            !Number.isInteger(value.port) ||
            value.port < 1024 ||
            value.port > 65535
          )
            throw new Error();
          finish(undefined, value.port);
        } catch {
          finish(new Error("Invalid fixture response"));
        }
      });
    });
    const httpBaseUrl = `http://127.0.0.1:${localPort}`;
    const verify = async () => {
      if (exited) throw new Error("Tunnel closed; no fallback route");
      const response = await fetch(`${httpBaseUrl}/.well-known/t3/environment`, {
        redirect: "error",
        signal: AbortSignal.timeout(2000),
      });
      const descriptor: unknown = await response.json();
      if (
        !response.ok ||
        !descriptor ||
        typeof descriptor !== "object" ||
        !("environmentId" in descriptor) ||
        descriptor.environmentId !== input.environmentId
      )
        throw new Error("Environment identity mismatch");
      return input.environmentId;
    };
    await verify();
    return {
      simulation: true as const,
      kernelIsolation: false as const,
      provider: input.target.provider,
      environmentId: input.environmentId,
      httpBaseUrl,
      plan: planTunnel({ ...input, localPort, remotePort: 3773 }),
      verify,
      close,
    };
  } catch (error) {
    await close();
    throw error;
  }
}

if (process.argv[1] === NodeURL.fileURLToPath(import.meta.url)) {
  const targets: CloudTarget[] = [
    {
      provider: "aws",
      profile: "qa-atlas",
      accountId: "111111111111",
      region: "us-east-1",
      instanceId: "i-11111111111111111",
    },
    {
      provider: "gcp",
      account: "qa@example.test",
      project: "qa-orbit",
      zone: "us-central1-a",
      instance: "orbit",
    },
  ];
  const sessions: Awaited<ReturnType<typeof openFixtureTunnel>>[] = [];
  try {
    for (const [index, target] of targets.entries())
      sessions.push(await openFixtureTunnel({ target, environmentId: `fixture-${index}` }));
    process.stdout.write(
      JSON.stringify(
        assessVpnPlacement(
          sessions.map((session) => ({
            environmentId: session.environmentId,
            executionHost: "local",
            routes: ["10.0.0.0/8"],
            dnsDomains: ["corp.test"],
          })),
        ),
      ) + "\n",
    );
    process.stdout.write(
      JSON.stringify(
        sessions.map(({ provider, environmentId, simulation, kernelIsolation }) => ({
          provider,
          environmentId,
          simulation,
          kernelIsolation,
        })),
        null,
        2,
      ) + "\n",
    );
  } finally {
    await Promise.all(sessions.map((session) => session.close()));
  }
}
