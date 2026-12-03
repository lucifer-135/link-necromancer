"use client";

/**
 * The repository URL field and "Scan" button (Requirements 1.4, 1.5, 19.3).
 * A valid URL navigates to `/scan/<owner>/<repo>`; an invalid one keeps the
 * user here with an inline error tied to the field and sends no request.
 * When scans are off, "Scan" is disabled and the server-config message shows
 * beside it.
 */

import { useRouter } from "next/navigation";
import { useId, useState, type FormEvent } from "react";
import { HttpError } from "../lib/http/errors";
import { parseRepoUrl } from "../lib/repo-url";

export type SubmitResult = { ok: true; path: string } | { ok: false; message: string };

const FALLBACK_MESSAGE = "Enter a GitHub repository URL like https://github.com/octocat/Hello-World.";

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
  onChange: (value: string) => void;
  onSubmit: (event: FormEvent<HTMLFormElement>) => void;
}

/** Markup only, so it renders on the server and in tests without a router. */
export function RepoFormView({ value, error, scansEnabled, message, onChange, onSubmit }: RepoFormViewProps) {
  const id = useId();
  const inputId = `${id}-url`;
  const errorId = `${id}-error`;
  const offId = `${id}-off`;
  const describedBy = [error ? errorId : undefined, scansEnabled ? undefined : offId].filter(Boolean).join(" ");

  return (
    <form noValidate onSubmit={onSubmit} className="flex flex-col gap-2">
      <label htmlFor={inputId} className="text-sm text-muted">
        GitHub repository URL
      </label>
      <div className="flex flex-col gap-2 sm:flex-row">
        <input
          id={inputId}
          name="repoUrl"
          type="url"
          inputMode="url"
          autoComplete="off"
          autoCapitalize="none"
          spellCheck={false}
          placeholder="https://github.com/octocat/Hello-World"
          value={value}
          onChange={(e) => onChange(e.target.value)}
          aria-invalid={error ? true : undefined}
          aria-describedby={describedBy === "" ? undefined : describedBy}
          className="min-h-11 min-w-0 flex-1 rounded-control border border-rule bg-panel px-3 font-mono text-sm text-ink placeholder:text-muted aria-invalid:border-ink"
        />
        <button
          type="submit"
          disabled={!scansEnabled}
          aria-describedby={scansEnabled ? undefined : offId}
          className="min-h-11 rounded-control bg-ink px-6 font-semibold text-ground disabled:cursor-not-allowed disabled:border disabled:border-rule disabled:bg-panel disabled:text-muted"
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
        <p id={offId} className="text-sm text-muted">
          {message}
        </p>
      )}
    </form>
  );
}

export interface RepoFormProps {
  scansEnabled: boolean;
  message?: string;
  /** Pre-filled value, e.g. when the scan page sends an invalid URL back. */
  defaultValue?: string;
}

export function RepoForm({ scansEnabled, message, defaultValue = "" }: RepoFormProps) {
  const router = useRouter();
  const [value, setValue] = useState(defaultValue);
  const [error, setError] = useState<string | undefined>();

  function onSubmit(event: FormEvent<HTMLFormElement>) {
    event.preventDefault();
    if (!scansEnabled) return;
    const result = submitRepoUrl(value, (path) => router.push(path));
    setError(result.ok ? undefined : result.message);
  }

  return (
    <RepoFormView
      value={value}
      error={error}
      scansEnabled={scansEnabled}
      message={message}
      onChange={(next) => {
        setValue(next);
        if (error) setError(undefined);
      }}
      onSubmit={onSubmit}
    />
  );
}
