"use client";

/**
 * "Export" menu (Requirement 9): JSON, SARIF, Markdown and patch, built in
 * the browser by `lib/scan/export.ts` from the decided findings. The menu
 * states how many targets are missing because they were not checked.
 */

import { useId, useState } from "react";
import type { ReportFormat } from "@link-necromancer/core/pure";

/** Menu labels; `lib/scan/export.ts` (Node-only core import) is loaded by the caller's `build`. */
export const EXPORT_FORMATS: readonly { format: ReportFormat; label: string }[] = [
  { format: "json", label: "JSON" },
  { format: "sarif", label: "SARIF" },
  { format: "markdown", label: "Markdown" },
  { format: "patch", label: "Patch (unified diff)" },
];

export interface ExportMenuViewProps {
  open: boolean;
  unchecked: number;
  pending: number;
  /** "Saved <date>" when the data is the saved result. */
  savedLabel?: string;
  busy?: ReportFormat;
  error?: string;
  onToggle?: () => void;
  onExport?: (format: ReportFormat) => void;
}

export function ExportMenuView({ open, unchecked, pending, savedLabel, busy, error, onToggle, onExport }: ExportMenuViewProps) {
  const menuId = useId();
  const missing = unchecked + pending;
  return (
    <div className="relative">
      <button
        type="button"
        aria-expanded={open}
        aria-controls={menuId}
        onClick={onToggle}
        className="min-h-11 rounded-control border border-rule px-4 text-sm text-ink hover:bg-raised"
      >
        Export <span aria-hidden="true">▾</span>
      </button>
      {open ? (
        <div id={menuId} className="absolute right-0 z-10 mt-2 w-72 max-w-[calc(100vw-2rem)] border border-rule bg-raised p-2">
          <ul>
            {EXPORT_FORMATS.map((f) => (
              <li key={f.format}>
                <button
                  type="button"
                  disabled={busy !== undefined}
                  onClick={onExport ? () => onExport(f.format) : undefined}
                  className="flex min-h-11 w-full items-center px-3 text-left text-sm text-ink hover:bg-panel disabled:text-muted"
                >
                  {busy === f.format ? `${f.label}: preparing` : f.label}
                </button>
              </li>
            ))}
          </ul>
          {missing > 0 ? (
            <p className="border-t border-rule px-3 pt-2 text-xs text-muted">
              {missing.toLocaleString("en-US")} {missing === 1 ? "link is" : "links are"} not in the export: they were not checked.
            </p>
          ) : null}
          {savedLabel ? <p className="px-3 pt-2 text-xs text-muted">{savedLabel}</p> : null}
          {error ? <p className="px-3 pt-2 text-xs font-semibold text-ink">{error}</p> : null}
        </div>
      ) : null}
    </div>
  );
}

export interface ExportMenuProps {
  unchecked: number;
  pending: number;
  savedLabel?: string;
  /** Builds and returns the file; errors are shown in the menu. */
  build: (format: ReportFormat) => Promise<{ filename: string; blob: Blob }>;
}

export function ExportMenu({ unchecked, pending, savedLabel, build }: ExportMenuProps) {
  const [open, setOpen] = useState(false);
  const [busy, setBusy] = useState<ReportFormat | undefined>();
  const [error, setError] = useState<string | undefined>();

  async function onExport(format: ReportFormat) {
    setBusy(format);
    setError(undefined);
    try {
      const { filename, blob } = await build(format);
      const url = URL.createObjectURL(blob);
      const a = document.createElement("a");
      a.href = url;
      a.download = filename;
      a.click();
      URL.revokeObjectURL(url);
      setOpen(false);
    } catch {
      setError("The export could not be built. The files it needs could not be read.");
    } finally {
      setBusy(undefined);
    }
  }

  return (
    <ExportMenuView
      open={open}
      unchecked={unchecked}
      pending={pending}
      savedLabel={savedLabel}
      busy={busy}
      error={error}
      onToggle={() => setOpen((o) => !o)}
      onExport={(f) => void onExport(f)}
    />
  );
}
