export const LEGAL_URL = "https://ahrenatechnology.github.io/ahrena-code/legal/";

// apps/mobile's legal-document-url allow list: the legal index and the privacy policy.
export const LEGAL_DOCUMENT_URLS = [
  LEGAL_URL,
  "https://ahrenatechnology.github.io/ahrena-code/privacy-policy/",
];

export function isLegalDocumentUrl(value: string): boolean {
  if (!URL.canParse(value)) return false;
  const url = new URL(value);
  const identity = `${url.origin}${url.pathname.replace(/\/+$/, "") || "/"}`;
  return LEGAL_DOCUMENT_URLS.some((allowed) => allowed.replace(/\/+$/, "") === identity);
}
