/**
 * Every page state in plain words, with the action that fits
 * (Requirements 12.4, 12.5, 13.4, 13.6, 14.1–14.7, 19.3). A scan whose only
 * open point is links not compared with the archive is not partial: it gets
 * the calm "all-checked" notice. Notices are not live
 * regions; the scan screen announces changes through its one live region.
 */

import type { ReactNode } from "react";
import { formatLongDate } from "../lib/compare/now-statement";
import type { PartialCause } from "../lib/scan/selectors";
import { QUIET_BUTTON } from "./buttons";
import { ScanStepList, type ScanStep } from "./ScanSteps";

export type NoticeAction = "retry" | "edit-url" | "show-saved";

export type SavedLive =
  | { kind: "error"; message: string }
  | { kind: "rate-limited"; limit: "scans" | "requests" | "github"; retryAfterS: number };

export type Notice =
  /** A scan is starting: the steps with the state the page has, and the seconds since it began. */
  | { kind: "steps"; repo: string; elapsedS: number; steps: ScanStep[] }
  | { kind: "empty"; files: number }
  | { kind: "all-alive"; count: number }
  | { kind: "filtered-empty" }
  | { kind: "partial"; causes: { cause: PartialCause; count: number }[] }
  /** Every link checked; the only open point is links not compared with the archive. */
  | { kind: "all-checked"; checked: number; compared: number }
  | { kind: "error"; code: string; message: string; kept: number; actions: NoticeAction[] }
  | { kind: "rate-limited"; limit: "scans" | "requests" | "github"; retryAfterS: number; actions: NoticeAction[] }
  | { kind: "cancelled"; checked: number; total: number; canResume: boolean }
  /** Saved data on screen. `live` says why the live scan stopped, when it did; one primary action. */
  | { kind: "saved"; savedAt: string; commitSha: string; live?: SavedLive; action: "try-live" | "scan-another" }
  | { kind: "offer-saved" }
  | { kind: "expired" }
  | { kind: "offline" }
  | { kind: "scans-off"; message: string };

export interface NoticeHandlers {
  onCancel?: () => void;
  onClearFilters?: () => void;
  onRetry?: () => void;
  onEditUrl?: () => void;
  onShowSaved?: () => void;
  onResume?: () => void;
  onTryLive?: () => void;
  onStartAgain?: () => void;
  onScanAnother?: () => void;
}

/** The file types the plan reads (design, Plan route, step 5). */
export const SCANNED_TYPES = [".md", ".mdx", ".markdown", ".html", ".htm", ".txt", ".rst", ".adoc", "package.json"];

function n(count: number): string {
  return count.toLocaleString("en-US");
}

function links(count: number): string {
  return `${n(count)} ${count === 1 ? "link" : "links"}`;
}

function files(count: number): string {
  return `${n(count)} ${count === 1 ? "file" : "files"}`;
}

function was(count: number): string {
  return count === 1 ? "was" : "were";
}

/** "2 min 5 s", "59 s", "now". */
export function countdown(seconds: number): string {
  const s = Math.max(0, Math.ceil(seconds));
  if (s === 0) return "now";
  const m = Math.floor(s / 60);
  const r = s % 60;
  if (m === 0) return `${r} s`;
  return r === 0 ? `${m} min` : `${m} min ${r} s`;
}

