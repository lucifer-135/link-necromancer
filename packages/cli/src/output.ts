/**
 * Report writer: stdout by default, or an atomic file replacement.
 *
 * A file target is written to a fresh temp file in the same directory
 * (created with O_EXCL, so an existing name or symlink is never followed) and
 * then renamed over the target. Readers see the old file or the new one,
 * never a partial write. The temp file is removed when any step fails.
 */

import { randomBytes } from "node:crypto";
import { open, rename, rm } from "node:fs/promises";
import { basename, dirname, join } from "node:path";

export interface ReportTarget {
  file?: string;
  stdout: NodeJS.WritableStream;
}

export async function writeReport(text: string, target: ReportTarget): Promise<void> {
  if (target.file === undefined) {
    await writeStream(target.stdout, text);
    return;
  }
  await writeFileAtomic(target.file, text);
}

function writeStream(stream: NodeJS.WritableStream, text: string): Promise<void> {
  return new Promise((resolve, reject) => {
    stream.write(text, (err) => (err ? reject(err) : resolve()));
  });
}

async function writeFileAtomic(file: string, text: string): Promise<void> {
  const temp = join(dirname(file), `.${basename(file)}.${randomBytes(6).toString("hex")}.tmp`);
  let created = false;
  try {
    const handle = await open(temp, "wx", 0o644);
    created = true;
    try {
      await handle.writeFile(text, "utf8");
      await handle.sync();
    } finally {
      await handle.close();
    }
    await rename(temp, file);
    created = false;
  } finally {
    if (created) await rm(temp, { force: true });
  }
}
