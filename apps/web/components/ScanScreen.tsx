"use client";

/**
 * The scan screen (design, Scan screen; Phone and tablet). The view is a pure
 * function of the scan state and the query string, so it renders on the
 * server and in tests; `ScanScreen` adds the store, the controller, the
 * query string, focus and the keyboard.
 *
 * DOM and Tab order: skip link, header (title, Cancel, Export), counters,
 * filters, ledger, comparison. From 1024 px the ledger (360 px) and the
 * comparison sit side by side; below, the ledger fills the screen and an
 * open link (`?link=`) shows the comparison in its place.
 */

import { useCallback, useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import type { ReportFormat } from "@link-necromancer/core/pure";
import { createApiClient } from "../lib/scan/api-client";
import { openRequestLimit, recallNow, resumeScan, runScan, selectionChanged, type ScanContext } from "../lib/scan/controller";
import { createDemoHooks, toSavedData, validateSavedScan, type SavedScan } from "../lib/scan/demo";
import {
  comparisonFor,
  comparedCount,
  counters,
  filesWithFindings,
  filtersFromQuery,
  filtersToQuery,
  isPartial,
  ledgerRows,
  partialCauses,
  progress,
  selectionAnnouncement,
  toggleCounter,
  type CounterKey,
  type LedgerQuery,
} from "../lib/scan/selectors";
import { canQueue, initialScanState, scanReducer, type ScanEvent, type ScanState } from "../lib/scan/state";
import { restoreTarget, rowAfterFilter } from "../lib/ui/focus";
import { isTextField, shortcutFor } from "../lib/ui/shortcuts";
import { ActionInstall } from "./ActionInstall";
import { QUIET_BUTTON } from "./buttons";
import { ComparisonView } from "./Comparison";
import { CounterBar } from "./CounterBar";
import { ExportMenu } from "./ExportMenu";
import { Filters } from "./Filters";
import { VERDICT_WORDS } from "./icons/VerdictIcon";
import { LanternMark } from "./icons/LanternMark";
import { Ledger } from "./Ledger";
import { savedLabel } from "./LedgerRow";
import { LiveRegion, ProgressBar, progressAnnouncement } from "./Progress";
import { scanSteps } from "./ScanSteps";
import { ShortcutHelp } from "./ShortcutHelp";
import { NoticeLine, StateNotice, isSlim, type Notice, type NoticeAction, type NoticeHandlers } from "./StateNotice";

export const FILE_FILTER_ID = "file-filter";
const COMPARISON_ID = "comparison";
const COMPARISON_HEADING_ID = "comparison-heading";


/** `Comparison` is keyed by the finding key and how often it was opened, so the fade plays once per opening. */
export function comparisonKey(key: string, openCount: number): string {
  return `${key}:${openCount}`;
}

export interface NoticeInput {
  state: ScanState;
  owner: string;
  repo: string;
  now: number;
  scansEnabled: boolean;
  scansOffMessage?: string;
  demo: boolean;
  offerSaved: boolean;
  offline: boolean;
  query: LedgerQuery;
  planStartedAt?: number;
  /** When the error or rate limit arrived, for the countdown. */
  errorAt?: number;
}

const RUNNING: ReadonlySet<ScanState["phase"]> = new Set(["planning", "checking", "recalling"]);

export function isRunning(s: ScanState): boolean {
  return RUNNING.has(s.phase);
}

function canResume(s: ScanState, now: number): boolean {
  if (!s.plan) return false;
  const exp = Date.parse(s.plan.expiresAt);
  return Number.isFinite(exp) && exp > now;
}

/** Codes for which trying the same repository again cannot help. */
const NOT_RETRYABLE: ReadonlySet<string> = new Set(["repo-not-found", "invalid-repo-url"]);

function rateLimit(s: ScanState): "scans" | "requests" | "github" {
  return s.error?.code === "github-budget" ? "github" : s.plan ? "requests" : "scans";
}

function waitLeft(s: ScanState, i: NoticeInput): number {
  const waited = i.errorAt === undefined ? 0 : Math.floor((i.now - i.errorAt) / 1000);
  return Math.max(0, (s.error?.retryAfterS ?? 60) - waited);
}

/** Every notice the page shows for a state, in reading order (Requirement 14). */
export function noticesFor(i: NoticeInput): Notice[] {
  const s = i.state;
  const out: Notice[] = [];
  if (!i.scansEnabled) out.push({ kind: "scans-off", message: i.scansOffMessage ?? "Scans are off on this server." });
  if (i.offline) out.push({ kind: "offline" });
  // With saved data on screen, a failed or limited live scan is told inside the one saved box.
  const stopped = s.error !== undefined && (s.phase === "error" || s.phase === "rate-limited");
  const folded = s.savedBanner !== undefined && stopped && s.error?.code !== "expired-token" && s.error?.code !== "bad-token";
  if (s.savedBanner) {
    const notice: Extract<Notice, { kind: "saved" }> = { kind: "saved", savedAt: s.savedBanner.savedAt, commitSha: s.savedBanner.commitSha, action: "try-live" };
    if (folded && s.error) {
      notice.live =
        s.phase === "rate-limited"
          ? { kind: "rate-limited", limit: rateLimit(s), retryAfterS: waitLeft(s, i) }
          : { kind: "error", message: s.error.message };
      if (s.phase === "error" && NOT_RETRYABLE.has(s.error.code)) notice.action = "scan-another";
    }
    out.push(notice);
  } else if (i.offerSaved && isRunning(s)) out.push({ kind: "offer-saved" });

  // Steps with real state while a scan starts: the plan request, then the check pass.
  if (s.phase === "planning" || s.phase === "checking") {
    const elapsedS = i.planStartedAt === undefined ? 0 : Math.max(0, Math.floor((i.now - i.planStartedAt) / 1000));
    out.push({ kind: "steps", repo: `${i.owner}/${i.repo}`, elapsedS, steps: scanSteps(s) });
  }

  const p = progress(s);
  if (s.phase === "error" && s.error && !folded) {
    if (s.error.code === "expired-token" || s.error.code === "bad-token") out.push({ kind: "expired" });
    else {
      const actions: NoticeAction[] = NOT_RETRYABLE.has(s.error.code) ? ["edit-url"] : ["retry"];
      if (i.demo) actions.push("show-saved");
      out.push({ kind: "error", code: s.error.code, message: s.error.message, kept: p.decided, actions });
    }
  }
  if (s.phase === "rate-limited" && s.error && !folded) {
    out.push({ kind: "rate-limited", limit: rateLimit(s), retryAfterS: waitLeft(s, i), actions: ["show-saved"] });
  }
  if (s.phase === "cancelled") out.push({ kind: "cancelled", checked: p.decided, total: p.total, canResume: canResume(s, i.now) });

  const planView = s.plan ?? s.savedPlan;
  if (s.phase === "done" && planView && planView.targets.length === 0) out.push({ kind: "empty", files: planView.files.length });
  const entries = [...s.entries.values()];
  if (s.phase === "done" && entries.length > 0 && entries.every((e) => e.finding.verdict === "alive") && p.unchecked === 0)
    out.push({ kind: "all-alive", count: entries.length });

  if (s.phase !== "planning") {
    const causes = partialCauses(s).filter((c) => c.cause !== "cancelled");
    // Links checked but not compared are no gap: with nothing else open, say so calmly.
    if (causes.length > 0 && isPartial(s)) out.push({ kind: "partial", causes });
    else if (s.phase === "done" && causes.length > 0) out.push({ kind: "all-checked", checked: p.decided, compared: comparedCount(s) });
  }
  return out;
}

export interface ScanScreenHandlers extends NoticeHandlers {
  onSelect?: (key: string) => void;
  onBack?: () => void;
  onToggleCounter?: (key: CounterKey) => void;
  onFile?: (file: string | undefined) => void;
  onOpenSheet?: () => void;
  onCloseSheet?: () => void;
  onCloseShortcuts?: () => void;
  onRetryRecall?: () => void;
  buildExport?: (format: ReportFormat) => Promise<{ filename: string; blob: Blob }>;
}

export interface ScanScreenViewProps extends ScanScreenHandlers {
  owner: string;
  repo: string;
  state: ScanState;
  query: LedgerQuery;
  openCount: number;
  notices: Notice[];
  scansEnabled: boolean;
  progressText: string;
  urgent?: { text: string; seq: number };
  sheetOpen: boolean;
  shortcutsOpen: boolean;
}

function noExport(): Promise<{ filename: string; blob: Blob }> {
  return Promise.reject(new Error("Exports are not ready."));
}

export function ScanScreenView(props: ScanScreenViewProps) {
  const { state, query } = props;
  const rows = ledgerRows(state, query);
  const counts = counters(state);
  const prog = progress(state);
  const plan = state.plan ?? state.savedPlan;
  const selected = state.selected;
  const comparison = selected === undefined ? undefined : comparisonFor(state, selected);
  const entry = selected === undefined ? undefined : state.entries.get(selected);
  const phoneOpen = query.link !== undefined;
  const filtered = query.verdicts.length > 0 || query.file !== undefined;
  const files = filesWithFindings(state);
  const retry =
    entry && (entry.recall.status === "failed" || (entry.recall.status === "done" && entry.recall.response.reason === "archive-unavailable"))
      ? props.onRetryRecall
      : undefined;
  const saved = state.savedBanner ? savedLabel({ source: "saved", savedAt: state.savedBanner.savedAt }) : undefined;
  const counterBar = (
    <CounterBar counts={counts} active={query.verdicts} onToggle={props.onToggleCounter} running={isRunning(state)} />
  );

  return (
    <div className="flex min-h-dvh flex-col">
      <a
        href={`#${COMPARISON_ID}`}
        className="sr-only focus:not-sr-only focus:absolute focus:top-2 focus:left-2 focus:z-20 focus:rounded-control focus:bg-lamp focus:px-4 focus:py-3 focus:text-sm focus:font-semibold focus:text-ground"
      >
        Skip to comparison
      </a>

      <header className="plate border-b border-rule bg-ground">
        <div className="flex flex-wrap items-center gap-x-4 gap-y-2 px-4 pt-4 pb-3 md:px-8">
          {/* Below 640 px the name takes the whole line and the buttons go below it, at the right. */}
          <div className="flex min-w-0 basis-full flex-wrap items-center gap-x-4 gap-y-1 sm:basis-0 sm:flex-1 sm:flex-nowrap">
            <a href="/" className="inline-flex min-h-11 shrink-0 items-center gap-3 font-display text-px24 text-ink hover:underline hover:decoration-lamp hover:underline-offset-4">
              <LanternMark size={48} flicker={isRunning(state)} />
              Link Necromancer
            </a>
            {/* Breaks after the slash and at hyphens; inside a word only when the word alone is wider than the line. */}
            <h1 className="min-w-0 text-xl break-words text-ink">
              {props.owner}/<wbr />
              {props.repo}
            </h1>
            {plan ? (
              <span className="shrink-0 font-mono text-sm text-muted">
                <span className="sr-only">at commit </span>
                <span aria-hidden="true">@ </span>
                {plan.repo.commitSha.slice(0, 7)}
              </span>
            ) : null}
          </div>
          <div className="ml-auto flex items-center gap-2">
            {isRunning(state) ? (
              <button type="button" onClick={props.onCancel} className={QUIET_BUTTON}>
                Cancel scan
              </button>
            ) : null}
            {state.entries.size > 0 ? (
              <ExportMenu unchecked={prog.unchecked} pending={prog.pending} savedLabel={saved} build={props.buildExport ?? noExport} />
            ) : null}
          </div>
        </div>
        <ProgressBar decided={prog.decided} total={prog.total} />
        <div className="flex flex-wrap items-end gap-x-4 gap-y-3 px-4 py-3 md:px-8">
          <div className="min-w-0 flex-1">{counterBar}</div>
          <Filters
            files={files}
            file={query.file}
            fileFilterId={FILE_FILTER_ID}
            sheetOpen={props.sheetOpen}
            onFile={props.onFile}
            onOpenSheet={props.onOpenSheet}
            onCloseSheet={props.onCloseSheet}
          >
            {counterBar}
          </Filters>
        </div>
      </header>

      <noscript>
        <p className="px-4 py-4 text-sm text-ink md:px-8">
          A scan runs in your browser, so it needs JavaScript. The home page shows a saved comparison without it.
        </p>
      </noscript>

      {props.notices.length > 0 ? (
        <div className="flex flex-col gap-3 bg-ground px-4 py-3 md:px-8">
          {props.notices.some(isSlim) ? <NoticeLine {...props} notices={props.notices.filter(isSlim)} /> : null}
          {props.notices
            .filter((n) => !isSlim(n))
            .map((n) => (
              <StateNotice key={n.kind} notice={n} {...props} />
            ))}
        </div>
      ) : null}

      <div className="grid flex-1 grid-cols-1 border-t border-rule lg:grid-cols-[360px_minmax(0,1fr)] lg:gap-6 lg:p-6">
        <div
          id="ledger-column"
          className={`${phoneOpen ? "hidden lg:block" : "block"} min-w-0 bg-ground lg:sticky lg:top-0 lg:max-h-dvh lg:self-start lg:overflow-y-auto lg:border lg:border-rule`}
        >
          <Ledger
            rows={rows}
            selected={selected}
            onSelect={props.onSelect}
            empty={filtered ? <div className="p-4"><StateNotice notice={{ kind: "filtered-empty" }} {...props} /></div> : undefined}
          />
        </div>

        <div id={COMPARISON_ID} tabIndex={-1} className={`${phoneOpen ? "block" : "hidden lg:block"} min-w-0 bg-ground focus:outline-none ${selected === undefined ? "lg:self-stretch" : "lg:self-start"}`}>
          {phoneOpen ? (
            <div className="border-b border-rule px-4 py-3 lg:hidden">
              <button type="button" onClick={props.onBack} className={`${QUIET_BUTTON} lg:hidden`}>
                Back to all links
              </button>
            </div>
          ) : null}
          {comparison && selected !== undefined ? (
            <ComparisonView
              key={comparisonKey(selected, props.openCount)}
              comparison={comparison}
              headingId={COMPARISON_HEADING_ID}
              onRetry={retry}
              fixState={entry?.fixes}
            />
          ) : selected === undefined ? (
            // Until the first result is selected the area holds only this sentence: the flickering lantern gives it a centre.
            <div className="flex h-full min-h-72 flex-col items-center justify-center gap-6 px-4 py-6 text-center md:px-8">
              <LanternMark size={96} flicker />
              <p className="max-w-quote text-base text-muted">Select a link to see what the page said then and what it says now.</p>
            </div>
          ) : (
            <p className="max-w-quote px-4 py-6 text-base text-muted md:px-8">
              {rows.some((r) => r.key === selected && r.status !== "decided")
                ? "This link has not been checked yet. Its comparison appears when it is."
                : "Select a link to see what the page said then and what it says now."}
            </p>
          )}
        </div>
      </div>

      {state.entries.size > 0 ? <ActionInstall /> : null}
      <ShortcutHelp open={props.shortcutsOpen} onClose={props.onCloseShortcuts ?? (() => undefined)} />
      <LiveRegion progress={props.progressText} urgent={props.urgent} />
    </div>
  );
}

interface Store {
  get(): ScanState;
  dispatch(e: ScanEvent): void;
  subscribe(listener: () => void): () => void;
}

function createStore(): Store {
  let state = initialScanState();
  const listeners = new Set<() => void>();
  return {
    get: () => state,
    dispatch(e) {
      const next = scanReducer(state, e);
      if (next === state) return;
      state = next;
      for (const l of listeners) l();
    },
    subscribe(l) {
      listeners.add(l);
      return () => listeners.delete(l);
    },
  };
}

const SERVER_STATE = initialScanState();

async function loadSaved(): Promise<SavedScan> {
  const mod = await import("../demo/saved-scan.json");
  return validateSavedScan(mod.default);
}

async function fetchRaw(url: string): Promise<Uint8Array> {
  const res = await fetch(url, { credentials: "omit", cache: "no-store", redirect: "error" });
  if (!res.ok) throw new Error(`The file could not be read (${res.status}).`);
  return new Uint8Array(await res.arrayBuffer());
}

function isPhone(): boolean {
  return typeof window !== "undefined" && window.matchMedia("(max-width: 1023.98px)").matches;
}

/** The protocol the page was loaded over ("h2", "h3", "http/1.1"), when the browser reports it. */
function pageProtocol(): string | undefined {
  if (typeof performance === "undefined" || typeof performance.getEntriesByType !== "function") return undefined;
  const nav = performance.getEntriesByType("navigation")[0];
  const protocol = nav !== undefined && "nextHopProtocol" in nav ? nav.nextHopProtocol : undefined;
  return typeof protocol === "string" ? protocol : undefined;
}

function rowButton(key: string): HTMLButtonElement | null {
  return document.querySelector<HTMLButtonElement>(`button[data-row-key="${CSS.escape(key)}"]`);
}

export interface ScanScreenProps {
  owner: string;
  repo: string;
  scansEnabled: boolean;
  /** The server-config message while scans are off. */
  message?: string;
  /** True for the demo repository: slow or failed live data falls back on the saved result. */
  demo: boolean;
  /** Scan page of the saved demo result, for "Show saved result" on other repositories. */
  demoPath: string;
  /** The query string the page was requested with, so the first render matches the server. */
  initialSearch: string;
}

export function ScanScreen({ owner, repo, scansEnabled, message, demo, demoPath, initialSearch }: ScanScreenProps) {
  const store = useMemo(createStore, []);
  const state = useSyncExternalStore(store.subscribe, store.get, () => SERVER_STATE);
  const [query, setQuery] = useState<LedgerQuery>(() => filtersFromQuery(initialSearch));
  const [openCount, setOpenCount] = useState(0);
  const [sheetOpen, setSheetOpen] = useState(false);
  const [shortcutsOpen, setShortcutsOpen] = useState(false);
  const [offerSaved, setOfferSaved] = useState(false);
  const [offline, setOffline] = useState(false);
  const [now, setNow] = useState(() => Date.now());
  const [planStartedAt, setPlanStartedAt] = useState<number | undefined>();
  const [errorAt, setErrorAt] = useState<number | undefined>();
  const [urgent, setUrgent] = useState<{ text: string; seq: number } | undefined>();
  const ctxRef = useRef<ScanContext | undefined>(undefined);
  const abortRef = useRef<AbortController | undefined>(undefined);
  const demoRef = useRef<ReturnType<typeof createDemoHooks> | undefined>(undefined);
  const openerRef = useRef<string | undefined>(undefined);
  const pushedRef = useRef(false);
  const shortcutOpenerRef = useRef<Element | null>(null);

  const announce = useCallback((text: string) => setUrgent((u) => ({ text, seq: (u?.seq ?? 0) + 1 })), []);

  const writeQuery = useCallback((next: LedgerQuery, mode: "push" | "replace") => {
    setQuery(next);
    const qs = filtersToQuery(next);
    const url = `${window.location.pathname}${qs ? `?${qs}` : ""}`;
    if (mode === "push") window.history.pushState(null, "", url);
    else window.history.replaceState(null, "", url);
  }, []);

  useEffect(() => {
    const onPop = () => {
      pushedRef.current = false;
      setQuery(filtersFromQuery(window.location.search));
    };
    window.addEventListener("popstate", onPop);
    return () => window.removeEventListener("popstate", onPop);
  }, []);

  const start = useCallback(
    (kind: "run" | "resume") => {
      abortRef.current?.abort();
      const controller = new AbortController();
      abortRef.current = controller;
      setOfferSaved(false);
      const ctx: ScanContext = {
        owner,
        repo,
        api: createApiClient(),
        dispatch: store.dispatch,
        getState: store.get,
        signal: controller.signal,
        maxOpenRequests: openRequestLimit(pageProtocol()),
      };
      if (demo) {
        demoRef.current ??= createDemoHooks(loadSaved, store.dispatch, () => setOfferSaved(true));
        ctx.demo = demoRef.current;
      }
      ctxRef.current = ctx;
      if (kind === "run") setPlanStartedAt(Date.now());
      void (kind === "run" ? runScan(ctx) : resumeScan(ctx));
    },
    [owner, repo, demo, store],
  );

  const showSaved = useCallback(() => {
    if (!demo) {
      window.location.assign(demoPath);
      return;
    }
    void loadSaved().then(
      (s) => store.dispatch({ type: "saved-loaded", saved: toSavedData(s) }),
      () => announce("The saved result could not be loaded."),
    );
  }, [demo, demoPath, store, announce]);

  useEffect(() => {
    const link = filtersFromQuery(window.location.search).link;
    if (link !== undefined) store.dispatch({ type: "selected", key: link });
    if (scansEnabled) start("run");
    else
      void loadSaved().then(
        (s) => store.dispatch({ type: "saved-loaded", saved: toSavedData(s) }),
        () => undefined,
      );
    return () => abortRef.current?.abort();
  }, [scansEnabled, start, store]);

  const ticking = state.phase === "planning" || state.phase === "checking" || state.phase === "rate-limited";
  useEffect(() => {
    if (!ticking) return;
    setNow(Date.now());
    const timer = setInterval(() => setNow(Date.now()), 1000);
    return () => clearInterval(timer);
  }, [ticking]);

  const errorCode = state.error?.code;
  useEffect(() => {
    if (state.phase === "error" || state.phase === "rate-limited") {
      setErrorAt(Date.now());
      if (state.error) announce(state.error.message);
    }
  }, [state.phase, errorCode, state.error, announce]);

  const prog = progress(state);
  const lastPhase = useRef(state.phase);
  useEffect(() => {
    if (lastPhase.current === state.phase) return;
    lastPhase.current = state.phase;
    const counted = `${prog.decided.toLocaleString("en-US")} of ${prog.total.toLocaleString("en-US")} links`;
    if (state.phase === "done") announce(`Finished. Checked ${counted}.`);
    if (state.phase === "cancelled") announce(`Cancelled: ${counted} checked.`);
  }, [state.phase, prog.decided, prog.total, announce]);

  useEffect(() => {
    const update = () => setOffline(!navigator.onLine);
    update();
    window.addEventListener("online", update);
    window.addEventListener("offline", update);
    return () => {
      window.removeEventListener("online", update);
      window.removeEventListener("offline", update);
    };
  }, []);

  const rows = ledgerRows(state, query);

  const select = useCallback(
    (key: string, how: "pointer" | "keyboard") => {
      store.dispatch({ type: "selected", key });
      setOpenCount((n) => n + 1);
      const row = ledgerRows(store.get(), query).find((r) => r.key === key);
      if (row) announce(selectionAnnouncement(row, row.status === "decided" ? VERDICT_WORDS[row.verdict] : row.status === "unchecked" ? "Unchecked" : "Pending"));
      openerRef.current = key;
      if (query.link !== key) {
        writeQuery({ ...query, link: key }, query.link === undefined ? "push" : "replace");
        if (query.link === undefined) pushedRef.current = true;
      }
      if (how === "pointer" && isPhone())
        requestAnimationFrame(() => document.getElementById(COMPARISON_HEADING_ID)?.focus() ?? document.getElementById(COMPARISON_ID)?.focus());
      // A pending row is sent next and its recall starts at once (Requirements 3.10, 7.3).
      const s = store.get();
      const entry = s.entries.get(key);
      const ctx = ctxRef.current;
      if (ctx && isRunning(s)) selectionChanged(ctx);
      else if (s.phase === "done" && entry && canQueue(entry.recall) && entry.recall.status !== "done" && ctx) void recallNow(ctx, key);
    },
    [store, query, writeQuery, announce],
  );

  const back = useCallback(() => {
    const opener = openerRef.current;
    if (pushedRef.current) window.history.back();
    else writeQuery({ ...query, link: undefined }, "replace");
    pushedRef.current = false;
    requestAnimationFrame(() => {
      const target = restoreTarget(opener, ledgerRows(store.get(), { verdicts: query.verdicts, ...(query.file ? { file: query.file } : {}) }));
      if (target !== undefined) rowButton(target)?.focus();
    });
  }, [query, writeQuery, store]);

  // A filter that hides the selected row moves the selection to the first visible row.
  useEffect(() => {
    const s = store.get();
    if (s.selected === undefined || rows.length === 0) return;
    const next = rowAfterFilter(s.selected, rows);
    if (next !== undefined && next !== s.selected) store.dispatch({ type: "selected", key: next });
  }, [rows, store]);

  useEffect(() => {
    const onKey = (event: KeyboardEvent) => {
      if (shortcutsOpen || sheetOpen) return;
      const target = event.target instanceof HTMLElement ? event.target : null;
      const action = shortcutFor(event, isTextField(target));
      if (action === undefined) return;
      const list = ledgerRows(store.get(), query);
      switch (action) {
        case "focus-file-filter": {
          event.preventDefault();
          const inline = document.getElementById(FILE_FILTER_ID);
          if (inline && inline.offsetParent !== null) inline.focus();
          else setSheetOpen(true);
          return;
        }
        case "previous-row":
        case "next-row": {
          if (list.length === 0) return;
          event.preventDefault();
          const at = list.findIndex((r) => r.key === store.get().selected);
          const next = action === "next-row" ? Math.min(at + 1, list.length - 1) : Math.max(at - 1, 0);
          select(list[at < 0 ? 0 : next].key, "keyboard");
          return;
        }
        case "show-shortcuts":
          event.preventDefault();
          shortcutOpenerRef.current = document.activeElement;
          setShortcutsOpen(true);
          return;
        case "close":
          if (query.link !== undefined && isPhone()) {
            event.preventDefault();
            back();
          }
          return;
      }
    };
    document.addEventListener("keydown", onKey);
    return () => document.removeEventListener("keydown", onKey);
  }, [shortcutsOpen, sheetOpen, store, query, select, back]);

  const buildExport = useCallback(
    async (format: ReportFormat) => {
      const s = store.get();
      const repoRef = (s.plan ?? s.savedPlan)?.repo;
      if (!repoRef) throw new Error("There is nothing to export yet.");
      const { buildExport: build } = await import("../lib/scan/export");
      const opts = { partial: isPartial(s), ...(s.savedBanner ? { savedAt: s.savedBanner.savedAt } : {}) };
      return build(s.entries, format, repoRef, fetchRaw, opts);
    },
    [store],
  );

  const notices = noticesFor({
    state,
    owner,
    repo,
    now,
    scansEnabled,
    ...(message !== undefined ? { scansOffMessage: message } : {}),
    demo,
    offerSaved,
    offline,
    query,
    ...(planStartedAt !== undefined ? { planStartedAt } : {}),
    ...(errorAt !== undefined ? { errorAt } : {}),
  });

  const progressText = state.phase === "checking" || state.phase === "recalling" ? progressAnnouncement(counters(state), prog.total) : "";

  const repoUrl = `https://github.com/${owner}/${repo}`;
  const handlers: ScanScreenHandlers = {
    onSelect: (key) => select(key, "pointer"),
    onBack: back,
    onToggleCounter: (k) => writeQuery({ ...toggleCounter(query, k), ...(query.link ? { link: query.link } : {}) }, "replace"),
    onFile: (file) => writeQuery({ ...query, ...(file === undefined ? { file: undefined } : { file }) }, "replace"),
    onClearFilters: () => writeQuery({ verdicts: [], ...(query.link ? { link: query.link } : {}) }, "replace"),
    onOpenSheet: () => setSheetOpen(true),
    onCloseSheet: () => setSheetOpen(false),
    onCloseShortcuts: () => {
      setShortcutsOpen(false);
      const opener = shortcutOpenerRef.current;
      if (opener instanceof HTMLElement) opener.focus();
    },
    onCancel: () => {
      abortRef.current?.abort();
      store.dispatch({ type: "cancelled" });
    },
    onResume: () => start("resume"),
    onRetry: () => start("run"),
    onTryLive: () => start("run"),
    onStartAgain: () => start("run"),
    onShowSaved: showSaved,
    onEditUrl: () => window.location.assign(`/?edit=${encodeURIComponent(repoUrl)}`),
    onScanAnother: () => window.location.assign("/"),
    onRetryRecall: () => {
      const key = store.get().selected;
      const ctx = ctxRef.current;
      if (key === undefined || !ctx || ctx.signal.aborted) return;
      void recallNow(ctx, key);
    },
    buildExport,
  };

  return (
    <ScanScreenView
      owner={owner}
      repo={repo}
      state={state}
      query={query}
      openCount={openCount}
      notices={notices}
      scansEnabled={scansEnabled}
      progressText={progressText}
      urgent={urgent}
      sheetOpen={sheetOpen}
      shortcutsOpen={shortcutsOpen}
      {...handlers}
    />
  );
}
