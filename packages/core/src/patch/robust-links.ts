/**
 * Robust Links attributes for HTML snapshot pins.
 *
 * The href is pointed at the snapshot and the original URL is kept in
 * `data-originalurl`, with `data-versionurl` and `data-versiondate` naming the
 * memento (https://robustlinks.mementoweb.org/spec/). The attributes are
 * inserted just before the `>` that closes the opening `<a>` tag.
 */

/** Wayback capture date (`YYYY-MM-DD`) from a `/web/<timestamp>.../` URL. */
export function snapshotDate(snapshotUrl: string): string | undefined {
  const m = /\/web\/(\d{4})(\d{2})(\d{2})\d*(?:[a-z]{2}_)?\//.exec(snapshotUrl);
  return m ? `${m[1]}-${m[2]}-${m[3]}` : undefined;
}

/**
 * Escape for a double-quoted attribute value. `&` is left alone so values
 * copied from the source keep their existing entity encoding.
 */
function quoteAttr(value: string): string {
  return value.replace(/"/g, "&quot;");
}

/**
 * The attribute text to insert, starting with a space, or undefined when the
 * snapshot URL carries no capture date.
 *
 * @param originalRawUrl the href exactly as written in the source
 */
export function robustLinksAttributes(
  originalRawUrl: string,
  snapshotUrl: string,
): string | undefined {
  const date = snapshotDate(snapshotUrl);
  if (date === undefined) return undefined;
  return (
    ` data-originalurl="${quoteAttr(originalRawUrl)}"` +
    ` data-versiondate="${date}"` +
    ` data-versionurl="${quoteAttr(snapshotUrl)}"`
  );
}

/** True when the opening tag bytes already carry Robust Links attributes. */
export function hasRobustLinks(openTag: string): boolean {
  return /\sdata-versionurl\s*=/i.test(openTag);
}

/**
 * Where to insert attributes in an opening tag whose `>` is at `openTagEnd`:
 * before a self-closing `/` if there is one.
 */
export function insertionPoint(fileBytes: Uint8Array, openTagEnd: number): number {
  return fileBytes[openTagEnd - 1] === 0x2f ? openTagEnd - 1 : openTagEnd;
}