export function causeText(cause: PartialCause, count: number): string {
  switch (cause) {
    case "files-over-cap":
      return `${files(count)} over the 300-file limit ${was(count)} not scanned`;
    case "files-too-large":
      return `${files(count)} over 1 MB ${was(count)} not scanned`;
    case "targets-over-cap":
      return `${links(count)} over the 1,000-link limit ${was(count)} not checked`;
    case "occurrences-over-cap":
      return `${n(count)} more ${count === 1 ? "place" : "places"} linking these pages ${was(count)} not listed`;
    case "files-without-blame":
      return `${files(count)} ${count === 1 ? "has" : "have"} no blame dates, so their links have no "Linked" date`;
    case "tree-truncated":
      return "GitHub listed only part of the repository's files";
    case "lock-invalid":
      return "links.lock is not valid and was ignored";
    case "unchecked-time-limit":
      return `${links(count)} ${was(count)} not checked: time limit`;
    case "unchecked-request-failed":
      return `${links(count)} ${was(count)} not checked: request failed`;
    case "recall-over-budget":
      return `${links(count)} ${was(count)} not compared with the archive; open one to compare it`;
    case "cancelled":
      return "The scan was cancelled";
  }
}

/** "All 583 links were checked." */
export function allCheckedTitle(checked: number): string {
  return checked === 1 ? "The link was checked." : `All ${links(checked)} were checked.`;
}

/** "25 were compared with the archive; open any other link to compare it." */
export function comparedText(compared: number): string {
  if (compared === 0) return "None was compared with the archive yet; open a link to compare it.";
  return `${n(compared)} ${was(compared)} compared with the archive; open any other link to compare it.`;
}

const LIMIT_TEXT = {
  scans: "This server allows 3 scans per visitor every 10 minutes.",
  requests: "This server limits how many links one visitor can check every 10 minutes.",
  github: "The server has used up its GitHub allowance for now.",
} as const;


/** Why the live scan stopped, inside the saved box: "The live scan stopped: …" or the limit and its countdown. */
function liveText(live: SavedLive): string {
  if (live.kind === "error") return `The live scan stopped: ${live.message.replace(/[.!?]$/, "")}.`;
  return `${LIMIT_TEXT[live.limit]} Try again in ${countdown(live.retryAfterS)}.`;
}

/** Every notice button is quiet: the scan page's one filled button is Export. */
function Button({ label, onClick }: { label: string; onClick?: () => void }) {
  return (
    <button type="button" onClick={onClick} className={QUIET_BUTTON}>
      {label}
    </button>
  );
}

function Frame({ title, children, actions }: { title: string; children?: ReactNode; actions?: ReactNode }) {
  return (
    <div className="flex flex-col gap-2 border border-rule bg-panel px-4 py-4">
      <p className="text-base font-semibold text-ink">{title}</p>
      {children}
      {actions ? <div className="mt-2 flex flex-wrap gap-2">{actions}</div> : null}
    </div>
  );
}

function Actions({ actions, h }: { actions: NoticeAction[]; h: NoticeHandlers }) {
  if (actions.length === 0) return null;
  return (
    <>
      {actions.map((a) =>
        a === "retry" ? (
          <Button key={a} label="Try again" onClick={h.onRetry} />
        ) : a === "edit-url" ? (
          <Button key={a} label="Edit the URL" onClick={h.onEditUrl} />
        ) : (
          <Button key={a} label="Show saved result" onClick={h.onShowSaved} />
        ),
      )}
    </>
  );
}

type SlimNotice = Extract<Notice, { kind: "saved" | "scans-off" }>;

/** The notices that are one slim line of text, not a box. */
export function isSlim(notice: Notice): notice is SlimNotice {
  return notice.kind === "saved" || notice.kind === "scans-off";
}

function slimText(notice: SlimNotice): string {
  if (notice.kind === "scans-off") return notice.message;
  const saved = `Saved result from ${formatLongDate(new Date(notice.savedAt))}, commit ${notice.commitSha.slice(0, 7)}. Live data was slow or unavailable.`;
  return notice.live ? `${saved} ${liveText(notice.live)}` : saved;
}

/**
 * The scans-off message and the saved banner as one slim line of text, in
 * the order given, with the saved banner's one button at its end.
 */
