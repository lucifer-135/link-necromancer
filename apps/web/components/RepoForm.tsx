"use client";

/**
 * The repository URL field and "Scan" button (Requirements 1.4, 1.5, 19.3).
 * A valid URL navigates to `/scan/<owner>/<repo>`; an invalid one keeps the
 * user here with an inline error tied to the field and sends no request.
 * When scans are off, "Scan" is disabled and the server-config message shows
 * beside it. Under the field, "Try it on" offers one repository as a button
 * that fills the field and starts the scan, and a link to the demo scan; with
 * scans off only the link shows. Scan is the page's one filled button.
 */

import { useRouter } from "next/navigation";
import { SCAN_START_EVENT } from "./lantern/LanternScene";
import { useId, useState, type FormEvent } from "react";
import { HttpError } from "../lib/http/errors";
import { formatRepoUrl, parseRepoName, parseRepoUrl } from "../lib/repo-url";
import { QUIET_BUTTON, STANDALONE_LINK } from "./buttons";

export type SubmitResult = { ok: true; path: string } | { ok: false; message: string };

const FALLBACK_MESSAGE = "Enter a GitHub repository URL like https://github.com/octocat/Hello-World.";

/** The GitHub URL of an `owner/repo` name, as it is written into the field. */
export function repoUrlFor(name: string): string {
  const [owner = "", repo = ""] = name.split("/");
  return formatRepoUrl({ owner, repo });
}

/** Parses the value and navigates when it is a repository URL. Makes no request. */
export function submitRepoUrl(value: string, navigate: (path: string) => void): SubmitResult {
  try {
    const { owner, repo } = parseRepoUrl(value);
    const path = `/scan/${encodeURIComponent(owner)}/${encodeURIComponent(repo)}`;
    navigate(path);
    return { ok: true, path };
  } catch (err) {
    return { ok: false, message: err instanceof HttpError ? err.message : FALLBACK_MESSAGE };
  }
}

export interface RepoFormViewProps {
  value: string;
  error?: string;
  scansEnabled: boolean;
  /** The server-config message shown while scans are off. */
  message?: string;
  /** `owner/repo` offered under the field as a button that fills it and starts the scan. */
  tryRepo?: string;
  /** Path of the demo scan, offered as a link under the field. */
  demoHref?: string;
  onChange: (value: string) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
  onTry?: (name: string) => void;
}

/** Markup only, so it renders on the server and in tests without a router. */
export function RepoFormView({ value, error, scansEnabled, message, tryRepo, demoHref, onChange, onSubmit, onTry }: RepoFormViewProps) {
  const id = useId();
  const inputId = `${id}-url`;
  const errorId = `${id}-error`;
  const offId = `${id}-off`;
  const describedBy = [error ? errorId : undefined, scansEnabled ? undefined : offId].filter(Boolean).join(" ");

  return (
    <form noValidate onSubmit={onSubmit} className="flex flex-col gap-2">
      <label htmlFor={inputId} className="sr-only">
        GitHub repository URL
      </label>
      <div className="flex flex-col gap-2.5 sm:flex-row">
        <input
          id={inputId}
          name="repoUrl"
          type="url"
          inputMode="url"
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          placeholder="https://github.com/owner/repository"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          aria-invalid={error ? true : undefined}
          aria-describedby={describedBy === "" ? undefined : describedBy}
          className="min-h-11 min-w-0 rounded-control border-2 border-rule bg-panel px-4 text-base text-ink placeholder:text-muted aria-invalid:border-ink sm:h-15 sm:w-[540px] sm:text-lg sm:font-normal"
        />
        <button
          type="submit"
          disabled={!scansEnabled}
          aria-describedby={scansEnabled ? undefined : offId}
          className={`min-h-11 rounded-control px-9 text-lg sm:h-15 ${
            scansEnabled ? "bg-lamp text-ground hover:bg-then" : "cursor-not-allowed border-2 border-rule bg-panel font-normal text-muted"
          }`}
        >
          Scan
        </button>
      </div>
      {error ? (
        <p id={errorId} className="text-sm font-semibold text-ink">
          {error}
        </p>
      ) : null}
      {scansEnabled ? null : (
        <p id={offId} className="text-sm text-ink">
          {message}
        </p>
      )}
      {demoHref !== undefined ? (
        <p className="flex flex-wrap items-center gap-x-3 text-sm text-ink">
          Try it on
          {scansEnabled && tryRepo !== undefined ? (
            <>
              <button type="button" onClick={onTry ? () => onTry(tryRepo) : undefined} className={`${QUIET_BUTTON} font-mono`}>
                {tryRepo}
              </button>
              or
            </>
          ) : null}
          <a href={demoHref} className={`${STANDALONE_LINK} text-ink underline decoration-rule underline-offset-4 hover:decoration-ink`}>
            the demo scan
          </a>
        </p>
      ) : null}
    </form>
  );
}

export interface RepoFormProps {
  scansEnabled: boolean;
  message?: string;
  /** `owner/repo` for the "Try it on" button. */
  tryRepo?: string;
  /** Path of the demo scan for the "Try it on" link. */
  demoHref?: string;
  /** Pre-filled value, e.g. when the scan page sends an invalid URL back. */
  defaultValue?: string;
}

export function RepoForm({ scansEnabled, message, tryRepo, demoHref, defaultValue = "" }: RepoFormProps) {
  const router = useRouter();
  // The figure on the landing page is gone once a scan starts.
  const startScan = (path: string) => {
    window.dispatchEvent(new Event(SCAN_START_EVENT));
    router.push(path);
  };
  const [value, setValue] = useState(defaultValue);
  const [error, setError] = useState<string | undefined>();

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!scansEnabled) return;
    const result = submitRepoUrl(value, startScan);
    setError(result.ok ? undefined : result.message);
  }

  function onTry(name: string) {
    if (!scansEnabled || parseRepoName(name) === undefined) return;
    const url = repoUrlFor(name);
    setValue(url);
    setError(undefined);
    submitRepoUrl(url, startScan);
  }

  return (
    <RepoFormView
      value={value}
      error={error}
      scansEnabled={scansEnabled}
      message={message}
      tryRepo={tryRepo}
      demoHref={demoHref}
      onTry={onTry}
      onChange={(next) => {
        setValue(next);
        if (error) setError(undefined);
      }}
      onSubmit={onSubmit}
    />
  );
}
