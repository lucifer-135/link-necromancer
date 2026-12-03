/**
 * The now side when there is no live text to show: one plain headline saying
 * what took the page's place, in the sans, as on the landing page, and the evidence behind it (design, Now
 * statements). Evidence URLs link out only when `safeHref` allowed it; a
 * vampire or hostile URL is text with a copy button.
 */

import type { EvidenceLine, NowStatement } from "../lib/compare/now-statement";
import { CopyButton } from "./ActionInstall";

export const EXTERNAL_LINK = { rel: "noopener noreferrer nofollow", target: "_blank" } as const;

/** The URL inside an evidence value such as "301 https://example.com/x". */
function urlIn(value: string): string | undefined {
  const m = /https?:\/\/\S+/i.exec(value);
  return m ? m[0] : undefined;
}

function Value({ line }: { line: EvidenceLine }) {
  const url = urlIn(line.value);
  if (line.href !== null && url !== undefined) {
    const before = line.value.slice(0, line.value.indexOf(url));
    return (
      <>
        {before}
        <a href={line.href} {...EXTERNAL_LINK} className="font-mono text-ink underline decoration-rule underline-offset-2 hover:decoration-ink">
          {url}
        </a>
      </>
    );
  }
  if (url !== undefined)
    return (
      <span className="flex items-start gap-2">
        <span className="min-w-0 flex-1 font-mono">{line.value}</span>
        <CopyButton text={url} label="the address" />
      </span>
    );
  return <>{line.value}</>;
}

/** Evidence as a description list: label, then value. */
export function EvidenceRows({ lines }: { lines: EvidenceLine[] }) {
  if (lines.length === 0) return null;
  return (
    <dl className="grid grid-cols-1 gap-x-4 gap-y-2 text-sm sm:grid-cols-[max-content_1fr]">
      {lines.map((l, i) => (
        <div key={`${l.label}-${i}`} className="contents">
          <dt className="text-muted">{l.label}</dt>
          <dd className="min-w-0 text-ink [overflow-wrap:anywhere]">
            <Value line={l} />
          </dd>
        </div>
      ))}
    </dl>
  );
}

export function NowStatementView({ statement }: { statement: NowStatement }) {
  return (
    <div className="flex flex-col gap-4">
      <p className="max-w-quote text-lg text-cold [overflow-wrap:anywhere]">{statement.headline}</p>
      {statement.quote !== undefined ? (
        <p className="max-w-quote text-xl font-semibold text-ink [overflow-wrap:anywhere]">{`“${statement.quote}”`}</p>
      ) : null}
      <EvidenceRows lines={statement.evidence} />
    </div>
  );
}
