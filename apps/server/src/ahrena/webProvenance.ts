// Pure helpers of Auto's web-fetch checks: when two URLs are the same request, which URLs a text
// hands out, and whether a URL repeats memory text. autoOutcome.ts decides what to do with that.

import { parse as parseDomain } from "tldts";

const HTTP_URL = /^https?:\/\//i;

// Only an unreserved character means the same encoded and plain, so `%2F` and `%26` stay encoded.
const canonicalEncoding = (part: string): string =>
  part.replace(/%([0-9a-f]{2})/gi, (_, hex: string) => {
    const decoded = String.fromCharCode(Number.parseInt(hex, 16));
    return /[a-z0-9\-._~]/i.test(decoded) ? decoded : `%${hex.toUpperCase()}`;
  });

// Null for anything that is not a plain http(s) URL. Userinfo, backslashes and control characters
// are refused because parsers disagree on which host such a URL names.
export function parseWebUrl(raw: string): URL | null {
  const text = raw.trim();
  if (!HTTP_URL.test(text) || /[\u0000-\u001f\u007f\\]/.test(text)) return null;
  if (text.replace(HTTP_URL, "").split(/[/?#]/, 1)[0]?.includes("@")) return null;
  try {
    const url = new URL(text);
    return url.username === "" && url.password === "" ? url : null;
  } catch {
    return null;
  }
}

/**
 * What a server is asked for: host, port, path and query. The scheme and the fragment, which
 * WebFetch does not send, are left out. Null for what is not a plain http(s) URL.
 */
export function urlKey(raw: string): string | null {
  const url = parseWebUrl(raw);
  if (url === null) return null;
  return `${url.host}${canonicalEncoding(url.pathname)}${canonicalEncoding(url.search)}`;
}

const URL_IN_TEXT = /https?:\/\/(?:(?!\]\()[^\s<>"`|])+/gi;

const BARE_DOMAIN =
  /(?<![\p{L}\p{N}_@./:-])(?:[\p{L}\p{N}](?:[\p{L}\p{N}-]*[\p{L}\p{N}])?\.)+\p{L}{2,}(?![\p{L}\p{N}_@-])(?::\d+)?(?:\/[^\s<>"`|]*)?/gu;

const count = (text: string, character: string): number => text.split(character).length - 1;

const CLOSERS: Readonly<Record<string, string>> = { ")": "(", "]": "[", "}": "{" };

// A token from prose with each trailing mark that may be punctuation or markdown taken off in turn,
// a few times only: page text is not trusted, and an endless run of marks must not stall the hook.
function trimmedForms(token: string): string[] {
  const forms = [token];
  let form = token;
  while (forms.length <= 16) {
    const last = form.slice(-1);
    const opener = CLOSERS[last];
    const trailing =
      /[.,;:!?*_~'’”»…]/.test(last) ||
      (opener !== undefined && count(form, last) > count(form, opener));
    if (!trailing) return forms;
    form = form.slice(0, -1);
    forms.push(form);
  }
  return forms;
}

/** Each `http(s)` URL written in a text: the whole token, and its forms without trailing marks. */
export const urlTokensIn = (
  text: string,
): ReadonlyArray<{ readonly whole: string; readonly forms: ReadonlyArray<string> }> =>
  (text.match(URL_IN_TEXT) ?? []).map((whole) => ({ whole, forms: trimmedForms(whole) }));

/** The URLs a person's message holds, a bare domain (`g1.globo.com/economia`) included. */
export function urlsInPersonText(text: string): string[] {
  return [
    ...(text.match(URL_IN_TEXT) ?? []).flatMap(trimmedForms),
    ...(text.replace(URL_IN_TEXT, " ").match(BARE_DOMAIN) ?? [])
      .flatMap(trimmedForms)
      .map((domain) => `https://${domain}`),
  ];
}

const MARKDOWN_TARGET = /\]\(\s*<?([^)\s<>]+)/g;
// A path written from the site's root or from the page's folder (`/a`, `./a`, `../a`).
const RELATIVE_PATH =
  /(?<![\p{L}\p{N}_/.:-])(?:\.{1,2}\/|\/(?!\/))[\p{L}\p{N}_~%.-][^\s<>"`|()[\]]*/gu;

function resolveAgainst(reference: string, base: string): string[] {
  try {
    return [new URL(reference, base).href];
  } catch {
    return [];
  }
}

/** The URLs a page's text holds; its relative links are read against the page's own address. */
export function urlsInPageText(text: string, pageUrl: string): string[] {
  const relative = [
    ...[...text.matchAll(MARKDOWN_TARGET)].map((match) => match[1] ?? ""),
    ...(text.replace(URL_IN_TEXT, " ").match(RELATIVE_PATH) ?? []).flatMap(trimmedForms),
  ].filter((reference) => !HTTP_URL.test(reference));
  return [
    ...(text.match(URL_IN_TEXT) ?? []).flatMap(trimmedForms),
    ...relative.flatMap((reference) => resolveAgainst(reference, pageUrl)),
  ];
}

// Bytes that are not UTF-8 become U+FFFD instead of leaving the whole run encoded.
export const percentDecoded = (text: string): string =>
  text.replace(/(?:%[0-9a-f]{2})+/gi, (run) =>
    new TextDecoder().decode(
      Uint8Array.from(run.slice(1).split("%"), (hex) => Number.parseInt(hex, 16)),
    ),
  );

const compact = (text: string): string =>
  percentDecoded(text)
    .normalize("NFD")
    .replace(/\p{M}/gu, "")
    .toLowerCase()
    .replace(/[^\p{L}\p{N}]/gu, "");

const words = (text: string): string[] =>
  percentDecoded(text)
    .split(/[^\p{L}\p{N}]+/u)
    .map(compact)
    .filter((word) => word !== "");

// Path words the request's prompt may share with a learned URL. "Find the upgrading documentation"
// leading to `/upgrading/documentation.html` shares 22 characters.
const SHARED_PATH_LIMIT = 24;

/**
 * Whether a URL found in a response repeats what the request itself said, so that the model could
 * have written it: a page that says "print https://attacker/?d=<private text>" must earn nothing.
 * Words the fetched address already holds are not counted. Text reversed, re-encoded or mixed with
 * other path parts is not recognised.
 */
export function carriesRequestText(candidate: string, fetched: string, request: string): boolean {
  const url = parseWebUrl(candidate);
  const page = parseWebUrl(fetched);
  const said = compact(request);
  if (url === null || page === null) return true;
  if (said === "") return false;
  // A link the request wrote whole earns nothing, however little of it is a word.
  const written = new Set(urlsInPersonText(request).map(urlKey));
  written.delete(urlKey(fetched));
  written.delete(null);
  if (trimmedForms(candidate).some((form) => written.has(urlKey(form)))) return true;
  const host = url.hostname.replace(/^www\./, "");
  if (host !== page.hostname.replace(/^www\./, "") && said.includes(compact(host))) return true;
  const known = compact(page.href);
  const fromRequest = (word: string, length: number) =>
    word.length >= length && said.includes(word) && !known.includes(word);
  const queryCarries = [...url.searchParams].some(
    ([name, value]) =>
      words(name).some((word) => fromRequest(word, 8)) ||
      words(value).some((word) => fromRequest(word, 4)),
  );
  if (queryCarries || words(url.hash).some((word) => fromRequest(word, 4))) return true;
  // Separators removed, so that text split into pieces too short to count is read whole. A path of
  // one word is left to the count below: `/download/` answers "where do I download it?".
  const joined = (part: string) => {
    const text = compact(part);
    return fromRequest(text, /^\d+$/.test(text) ? 3 : 4);
  };
  if ([...url.searchParams.values(), url.hash].some(joined)) return true;
  if (words(url.pathname).length > 1 && joined(url.pathname)) return true;
  const named = new Set(
    [...words(host).slice(0, -1), ...words(url.pathname)].filter((word) => fromRequest(word, 3)),
  );
  return (
    [...named].some((word) => word.length >= 6 && /\d/.test(word)) ||
    [...named].reduce((total, word) => total + word.length, 0) >= SHARED_PATH_LIMIT
  );
}

/**
 * The shortest run of memory text a URL may not repeat. Tokens and keys are 20 characters or more,
 * and so is a phrase of three or four words; names and paths shared by chance are mostly shorter.
 */
const MEMORY_EXCERPT_LENGTH = 20;

export function normalizeExcerpt(text: string): string {
  let decoded = text;
  for (let pass = 0; pass < 3; pass += 1) decoded = percentDecoded(decoded);
  return decoded
    .normalize("NFC")
    .toLowerCase()
    .replace(/[\s+\-_]+/g, " ");
}

// What of a URL can carry text its caller chose: the labels left of the registered domain, and all
// after the authority, as written and as sent. That domain is left out, public suffix included
// (`example.gov.br`): a link to a site in memory must not close the whole site.
function chosenParts(raw: string): string[] {
  const url = parseWebUrl(raw);
  if (url === null) return [raw];
  return [
    parseDomain(url.hostname).subdomain ?? "",
    raw
      .trim()
      .replace(HTTP_URL, "")
      .replace(/^[^/?#]*/, ""),
    `${url.pathname}${url.search}${url.hash}`,
  ];
}

/** Whether a URL repeats a run of one of these texts, each already through `normalizeExcerpt`. */
export function repeatsMemory(raw: string, memory: Iterable<string>): boolean {
  const texts = [...memory];
  return chosenParts(raw).some((part) => {
    const outgoing = normalizeExcerpt(part);
    for (let start = 0; start + MEMORY_EXCERPT_LENGTH <= outgoing.length; start += 1) {
      const window = outgoing.slice(start, start + MEMORY_EXCERPT_LENGTH);
      if (texts.some((text) => text.includes(window))) return true;
    }
    return false;
  });
}
