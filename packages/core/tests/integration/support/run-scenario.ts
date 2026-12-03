/**
 * Runs one fixture scenario end to end: a one-line Markdown file holding the
 * scenario's link goes through `scan()` with fixture ports.
 */

import path from "node:path";
import { scan } from "../../../src/scan.js";
import type { Finding, ScanResult } from "../../../src/types.js";
import { fixtureNet, type FixtureNet, type Scenario } from "./fixture-net.js";

/** Scan root; nothing is read from disk under it, `readFile` serves the file. */
export const VIRTUAL_ROOT = path.resolve("necro-virtual-root");
export const SCENARIO_FILE = "scenario.md";

export function scenarioMarkdown(s: Scenario): Buffer {
  return Buffer.from(`# ${s.name}\n\nSee [the linked page](${s.url}) for details.\n`, "utf8");
}

export interface ScenarioRun {
  net: FixtureNet;
  result: ScanResult;
  finding: Finding;
  content: Buffer;
}

export async function runScenario(s: Scenario): Promise<ScenarioRun> {
  const linkedAt = s.linkedAt ? new Date(s.linkedAt) : null;
  const net = fixtureNet(s, { linkedAt });
  const content = scenarioMarkdown(s);
  const expectedPath = path.join(VIRTUAL_ROOT, SCENARIO_FILE);
  try {
    const result = await scan([SCENARIO_FILE], s.config ?? {}, net.ports, {
      rootDir: VIRTUAL_ROOT,
      readFile: async (p) => {
        if (p !== expectedPath) throw new Error(`unexpected read of ${p}`);
        return content;
      },
    });
    if (result.findings.length !== 1) {
      throw new Error(`${s.name}: expected one finding, got ${result.findings.length}`);
    }
    return { net, result, finding: result.findings[0]!, content };
  } catch (err) {
    await net.close();
    throw err;
  }
}
