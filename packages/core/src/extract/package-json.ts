/**
 * package.json extractor: `homepage`, `repository`(.url), `bugs`(.url) and
 * every `funding` URL (string, `{ url }` object, or an array of those).
 * A `git+https://` or `git+http://` value is reported without its `git+`
 * prefix, which stays outside the URL's byte range.
 *
 * `JSON.parse` gives no positions, so a small JSON reader records the source
 * span of every string token. Throws `SyntaxError` on invalid JSON; the caller
 * then falls back to the bare-URL regex.
 */

import type { RawHit } from "./source.js";

type JsonNode =
  | { type: "string"; value: string; start: number; end: number }
  | { type: "object"; entries: Array<{ key: string; value: JsonNode }> }
  | { type: "array"; items: JsonNode[] }
  | { type: "other" };

class JsonReader {
  private i = 0;

  constructor(private readonly s: string) {}

  read(): JsonNode {
    const v = this.value();
    this.ws();
    if (this.i !== this.s.length) this.fail();
    return v;
  }

  private fail(): never {
    throw new SyntaxError(`Invalid JSON at character ${this.i}`);
  }

  private ws(): void {
    while (this.i < this.s.length && " \t\r\n".includes(this.s.charAt(this.i))) {
      this.i++;
    }
  }

  private value(): JsonNode {
    this.ws();
    const c = this.s.charAt(this.i);
    if (c === "{") return this.object();
    if (c === "[") return this.array();
    if (c === '"') return this.string();
    const m = /^(?:true|false|null|-?(?:0|[1-9]\d*)(?:\.\d+)?(?:[eE][+-]?\d+)?)/.exec(
      this.s.slice(this.i, this.i + 64),
    );
    if (!m) this.fail();
    this.i += m[0].length;
    return { type: "other" };
  }

  private string(): { type: "string"; value: string; start: number; end: number } {
    const start = this.i;
    this.i++;
    while (this.i < this.s.length) {
      const c = this.s.charAt(this.i);
      if (c === "\\") this.i += 2;
      else if (c === '"') break;
      else if (c < " ") this.fail();
      else this.i++;
    }
    if (this.s.charAt(this.i) !== '"') this.fail();
    this.i++;
    const value: unknown = JSON.parse(this.s.slice(start, this.i));
    if (typeof value !== "string") this.fail();
    return { type: "string", value, start, end: this.i };
  }

  private object(): JsonNode {
    this.i++;
    const entries: Array<{ key: string; value: JsonNode }> = [];
    this.ws();
    if (this.s.charAt(this.i) === "}") {
      this.i++;
      return { type: "object", entries };
    }
    for (;;) {
      this.ws();
      if (this.s.charAt(this.i) !== '"') this.fail();
      const key = this.string().value;
      this.ws();
      if (this.s.charAt(this.i) !== ":") this.fail();
      this.i++;
      entries.push({ key, value: this.value() });
      this.ws();
      const c = this.s.charAt(this.i++);
      if (c === "}") return { type: "object", entries };
      if (c !== ",") this.fail();
    }
  }

  private array(): JsonNode {
    this.i++;
    const items: JsonNode[] = [];
    this.ws();
    if (this.s.charAt(this.i) === "]") {
      this.i++;
      return { type: "array", items };
    }
    for (;;) {
      items.push(this.value());
      this.ws();
      const c = this.s.charAt(this.i++);
      if (c === "]") return { type: "array", items };
      if (c !== ",") this.fail();
    }
  }
}

function field(node: JsonNode | undefined, key: string): JsonNode | undefined {
  if (node?.type !== "object") return undefined;
  // Like JSON.parse, the last duplicate key wins.
  let found: JsonNode | undefined;
  for (const e of node.entries) if (e.key === key) found = e.value;
  return found;
}

/**
 * Prefix of an npm `git+http(s)://` URL. The rest is an ordinary http(s) URL,
 * so the hit covers only that part and a fix leaves the prefix in place.
 */
const GIT_PLUS_RE = /^git\+(?=https?:\/\/)/i;

function hit(node: JsonNode | undefined, path: string, text: string): RawHit[] {
  if (node?.type !== "string") return [];
  const rawUrl = text.slice(node.start + 1, node.end - 1);
  const url = node.value.trim();
  const skip = GIT_PLUS_RE.test(rawUrl) && GIT_PLUS_RE.test(url) ? "git+".length : 0;
  return [
    {
      rawUrl: rawUrl.slice(skip),
      url: url.slice(skip),
      urlStart: node.start + 1 + skip,
      urlEnd: node.end - 1,
      nodeStart: node.start,
      nodeEnd: node.end,
      kind: "pkg-field",
      linkText: path,
    },
  ];
}

/** A string field, or the `url` of an object field. */
function stringOrUrl(node: JsonNode | undefined, path: string, text: string): RawHit[] {
  if (node?.type === "string") return hit(node, path, text);
  return hit(field(node, "url"), `${path}.url`, text);
}

/** Extract package.json URL fields. Indices are `offset + local`. */
export function extractPackageJson(text: string, offset = 0): RawHit[] {
  const root = new JsonReader(text).read();
  const hits: RawHit[] = [
    ...hit(field(root, "homepage"), "homepage", text),
    ...stringOrUrl(field(root, "repository"), "repository", text),
    ...stringOrUrl(field(root, "bugs"), "bugs", text),
  ];
  const funding = field(root, "funding");
  if (funding?.type === "array") {
    funding.items.forEach((item, idx) => {
      hits.push(...stringOrUrl(item, `funding[${idx}]`, text));
    });
  } else {
    hits.push(...stringOrUrl(funding, "funding", text));
  }
  return hits.map((h) => ({
    ...h,
    urlStart: h.urlStart + offset,
    urlEnd: h.urlEnd + offset,
    nodeStart: h.nodeStart + offset,
    nodeEnd: h.nodeEnd + offset,
  }));
}
