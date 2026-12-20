import { runSsmProxy, type SsmProxyDeps } from "./SsmProxyClient.ts";

export interface LauncherInput {
  readonly uid: number | undefined;
  readonly argv: ReadonlyArray<string>;
  readonly variables: Readonly<Record<string, string | undefined>>;
}

/** The launcher sets the socket and the plugin path; no credential is ever set. */
export async function runFromLauncher(
  input: LauncherInput,
  plumbing: Pick<SsmProxyDeps, "ask" | "runPlugin" | "stderr">,
): Promise<number> {
  const socketPath = input.variables.AHRENA_SSM_SOCKET;
  const pluginPath = input.variables.AHRENA_SSM_PLUGIN;
  if (input.uid === undefined || socketPath === undefined || pluginPath === undefined) {
    plumbing.stderr("ssm-proxy must be started by the Ahrena Code launcher.\n");
    return 64;
  }
  return runSsmProxy(input.argv, {
    ...plumbing,
    uid: input.uid,
    socketPath,
    pluginPath,
    baseEnv: input.variables,
  });
}
