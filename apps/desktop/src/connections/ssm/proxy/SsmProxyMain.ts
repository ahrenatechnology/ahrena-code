import { askAgent, makePluginRunner, runSsmProxy } from "./SsmProxyClient.ts";

/**
 * The entry the `ahrena-ssm-proxy` launcher runs under the app's own Node: `ssh` starts it as a
 * `ProxyCommand`. The launcher sets the socket and the plugin path; no credential is ever set.
 */
const uid = process.getuid?.();
const socketPath = process.env.AHRENA_SSM_SOCKET;
const pluginPath = process.env.AHRENA_SSM_PLUGIN;

if (uid === undefined || socketPath === undefined || pluginPath === undefined) {
  process.stderr.write("ssm-proxy must be started by the Ahrena Code launcher.\n");
  process.exit(64);
}

void runSsmProxy(process.argv.slice(2), {
  uid,
  socketPath,
  pluginPath,
  baseEnv: process.env,
  ask: askAgent,
  runPlugin: makePluginRunner("inherit"),
  stderr: (text) => void process.stderr.write(text),
}).then((code) => process.exit(code));
