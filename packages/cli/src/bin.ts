#!/usr/bin/env node
import { run } from "./main.js";

// Set the exit code instead of calling process.exit so stdout and stderr flush.
process.exitCode = await run(process.argv.slice(2), {
  cwd: process.cwd(),
  env: process.env,
  stdout: process.stdout,
  stderr: process.stderr,
});
