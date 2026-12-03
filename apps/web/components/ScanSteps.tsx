/**
 * The steps shown while a scan starts: read the repository, find the links,
 * check the links. Each step shows only state the page really has. The plan
 * is one request that reads the files and finds the links together, so while
 * it is open both steps say "Working" and the page does not claim which comes
 * first. Once the plan arrives, the numbers come from it (files read, links
 * found); checking shows how many links have a verdict. The state is written
 * as a word, never carried by colour or motion alone.
 */

import { progress } from "../lib/scan/selectors";
import type { ScanState } from "../lib/scan/state";

export type StepState = "waiting" | "working" | "done";

export interface ScanStep {
  id: "read" | "find" | "check";
  label: string;
  state: StepState;
  detail?: string;
}

const STATE_WORDS: Readonly<Record<StepState, string>> = { waiting: "Waiting", working: "Working", done: "Done" };

function count(n: number, one: string, many: string): string {
  return `${n.toLocaleString("en-US")} ${n === 1 ? one : many}`;
}

/** The three steps for a scan state. Reading and finding are done once the plan has arrived. */
export function scanSteps(s: ScanState): ScanStep[] {
  const plan = s.plan;
  if (!plan) {
    return [
      { id: "read", label: "Read the repository", state: "working" },
      { id: "find", label: "Find the links", state: "working" },
      { id: "check", label: "Check the links", state: "waiting" },
    ];
  }
  const p = progress(s);
  const checkDone = s.phase === "recalling" || s.phase === "done";
  return [
    { id: "read", label: "Read the repository", state: "done", detail: count(plan.files.length, "file", "files") },
    { id: "find", label: "Find the links", state: "done", detail: count(plan.targets.length, "link", "links") },
    {
      id: "check",
      label: "Check the links",
      state: checkDone ? "done" : "working",
      detail: `${(p.decided + p.unchecked).toLocaleString("en-US")} of ${p.total.toLocaleString("en-US")}`,
    },
  ];
}

export function ScanStepList({ steps }: { steps: ScanStep[] }) {
  return (
    <ol className="flex flex-col">
      {steps.map((step) => (
        <li key={step.id} className="grid grid-cols-[1fr_auto] items-baseline gap-x-6 gap-y-1 border-t border-rule py-3 text-base first:border-t-0">
          <span className={step.state === "waiting" ? "text-muted" : "text-ink"}>{step.label}</span>
          <span className="text-right text-sm text-muted tabular-nums">
            {STATE_WORDS[step.state]}
            {step.detail !== undefined ? `, ${step.detail}` : ""}
          </span>
        </li>
      ))}
    </ol>
  );
}
