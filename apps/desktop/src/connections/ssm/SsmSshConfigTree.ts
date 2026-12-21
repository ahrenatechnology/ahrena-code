import * as Effect from "effect/Effect";
import * as FileSystem from "effect/FileSystem";
import * as Option from "effect/Option";
import * as Path from "effect/Path";
import * as Result from "effect/Result";

export type SshConfigTreeReading =
  | { readonly status: "missing" }
  | { readonly status: "unreadable" }
  | { readonly status: "ok"; readonly text: string };

const MAX_DEPTH = 8;
const MAX_FILE_BYTES = 256_000;
const MAX_TOTAL_BYTES = 1_000_000;
const MAX_MATCHES = 64;

const INCLUDE = /^\s*include(?:\s*=\s*|\s+)(.*)$/i;

const tokensOf = (value: string): ReadonlyArray<string> =>
  [...value.matchAll(/"([^"]*)"|(\S+)/g)].map((match) => match[1] ?? match[2] ?? "");

const isGlob = (segment: string) => /[*?[]/.test(segment);

const NEVER_MATCHES = /(?!)/;

/** A segment's matcher; one that does not build, such as `[z-a]`, matches nothing. */
const segmentMatcher = (segment: string): RegExp => {
  let source = "";
  for (let at = 0; at < segment.length; at += 1) {
    const char = segment[at]!;
    if (char === "*") source += "[^/]*";
    else if (char === "?") source += "[^/]";
    else if (char === "[") {
      const close = segment.indexOf("]", at + 2);
      if (close < 0) source += "\\[";
      else {
        source += `[${segment
          .slice(at + 1, close)
          .replace(/^!/, "^")
          .replace(/\\/g, "\\\\")}]`;
        at = close;
      }
    } else source += char.replace(/[.+^${}()|\\\]]/g, "\\$&");
  }
  try {
    return new RegExp(`^${source}$`);
  } catch {
    return NEVER_MATCHES;
  }
};

interface Budget {
  total: number;
}

/**
 * Reads `~/.ssh/config` with every `Include` spliced in where it stands. Depth, file size and total
 * size are bounded, and a file already on the include chain is not read again, so a cycle or an
 * oversized file ends that branch and never fails the read. Reads files only: nothing in it runs.
 */
export const readSshConfigTree = Effect.fn("readSshConfigTree")(function* (home: string) {
  const fs = yield* FileSystem.FileSystem;
  const path = yield* Path.Path;
  const sshDirectory = path.join(home, ".ssh");
  const budget: Budget = { total: 0 };

  const resolve = (pattern: string): string | null => {
    if (pattern === "~") return home;
    if (pattern.startsWith("~/")) return path.join(home, pattern.slice(2));
    return path.isAbsolute(pattern) ? pattern : path.join(sshDirectory, pattern);
  };

  const expand = Effect.fn("readSshConfigTree.expand")(function* (pattern: string) {
    const resolved = resolve(pattern);
    if (resolved === null) return [] as ReadonlyArray<string>;
    if (!isGlob(resolved)) return [resolved];
    let current: ReadonlyArray<string> = ["/"];
    for (const segment of resolved.split("/").filter((part) => part !== "")) {
      if (!isGlob(segment)) {
        current = current.map((base) => path.join(base, segment));
        continue;
      }
      const matcher = segmentMatcher(segment);
      const next: string[] = [];
      for (const base of current) {
        const names = yield* fs.readDirectory(base).pipe(Effect.orElseSucceed(() => []));
        for (const name of names.toSorted()) {
          if (name.startsWith(".") && !segment.startsWith(".")) continue;
          if (matcher.test(name) && next.length < MAX_MATCHES) next.push(path.join(base, name));
        }
      }
      current = next;
    }
    return current;
  });

  const load: (
    file: string,
    depth: number,
    chain: ReadonlyArray<string>,
  ) => Effect.Effect<ReadonlyArray<string>> = Effect.fn("readSshConfigTree.load")(function* (
    file: string,
    depth: number,
    chain: ReadonlyArray<string>,
  ) {
    const info = yield* fs.stat(file).pipe(Effect.option);
    if (Option.isNone(info) || info.value.type !== "File") return [] as ReadonlyArray<string>;
    const size = Number(info.value.size);
    const limit = depth === 0 ? MAX_TOTAL_BYTES : MAX_FILE_BYTES;
    if (size > limit || budget.total + size > MAX_TOTAL_BYTES) return [];
    const text = yield* fs.readFileString(file).pipe(Effect.option);
    if (Option.isNone(text)) return [];
    budget.total += size;
    const lines: string[] = [];
    for (const line of text.value.split(/\r?\n/)) {
      const include = INCLUDE.exec(line);
      if (include === null) {
        lines.push(line);
        continue;
      }
      if (depth >= MAX_DEPTH) continue;
      for (const pattern of tokensOf(include[1]!)) {
        for (const target of yield* expand(pattern)) {
          if (chain.includes(target) || target === file) continue;
          lines.push(...(yield* load(target, depth + 1, [...chain, file])));
        }
      }
    }
    return lines;
  });

  const main = path.join(sshDirectory, "config");
  const probe = yield* fs.stat(main).pipe(Effect.result);
  if (Result.isFailure(probe)) {
    return probe.failure.reason._tag === "NotFound"
      ? ({ status: "missing" } as const)
      : ({ status: "unreadable" } as const);
  }
  if (probe.success.type !== "File" || Number(probe.success.size) > MAX_TOTAL_BYTES) {
    return { status: "unreadable" } as const;
  }
  const lines = yield* load(main, 0, []);
  return { status: "ok", text: lines.join("\n") } as const;
});
