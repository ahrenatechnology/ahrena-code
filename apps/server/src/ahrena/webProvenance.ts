// Pure helpers of Auto's web-fetch checks: when two URLs are the same request, which URLs a text
// holds, and whether URLs repeat memory text. autoOutcome.ts decides what to do with that.

import * as NodeURL from "node:url";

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

// The parsed host is ASCII, with other letters in `xn--` form; this is the same host in its letters.
const unicodeHost = (url: URL): string => NodeURL.domainToUnicode(url.hostname) || url.hostname;

// The parser takes any number of slashes before the authority.
const AUTHORITY = /^\s*https?:\/\/\/*([^/?#]*)/i;

/**
 * Each spelling of an address's host to read for what must not leave in it: as written; folded as
 * the parser folds it, but before it lower-cases letters and reads digits as an IPv4 address; and as
 * parsed, in its letters.
 */
export function hostReadings(address: string, url: URL): ReadonlyArray<string> {
  const written = AUTHORITY.exec(address)?.[1] ?? "";
  const folded = percentDecoded(written)
    .replace(/\p{Default_Ignorable_Code_Point}/gu, "")
    .normalize("NFKC");
  return [written, folded, unicodeHost(url)];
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

// Accents, invisible characters and a full-width hyphen may sit inside a label: a match that began
// or ended at one would name another host than the one written.
const INSIDE_LABEL = String.raw`\p{M}\u00ad\u200b-\u200d\u2060\ufeff\uff0d`;
const LABEL = String.raw`[\p{L}\p{N}](?:[\p{L}\p{N}${INSIDE_LABEL}-]*[\p{L}\p{N}\p{M}])?`;
const BARE_DOMAIN = new RegExp(
  // The first lookahead keeps the lookbehind to one pass over a run of such characters.
  String.raw`(?=[\p{L}\p{N}])(?<![\p{L}\p{N}_@./:\uff0d-][${INSIDE_LABEL}]*)(?:${LABEL}\.)+\p{L}(?:[${INSIDE_LABEL}]*\p{L})+\p{M}*(?![${INSIDE_LABEL}]*[\p{L}\p{N}_@-])(?::\d+)?(?:\/[^\s<>"\x60|]*)?`,
  "gu",
);

const count = (text: string, character: string): number => text.split(character).length - 1;

const CLOSERS: Readonly<Record<string, string>> = { ")": "(", "]": "[", "}": "{" };

// A token from prose with each trailing mark that may be punctuation or markdown taken off in turn,
// a few times only: the text is not trusted, and an endless run of marks must not stall the hook.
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

// Room for the punctuation around an address; a longer token is not copied form by form.
const TRAILING_ROOM = 16;

/** Each distinct `http(s)` URL written in a text: the whole token, and it without trailing marks. */
export const urlTokensIn = (
  text: string,
  longest: number,
): ReadonlyArray<{ readonly whole: string; readonly forms: ReadonlyArray<string> }> =>
  [...new Set(text.match(URL_IN_TEXT))].map((whole) => ({
    whole,
    forms: whole.length > longest + TRAILING_ROOM ? [whole] : trimmedForms(whole),
  }));

/** The URLs a person's message holds, a bare domain (`g1.globo.com/economia`) included. */
export function urlsInPersonText(text: string): string[] {
  return [
    ...(text.match(URL_IN_TEXT) ?? []).flatMap(trimmedForms),
    ...(text.replace(URL_IN_TEXT, " ").match(BARE_DOMAIN) ?? [])
      .flatMap(trimmedForms)
      .map((domain) => `https://${domain}`),
  ];
}

// Bytes that are not UTF-8 become U+FFFD instead of leaving the whole run encoded.
export const percentDecoded = (text: string): string =>
  text.replace(/(?:%[0-9a-f]{2})+/gi, (run) =>
    new TextDecoder().decode(
      Uint8Array.from(run.slice(1).split("%"), (hex) => Number.parseInt(hex, 16)),
    ),
  );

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

// What of a URL can carry text its caller chose: the labels left of the registered domain, as sent
// and in their letters, and all after the authority, as written and as sent. That domain is left
// out, public suffix included (`example.gov.br`): a link to a site in memory must not close the
// whole site.
function chosenParts(raw: string): string[] {
  const url = parseWebUrl(raw);
  if (url === null) return [raw];
  return [
    ...[...new Set([url.hostname, unicodeHost(url)])].map(
      (host) => parseDomain(host).subdomain ?? "",
    ),
    raw
      .trim()
      .replace(HTTP_URL, "")
      .replace(/^[^/?#]*/, ""),
    `${url.pathname}${url.search}${url.hash}`,
  ];
}

// Every run of the excerpt's length holds a whole probe that starts at a multiple of the stride, so a
// text is looked up only there, and in full only around a probe that some URL shares.
const PROBE_LENGTH = 8;
const PROBE_STRIDE = MEMORY_EXCERPT_LENGTH - PROBE_LENGTH + 1;

/**
 * Which of these URLs repeat a run of one of these texts, each already through `normalizeExcerpt`.
 * The runs of all URLs are collected first, so a long text is read once however many there are.
 */
export function repeatingMemory(
  urls: ReadonlyArray<string>,
  memory: Iterable<string>,
): ReadonlySet<string> {
  const runs = new Map<string, string[]>();
  const probes = new Set<string>();
  for (const url of urls)
    for (const part of chosenParts(url)) {
      const outgoing = normalizeExcerpt(part);
      for (let start = 0; start + MEMORY_EXCERPT_LENGTH <= outgoing.length; start += 1) {
        const run = outgoing.slice(start, start + MEMORY_EXCERPT_LENGTH);
        const owners = runs.get(run);
        if (owners === undefined) runs.set(run, [url]);
        else if (owners.at(-1) !== url) owners.push(url);
      }
      for (let start = 0; start + PROBE_LENGTH <= outgoing.length; start += 1)
        probes.add(outgoing.slice(start, start + PROBE_LENGTH));
    }
  const repeating = new Set<string>();
  for (const text of memory) {
    let next = 0;
    for (let probe = 0; runs.size > 0 && probe < text.length; probe += PROBE_STRIDE) {
      if (!probes.has(text.slice(probe, probe + PROBE_LENGTH))) continue;
      const last = Math.min(probe, text.length - MEMORY_EXCERPT_LENGTH);
      for (next = Math.max(next, probe - PROBE_STRIDE + 1); next <= last; next += 1) {
        const run = text.slice(next, next + MEMORY_EXCERPT_LENGTH);
        const owners = runs.get(run);
        if (owners === undefined) continue;
        for (const url of owners) repeating.add(url);
        runs.delete(run);
      }
    }
  }
  return repeating;
}
