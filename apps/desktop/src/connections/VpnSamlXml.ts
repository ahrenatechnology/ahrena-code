export const SAML_PROTOCOL_NAMESPACE = "urn:oasis:names:tc:SAML:2.0:protocol";

/** The start tag of a document's root element: what it is, and its plain attributes. */
export interface RootElement {
  readonly namespace: string | null;
  readonly localName: string;
  /** Attributes with no prefix, entity references resolved. `xmlns` declarations are not among them. */
  readonly attributes: ReadonlyMap<string, string>;
}

// This reads one start tag and nothing else: no entity is expanded, no document type is read, no
// child is looked at. A text the tag scanner cannot place token by token is refused, so a comment,
// a quote or a prefix cannot make one element look like another.
const SPACE = /[ \t\r\n]+/y;
const NAME = /([A-Za-z_][A-Za-z0-9_.-]*)(?::([A-Za-z_][A-Za-z0-9_.-]*))?/y;
const PREDEFINED: Readonly<Record<string, string>> = {
  amp: "&",
  lt: "<",
  gt: ">",
  quot: '"',
  apos: "'",
};

const skipSpace = (text: string, at: number): number => {
  SPACE.lastIndex = at;
  return SPACE.test(text) ? SPACE.lastIndex : at;
};

// Only the five predefined entities; any other reference makes the value unreadable.
const resolveEntities = (value: string): string | null => {
  let known = true;
  const resolved = value.replace(/&([A-Za-z0-9#]*)(;?)/g, (_whole, name: string, end: string) => {
    const character = end === ";" ? PREDEFINED[name] : undefined;
    known &&= character !== undefined;
    return character ?? "";
  });
  return known ? resolved : null;
};

// Past the declaration, comments and processing instructions, to the first `<` of the root tag.
function skipProlog(xml: string): number | null {
  let at = xml.startsWith("\uFEFF") ? 1 : 0;
  if (/^<\?xml[ \t\r\n]/.test(xml.slice(at, at + 6))) {
    const end = xml.indexOf("?>", at);
    if (end < 0) return null;
    at = end + 2;
  }
  for (;;) {
    at = skipSpace(xml, at);
    if (xml.startsWith("<!--", at)) {
      const end = xml.indexOf("-->", at + 4);
      if (end < 0 || xml.slice(at + 4, end).includes("--")) return null;
      at = end + 3;
    } else if (xml.startsWith("<?", at)) {
      const end = xml.indexOf("?>", at);
      if (end < 0) return null;
      at = end + 2;
    } else {
      return xml.startsWith("<", at) && !xml.startsWith("<!", at) ? at : null;
    }
  }
}

interface RawAttribute {
  readonly prefix: string | null;
  readonly name: string;
  readonly value: string;
}

// `name="value"` pairs up to the end of the tag, each one after a space.
function readAttributes(xml: string, from: number): ReadonlyArray<RawAttribute> | null {
  const found: RawAttribute[] = [];
  const seen = new Set<string>();
  let at = from;
  for (;;) {
    const afterSpace = skipSpace(xml, at);
    if (xml.startsWith(">", afterSpace) || xml.startsWith("/>", afterSpace)) return found;
    if (afterSpace === at) return null;
    NAME.lastIndex = afterSpace;
    const name = NAME.exec(xml);
    if (name === null || name.index !== afterSpace) return null;
    const equals = skipSpace(xml, NAME.lastIndex);
    if (xml[equals] !== "=") return null;
    const open = skipSpace(xml, equals + 1);
    const quote = xml[open];
    if (quote !== '"' && quote !== "'") return null;
    const close = xml.indexOf(quote, open + 1);
    if (close < 0) return null;
    const raw = xml.slice(open + 1, close);
    const value = raw.includes("<") ? null : resolveEntities(raw);
    const key = name[0];
    if (value === null || seen.has(key)) return null;
    seen.add(key);
    found.push(
      name[2] === undefined
        ? { prefix: null, name: name[1]!, value }
        : { prefix: name[1]!, name: name[2], value },
    );
    at = close + 1;
  }
}

const namespaceOf = (prefix: string | null, attributes: ReadonlyArray<RawAttribute>) =>
  attributes.find((attribute) =>
    prefix === null
      ? attribute.prefix === null && attribute.name === "xmlns"
      : attribute.prefix === "xmlns" && attribute.name === prefix,
  )?.value ?? null;

export function readRootElement(xml: string): RootElement | null {
  if (/<!(?:doctype|entity)/i.test(xml)) return null;
  const start = skipProlog(xml);
  if (start === null) return null;
  NAME.lastIndex = start + 1;
  const tag = NAME.exec(xml);
  if (tag === null || tag.index !== start + 1) return null;
  const attributes = readAttributes(xml, NAME.lastIndex);
  if (attributes === null) return null;
  const prefix = tag[2] === undefined ? null : tag[1]!;
  return {
    namespace: namespaceOf(prefix, attributes),
    localName: tag[2] ?? tag[1]!,
    attributes: new Map(
      attributes
        .filter((attribute) => attribute.prefix === null && attribute.name !== "xmlns")
        .map((attribute) => [attribute.name, attribute.value]),
    ),
  };
}
