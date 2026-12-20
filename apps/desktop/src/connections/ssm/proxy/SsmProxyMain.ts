import { askAgent, makePluginRunner } from "./SsmProxyClient.ts";
import { runFromLauncher } from "./SsmProxyEntry.ts";

// The entry `ssh` starts as a `ProxyCommand`, under the app's own Node, through the launcher.
void runFromLauncher(
  { uid: process.getuid?.(), argv: process.argv.slice(2), variables: process.env },
  {
    ask: askAgent,
    runPlugin: makePluginRunner("inherit"),
    stderr: (text) => void process.stderr.write(text),
  },
).then((code) => process.exit(code));
