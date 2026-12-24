// What a secret or a personal datum looks like in text. Feedback scrubbing, webhook redaction and
// Auto's web-fetch checks share these; each decides for itself what to do with a match.
// The global patterns keep `lastIndex` under `.test`: match with `search` or `matchAll`.

export const TOKEN_PREFIX =
  /\b(?:sk-|sk_live_|pk_live_|rk_live_|gh[pousr]_|github_pat_|glpat-|xox[abprs]-|xapp-|npm_|hf_|AIza|AKIA|ASIA)[A-Za-z0-9_-]{8,}/gu;
export const JWT = /\beyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/gu;
export const CREDENTIAL_URL = /\b[a-z][a-z0-9+.-]*:\/\/[^\s/@]+@\S+/giu;
export const EMAIL =
  /[A-Za-z0-9.!#$%&'*+=?^_`{|}~-]+@[A-Za-z0-9-]+(?:\.[A-Za-z0-9-]+)*\.[A-Za-z]{2,}/gu;

/** The name of a header or parameter that carries a credential. */
export const CREDENTIAL_NAME =
  /^(authorization|proxy-authorization|cookie|set-cookie|x-t3-relay-.*)$|token|secret|signature|key|password|auth|credential|hmac|jwt|assertion/i;

/** A shorter run is never judged random. */
export const RANDOM_RUN_LENGTH = 32;

const entropy = (value: string) => {
  const counts = new Map<string, number>();
  for (const char of value) counts.set(char, (counts.get(char) ?? 0) + 1);
  let bits = 0;
  for (const count of counts.values()) {
    const probability = count / value.length;
    bits -= probability * Math.log2(probability);
  }
  return bits;
};

// Long identifiers such as tool names have few digits; keys, hashes and ids have many.
export const looksRandom = (value: string): boolean =>
  (value.match(/\d/gu)?.length ?? 0) >= 2 && /[A-Za-z]/u.test(value) && entropy(value) >= 3.5;

const CPF = /(?<!\d)\d{3}\.?\d{3}\.?\d{3}-?\d{2}(?!\d)/gu;

const checkDigit = (digits: ReadonlyArray<number>, length: number): number => {
  const sum = digits
    .slice(0, length)
    .reduce((total, digit, index) => total + digit * (length + 1 - index), 0);
  return ((sum * 10) % 11) % 10;
};

/** Whether the text holds a CPF, with or without punctuation, whose check digits are right. */
export const containsCpf = (text: string): boolean =>
  Array.from(text.matchAll(CPF), (match) => Array.from(match[0].replace(/\D/gu, ""), Number)).some(
    (digits) =>
      new Set(digits).size > 1 &&
      checkDigit(digits, 9) === digits[9] &&
      checkDigit(digits, 10) === digits[10],
  );
