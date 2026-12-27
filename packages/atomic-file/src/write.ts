import fsSync from "node:fs";
import fs from "node:fs/promises";
import path from "node:path";
import { setTimeout as sleep } from "node:timers/promises";
import { beginWrite, endWrite, isOvertaken, recordLanded } from "./order.js";
import {
  hasCode,
  isRenameWorthRetrying,
  isWindows,
  jsonText,
  RENAME_DELAY_MS,
  requireUnchanged,
  temporaryPath,
  type AtomicWriteOptions,
} from "./plan.js";

async function modeOf(file: string): Promise<number | undefined> {
  try {
    return (await fs.stat(file)).mode & 0o7777;
  } catch (error: unknown) {
    if (hasCode(error, ["ENOENT"])) {
      return undefined;
    }
    throw error;
  }
}

async function readIfThere(file: string): Promise<Uint8Array | undefined> {
  try {
    return await fs.readFile(file);
  } catch (error: unknown) {
    if (hasCode(error, ["ENOENT"])) {
      return undefined;
    }
    throw error;
  }
}

async function writeSynced(file: string, data: string | Uint8Array, mode: number | undefined): Promise<void> {
  const handle: fs.FileHandle = await fs.open(file, "wx", mode ?? 0o666);
  try {
    if (mode !== undefined) {
      // The umask took bits away when the file was made.
      await handle.chmod(mode);
    }
    await handle.writeFile(data);
    await handle.sync();
  } finally {
    await handle.close();
  }
}

/** Renames, unless a newer write of this process is already in place. */
async function renameWhenFree(from: string, to: string, turn: number, mayBeOvertaken: boolean): Promise<void> {
  for (let attempt: number = 1; ; attempt += 1) {
    if (mayBeOvertaken && isOvertaken(to, turn)) {
      return;
    }
    try {
      // Blocks for one system call, so that no other write can get between the look above and the rename.
      fsSync.renameSync(from, to);
      recordLanded(to, turn);
      return;
    } catch (error: unknown) {
      if (!isRenameWorthRetrying(error, attempt)) {
        throw error;
      }
      await sleep(RENAME_DELAY_MS);
    }
  }
}

/** Makes the rename itself survive a power cut. */
async function syncFolder(folder: string): Promise<void> {
  if (isWindows()) {
    return;
  }
  try {
    const handle: fs.FileHandle = await fs.open(folder, "r");
    try {
      await handle.sync();
    } finally {
      await handle.close();
    }
  } catch {
    // Some file systems cannot sync a folder. The file is in place and synced, so the write has still worked.
  }
}

/**
 * Writes `data` to `file` so that a reader, another writer or a crash finds the old content or the new, never a part.
 * When two writes of this process overlap, the one that was called last stays. Text is written as UTF-8, exactly as
 * given. Folders that are missing are made. When anything fails, the file is as it was and nothing is left beside it.
 */
export async function writeFileAtomic(
  file: string,
  data: string | Uint8Array,
  options: AtomicWriteOptions = {},
): Promise<void> {
  const target: string = path.resolve(file);
  const replace: AtomicWriteOptions["replace"] = options.replace ?? "always";
  const turn: number = beginWrite(target);
  const temporary: string = temporaryPath(target);
  try {
    await fs.mkdir(path.dirname(target), { recursive: true });
    await writeSynced(temporary, data, isWindows() ? undefined : (options.mode ?? (await modeOf(target))));
    if (typeof replace === "object") {
      requireUnchanged(target, await readIfThere(target), replace);
    }
    if (replace === "never") {
      // A rename would replace a file that appeared a moment ago. A link refuses.
      await fs.link(temporary, target);
    } else {
      await renameWhenFree(temporary, target, turn, replace === "always");
    }
  } finally {
    endWrite(target);
    await fs.rm(temporary, { force: true });
  }
  await syncFolder(path.dirname(target));
}

/**
 * `writeFileAtomic` for a value as JSON, indented by two spaces with a newline at the end. What JSON cannot hold, such
 * as NaN or undefined on its own, throws a TypeError before anything is written.
 */
export async function writeJsonAtomic(file: string, value: unknown, options: AtomicWriteOptions = {}): Promise<void> {
  await writeFileAtomic(file, jsonText(value), options);
}
