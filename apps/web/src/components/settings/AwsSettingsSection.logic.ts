function parseHttpsUrl(value: string): URL | null {
  const trimmed = value.trim();
  if (!URL.canParse(trimmed)) return null;
  const url = new URL(trimmed);
  return url.protocol === "https:" && url.hostname.length > 0 ? url : null;
}

export function isValidStartUrl(value: string): boolean {
  return parseHttpsUrl(value) !== null;
}

/** The session name the desktop keys a session by: the first label of the portal's host. */
export function sessionNameFromStartUrl(value: string): string | null {
  const url = parseHttpsUrl(value);
  if (url === null) return null;
  const [label] = url.hostname.split(".");
  return label === undefined || label.length === 0 ? null : label;
}
