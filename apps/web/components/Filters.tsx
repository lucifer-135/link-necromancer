"use client";

/**
 * The file filter (Requirement 4.6). From 640 px it sits inline in the
 * header; below 640 px a "Filters" button opens it in a sheet (a native modal
 * <dialog>, so focus stays inside and Escape closes it). Children, such as
 * the counters, are repeated in the sheet.
 */

import { useEffect, useId, useRef, type ReactNode } from "react";

export interface FiltersProps {
  files: string[];
  file?: string;
  /** Id of the inline select; `/` focuses it. */
  fileFilterId: string;
  sheetOpen: boolean;
  onFile?: (file: string | undefined) => void;
  onOpenSheet?: () => void;
  onCloseSheet?: () => void;
  children?: ReactNode;
}

function FileSelect({ id, files, file, onFile }: { id: string; files: string[]; file?: string; onFile?: (f: string | undefined) => void }) {
  return (
    <span className="flex w-full min-w-0 max-w-60 flex-col gap-1">
      <label htmlFor={id} className="text-xs text-muted">
        File
      </label>
      <select
        id={id}
        value={file ?? ""}
        onChange={(e) => onFile?.(e.target.value === "" ? undefined : e.target.value)}
        className="w-full max-w-60 min-h-11 min-w-0 truncate rounded-control border border-rule bg-panel px-3 font-mono text-sm text-ink"
      >
        <option value="">All files</option>
        {files.map((f) => (
          <option key={f} value={f}>
            {f}
          </option>
        ))}
      </select>
    </span>
  );
}

export function Filters({ files, file, fileFilterId, sheetOpen, onFile, onOpenSheet, onCloseSheet, children }: FiltersProps) {
  const ref = useRef<HTMLDialogElement>(null);
  const headingId = useId();
  const sheetSelectId = `${fileFilterId}-sheet`;

  useEffect(() => {
    const dialog = ref.current;
    if (!dialog) return;
    if (sheetOpen && !dialog.open) dialog.showModal();
    if (!sheetOpen && dialog.open) dialog.close();
  }, [sheetOpen]);

  return (
    <>
      <div className="hidden sm:flex">
        <FileSelect id={fileFilterId} files={files} file={file} onFile={onFile} />
      </div>
      <button
        type="button"
        aria-haspopup="dialog"
        onClick={onOpenSheet}
        className="min-h-11 rounded-control border border-rule px-4 text-sm text-ink hover:bg-raised sm:hidden"
      >
        Filters{file ? " (1 file)" : ""}
      </button>
      <dialog
        ref={ref}
        aria-labelledby={headingId}
        onClose={onCloseSheet}
        className="mt-auto mb-0 w-full max-w-none border-t border-rule bg-raised p-4 text-ink backdrop:bg-ground/80 sm:hidden"
      >
        <h2 id={headingId} className="text-base font-semibold">
          Filters
        </h2>
        <div className="mt-4 flex flex-col gap-4">
          {children}
          <FileSelect id={sheetSelectId} files={files} file={file} onFile={onFile} />
        </div>
        <div className="mt-6 flex justify-end">
          <button
            type="button"
            onClick={() => ref.current?.close()}
            className="min-h-11 min-w-11 rounded-control border border-rule px-4 text-sm text-ink hover:bg-panel"
          >
            Done
          </button>
        </div>
      </dialog>
    </>
  );
}
