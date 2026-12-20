export interface TagCount {
  readonly tag: string;
  readonly count: number;
}

export interface TaggedThread {
  readonly tags?: ReadonlyArray<string> | undefined;
}

const SUGGESTION_LIMIT = 6;

/** Most chats a flat sidebar search lists, for a title match and for a tag match alike. */
export const THREAD_SEARCH_RESULT_LIMIT = 50;

/** The first `limit` chats, and how many more there are. */
export function capThreadList<T>(
  threads: ReadonlyArray<T>,
  limit: number,
): { readonly shown: T[]; readonly hiddenCount: number } {
  return { shown: threads.slice(0, limit), hiddenCount: Math.max(0, threads.length - limit) };
}

/**
 * `#tag` filters only when the search starts with `#`; the whole rest, spaces included, is the
 * tag. A `#` anywhere else is plain text.
 */
export function parseThreadTagQuery(query: string): { readonly tag: string } | null {
  const text = query.trimStart();
  return text.startsWith("#") ? { tag: text.slice(1).trim() } : null;
}

/** The threads carrying exactly `tag`, case-sensitive. An empty tag matches none. */
export function threadsWithTag<T extends TaggedThread>(
  threads: ReadonlyArray<T>,
  tag: string,
): T[] {
  return tag === "" ? [] : threads.filter((thread) => thread.tags?.includes(tag) === true);
}

/** Each tag with the number of threads carrying it, most used first, then by name. */
export function countThreadTags(threads: ReadonlyArray<TaggedThread>): TagCount[] {
  const counts = new Map<string, number>();
  for (const thread of threads) {
    for (const tag of thread.tags ?? []) counts.set(tag, (counts.get(tag) ?? 0) + 1);
  }
  return [...counts]
    .map(([tag, count]) => ({ tag, count }))
    .sort((left, right) => right.count - left.count || left.tag.localeCompare(right.tag));
}

function containsIgnoringCase(tag: string, needle: string): boolean {
  return tag.toLowerCase().includes(needle.toLowerCase());
}

/** The tags that contain `tag` in any case, or all of them when none do. */
export function tagsNear(counts: ReadonlyArray<TagCount>, tag: string): TagCount[] {
  const near = tag === "" ? [] : counts.filter((entry) => containsIgnoringCase(entry.tag, tag));
  return near.length > 0 ? near : [...counts];
}

/** A known tag that is `value` in another case, unless `value` itself is already known. */
export function tagCaseVariant(value: string, known: Iterable<string>): string | null {
  const lower = value.toLowerCase();
  let variant: string | null = null;
  for (const tag of known) {
    if (tag === value) return null;
    if (variant === null && tag.toLowerCase() === lower) variant = tag;
  }
  return variant;
}

/** Tags other chats use, narrowed by the draft, minus the chat's own and the in-flight ones. */
export function suggestThreadTags(
  counts: ReadonlyArray<TagCount>,
  input: {
    readonly draft: string;
    readonly held: ReadonlyArray<string>;
    readonly pending: ReadonlyArray<string>;
  },
): TagCount[] {
  const needle = input.draft.trim();
  return counts
    .filter(
      ({ tag }) =>
        !input.held.includes(tag) &&
        !input.pending.includes(tag) &&
        containsIgnoringCase(tag, needle),
    )
    .slice(0, SUGGESTION_LIMIT);
}
