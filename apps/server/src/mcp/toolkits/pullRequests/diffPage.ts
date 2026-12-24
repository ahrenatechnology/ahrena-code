/** A page is small enough to sit in a model's context beside the work. */
export const DIFF_PAGE_CHARS = 60_000;

/** The files of a unified diff at `path`, a file or a directory. */
export function diffOfPath(patch: string, path: string): string {
  return patch
    .split(/^(?=diff --git )/m)
    .filter((file) => {
      const header = file.slice(0, file.indexOf("\n"));
      const names = /^diff --git "?a\/(.*?)"? "?b\/(.*?)"?$/.exec(header)?.slice(1) ?? [];
      return names.some((name) => name === path || name.startsWith(`${path}/`));
    })
    .join("");
}

/** The page of `patch` starting at `offset`, cut after a whole line, and where the next starts. */
export function diffPage(
  patch: string,
  offset: number,
): { readonly text: string; readonly nextOffset: number | null } {
  const rest = patch.slice(offset);
  if (rest.length <= DIFF_PAGE_CHARS) return { text: rest, nextOffset: null };
  const lineEnd = rest.lastIndexOf("\n", DIFF_PAGE_CHARS - 1);
  const length = lineEnd === -1 ? DIFF_PAGE_CHARS : lineEnd + 1;
  return { text: rest.slice(0, length), nextOffset: offset + length };
}
