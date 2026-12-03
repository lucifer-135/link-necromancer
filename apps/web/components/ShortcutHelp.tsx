"use client";

/**
 * The shortcut list dialog opened with `?` (design, Keyboard). A native modal
 * <dialog>: the browser traps focus and Escape closes it; the scan screen
 * returns focus to the opener through `onClose`.
 */

import { useEffect, useId, useRef } from "react";
import { SHORTCUTS } from "../lib/ui/shortcuts";

export interface ShortcutHelpProps {
  open: boolean;
  onClose: () => void;
}

export function ShortcutHelp({ open, onClose }: ShortcutHelpProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const headingId = useId();

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (open && !dialog.open) dialog.showModal();
    if (!open && dialog.open) dialog.close();
  }, [open]);

  return (
    <dialog
      ref={ref}
      aria-labelledby={headingId}
      onClose={onClose}
      className="m-auto w-full max-w-xl border border-rule bg-raised p-6 text-base text-ink backdrop:bg-ground/80"
    >
      <h2 id={headingId} className="text-lg font-sans">
        Keyboard shortcuts
      </h2>
      <table className="mt-4 w-full border-collapse text-left text-sm">
        <thead>
          <tr className="border-b border-rule text-muted">
            <th scope="col" className="py-2 pr-4 font-normal">
              Key
            </th>
            <th scope="col" className="py-2 pr-4 font-normal">
              Where
            </th>
            <th scope="col" className="py-2 font-normal">
              What it does
            </th>
          </tr>
        </thead>
        <tbody>
          {SHORTCUTS.map((s) => (
            <tr key={s.keys.join(" ")} className="border-b border-rule align-top">
              <td className="py-2 pr-4">
                <span className="flex flex-wrap gap-1">
                  {s.keys.map((k) => (
                    <kbd key={k} className="rounded-control border border-rule px-1.5 font-mono text-sm text-ink">
                      {k}
                    </kbd>
                  ))}
                </span>
              </td>
              <td className="py-2 pr-4 text-muted">{s.context}</td>
              <td className="py-2">{s.action}</td>
            </tr>
          ))}
        </tbody>
      </table>
      <div className="mt-6 flex justify-end">
        <button
          type="button"
          onClick={() => ref.current?.close()}
          className="min-h-11 min-w-11 rounded-control border border-rule px-4 text-ink hover:bg-panel"
        >
          Close
        </button>
      </div>
    </dialog>
  );
}
