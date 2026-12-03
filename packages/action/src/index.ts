/**
 * Bundle entry (`dist/index.mjs`): runs the Action and sets the exit code.
 * `process.exitCode` is set instead of calling `process.exit`, so stdout
 * and the output files flush first.
 */

import { main } from "./main.js";

process.exitCode = await main({ env: process.env, stdout: process.stdout });
