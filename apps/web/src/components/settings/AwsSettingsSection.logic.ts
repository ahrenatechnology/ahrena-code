export function isValidStartUrl(value: string): boolean {
  const trimmed = value.trim();
  if (!URL.canParse(trimmed)) return false;
  const url = new URL(trimmed);
  return url.protocol === "https:" && url.hostname.length > 0;
}
