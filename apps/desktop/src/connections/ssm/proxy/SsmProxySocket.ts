// oxlint-disable-next-line effecttsgo/node-builtin-import -- the guard runs in the proxy process too, which has no Effect runtime
import * as NodeFS from "node:fs";
// oxlint-disable-next-line effecttsgo/node-builtin-import -- pure path joining
import * as NodePath from "node:path";

export type DirectoryVerdict = "ok" | "missing" | "not-directory" | "wrong-owner" | "too-open";

export interface SocketLocationInput {
  readonly baseDir: string;
  readonly uid: number;
  readonly tmpRoot: string;
  /** `$XDG_RUNTIME_DIR` on Linux: tried before the temporary directory. */
  readonly runtimeDir?: string | undefined;
}

export interface SocketLocation {
  readonly directory: string;
  readonly socketPath: string;
}

/** A Unix socket path must fit in `sun_path`: 104 bytes on macOS, 108 on Linux. */
const MAX_SOCKET_PATH = 100;
const SOCKET_NAME = "ssm-proxy.sock";

/**
 * The directory that holds the socket, and the socket in it. It sits beside the app's own data;
 * when that path is too long for a socket it moves to a directory named for the user.
 */
export function socketLocation(input: SocketLocationInput): SocketLocation {
  const beside = NodePath.join(input.baseDir, "run");
  const socketPath = NodePath.join(beside, SOCKET_NAME);
  if (socketPath.length <= MAX_SOCKET_PATH) return { directory: beside, socketPath };
  const directory = NodePath.join(input.runtimeDir ?? input.tmpRoot, `ahrena-ssm-${input.uid}`);
  return { directory, socketPath: NodePath.join(directory, SOCKET_NAME) };
}

/** What a directory must be before a credential crosses a socket in it. */
export function verifyDirectory(directory: string, uid: number): DirectoryVerdict {
  let stat: NodeFS.Stats;
  try {
    stat = NodeFS.lstatSync(directory);
  } catch {
    // Absent or unreadable: nothing can listen there, so the caller treats it as not running.
    return "missing";
  }
  if (!stat.isDirectory()) return "not-directory";
  if (stat.uid !== uid) return "wrong-owner";
  return (stat.mode & 0o077) === 0 ? "ok" : "too-open";
}

/**
 * The app's side: creates the directory when it is absent, tightens one it owns that was left
 * open, and refuses one it does not own or one that is a link.
 */
export function prepareDirectory(directory: string, uid: number): DirectoryVerdict {
  try {
    NodeFS.mkdirSync(directory, { recursive: true, mode: 0o700 });
    const first = verifyDirectory(directory, uid);
    if (first !== "too-open") return first;
    NodeFS.chmodSync(directory, 0o700);
    return verifyDirectory(directory, uid);
  } catch {
    // The directory could not be made or tightened: the agent does not serve.
    return "missing";
  }
}