export function NoticeLine({ notices, ...h }: { notices: SlimNotice[] } & NoticeHandlers) {
  const saved = notices.find((x): x is Extract<Notice, { kind: "saved" }> => x.kind === "saved");
  return (
    <div className="notice-line flex flex-wrap items-center gap-x-3 gap-y-1 text-sm text-ink">
      {notices.map((x) => (
        <span key={x.kind} className="tabular-nums">
          {slimText(x)}
        </span>
      ))}
      {saved === undefined ? null : saved.action === "scan-another" ? (
        <Button label="Scan another repository" onClick={h.onScanAnother} />
      ) : (
        <Button label="Try live again" onClick={h.onTryLive} />
      )}
    </div>
  );
}

export function StateNotice({ notice, ...h }: { notice: Notice } & NoticeHandlers) {
  if (isSlim(notice)) return <NoticeLine notices={[notice]} {...h} />;
  switch (notice.kind) {
    case "steps":
      return (
        <Frame title={`Scanning ${notice.repo}`}>
          <ScanStepList steps={notice.steps} />
          <p className="text-sm text-muted">
            <span className="tabular-nums">{n(notice.elapsedS)} s</span> so far. One request reads the repository and finds the links. Large
            repositories take up to a minute.
          </p>
        </Frame>
      );
    case "empty":
      return (
        <Frame title={`No links found in ${files(notice.files)}`}>
          <p className="text-sm text-muted">
            File types scanned: <span className="font-mono">{SCANNED_TYPES.join(" ")}</span>
          </p>
        </Frame>
      );
    case "all-alive":
      return (
        <Frame title={`All ${links(notice.count)} still answer`}>
          <p className="text-sm text-muted">The comparison shows the oldest link, so you can see whether its text has held.</p>
        </Frame>
      );
    case "filtered-empty":
      return <Frame title="No links match these filters." actions={<Button label="Clear filters" onClick={h.onClearFilters} />} />;
    case "all-checked":
      return (
        <Frame title={allCheckedTitle(notice.checked)}>
          <p className="text-sm text-muted">{comparedText(notice.compared)}</p>
        </Frame>
      );
    case "partial":
      return (
        <Frame title="This result is partial">
          <ul className="flex list-disc flex-col gap-1 pl-5 text-sm text-ink">
            {notice.causes.map((c) => (
              <li key={c.cause}>{causeText(c.cause, c.count)}</li>
            ))}
          </ul>
        </Frame>
      );
    case "error":
      return (
        <Frame title={notice.message} actions={<Actions actions={notice.actions} h={h} />}>
          {notice.kept > 0 ? <p className="text-sm text-muted">{n(notice.kept)} decided links are kept below.</p> : null}
        </Frame>
      );
    case "rate-limited":
      return (
        <Frame title={LIMIT_TEXT[notice.limit]} actions={<Actions actions={notice.actions} h={h} />}>
          <p className="text-sm text-muted tabular-nums">Try again in {countdown(notice.retryAfterS)}.</p>
        </Frame>
      );
    case "cancelled":
      return (
        <Frame
          title={`Cancelled: ${n(notice.checked)} of ${links(notice.total)} checked`}
          actions={notice.canResume ? <Button label="Resume" onClick={h.onResume} /> : undefined}
        >
          <p className="text-sm text-muted">Decided links and comparisons are kept. Exports are marked partial.</p>
        </Frame>
      );
    case "offer-saved":
      return (
        <Frame title="The live scan is slow to answer." actions={<Button label="Show saved result" onClick={h.onShowSaved} />}>
          <p className="text-sm text-muted">The live scan keeps running.</p>
        </Frame>
      );
    case "expired":
      return (
        <Frame title="This scan expired. Start again" actions={<Button label="Start again" onClick={h.onStartAgain} />}>
          <p className="text-sm text-muted">Starting again counts as a new scan.</p>
        </Frame>
      );
    case "offline":
      return (
        <Frame title="You are offline">
          <p className="text-sm text-muted">Resume when you are back online.</p>
        </Frame>
      );
  }
}
