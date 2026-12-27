// Whether the code a run used is what was committed, and if not, which files and what is in them.
import { type ChildProcessWithoutNullStreams, spawn } from "node:child_process";
import { createHash } from "node:crypto";
import { existsSync, lstatSync, type Stats } from "node:fs";
import { lstat, mkdtemp, readlink, rm } from "node:fs/promises";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { comparePaths, errorText, hashFile, ReceiptError, type Source } from "./receipt.js";

type GitAnswer = {
  readonly code: number;
  readonly stdout: Buffer;
  readonly stderr: string;
};

type GitOptions = {
  /** An index to use in place of the repository's own. */
  readonly index?: string;
  readonly stdin?: Buffer;
};

/**
 * Compares the repository at root with its commit, or only the given paths in it.
 *
 * New files count as changes and ignored files do not. A file that Git was told not to look at is looked at all the
 * same. When Git cannot answer the source is unknown, never clean.
 * A path that names nothing throws a ReceiptError, because Git calls it clean.
 */
export async function readSource(root: string, paths: readonly string[] = []): Promise<Source> {
  for (const path of paths) {
    if (!existsSync(join(root, path)) && (await runGit(root, ["ls-files", "--", path])).stdout.length === 0) {
      throw new ReceiptError(`${path} is not in ${root}, so looking at it would always say clean`);
    }
  }
  const status: GitAnswer = await runGit(root, [
    "status",
    "--porcelain=v1",
    "-z",
    "--untracked-files=all",
    "--no-renames",
    "--ignore-submodules=none",
    "--",
    ...paths,
  ]);
  if (status.code !== 0) return { kind: "unknown", paths, reason: `git status failed: ${firstLine(status.stderr)}` };
  const hidden: GitAnswer = await hiddenChanges(root, paths);
  if (hidden.code !== 0) return { kind: "unknown", paths, reason: `git ls-files failed: ${firstLine(hidden.stderr)}` };
  const head: GitAnswer = await runGit(root, ["rev-parse", "--verify", "HEAD"]);
  if (head.code !== 0) return { kind: "unknown", paths, reason: "the repository has no commit yet" };
  const commit: string = head.stdout.toString("ascii").trim();
  if (status.stdout.length + hidden.stdout.length === 0) return { kind: "clean", commit, paths };
  const top: string = await topFolder(root);
  try {
    const changes: readonly string[] = parseChanges(status.stdout, hidden.stdout);
    let descriptions: string[] = [];
    // One at a time: a tree can have more changed files than a process may hold open.
    for (const change of changes) descriptions.push(await describeChange(join(top, change)));
    return { kind: "dirty", commit, paths, changes, digest: changesDigest(changes, descriptions) };
  } catch (error) {
    if (!(error instanceof ReceiptError)) throw error;
    return { kind: "unknown", paths, reason: error.message };
  }
}

async function topFolder(root: string): Promise<string> {
  return (await runGit(root, ["rev-parse", "--show-toplevel"])).stdout.toString().replace(/\r?\n$/, "");
}

/** The names of changed files that `update-index --assume-unchanged` or `--skip-worktree` hides from git status. */
async function hiddenChanges(root: string, paths: readonly string[]): Promise<GitAnswer> {
  const top: string = await topFolder(root);
  const words: readonly string[] = ["ls-files", "-v", "-s", "-z", "--full-name", "--", ...paths];
  const listed: GitAnswer = await runGit(paths.length > 0 ? root : top, words);
  // Each entry is a letter, a space, the mode, the hash, the stage, a tab and the path. A small letter means
  // assume-unchanged and S means skip-worktree. Latin-1 keeps every byte of a name as it is.
  let marked: readonly string[] = listed.stdout
    .toString("latin1")
    .split("\0")
    .filter((entry: string): boolean => /^[a-zS]/.test(entry));
  if (listed.code !== 0 || marked.length === 0) return { ...listed, stdout: Buffer.alloc(0) };
  const sparse: GitAnswer = await runGit(top, ["config", "--type=bool", "core.sparseCheckout"]);
  if (sparse.stdout.toString().trim() === "true") {
    // What a sparse checkout left out is not here to be edited.
    marked = marked.filter((entry: string): boolean => {
      const name: string = Buffer.from(entry.slice(entry.indexOf("\t") + 1), "latin1").toString();
      return !/^s/i.test(entry) || lstatSync(join(top, name), { throwIfNoEntry: false }) !== undefined;
    });
  }
  // An index of only these files, without the marks and without a time to trust, so Git compares what is in them.
  const scratch: string = await mkdtemp(join(tmpdir(), "run-receipt-"));
  try {
    const index: string = join(scratch, "index");
    const stdin: Buffer = Buffer.from(marked.map((entry: string): string => `${entry.slice(2)}\0`).join(""), "latin1");
    const added: GitAnswer = await runGit(top, ["update-index", "-z", "--index-info"], { index, stdin });
    if (added.code !== 0) return added;
    return await runGit(top, ["ls-files", "--deleted", "--modified", "-z"], { index });
  } finally {
    await rm(scratch, { recursive: true, force: true });
  }
}

/** Each entry of the status is two letters, a space and the path. A folder ends in a slash. Hidden changes are names. */
function parseChanges(status: Buffer, hidden: Buffer): readonly string[] {
  function entries(bytes: Buffer): readonly string[] {
    const text: string = new TextDecoder("utf-8", { fatal: true }).decode(bytes);
    return text.split("\0").filter((entry: string): boolean => entry !== "");
  }
  try {
    const seen: readonly string[] = entries(status).map((entry: string): string => entry.slice(3).replace(/\/$/, ""));
    return [...new Set([...seen, ...entries(hidden)])].sort(comparePaths);
  } catch (error) {
    throw new ReceiptError("the name of a changed file is not UTF-8", { cause: error });
  }
}

/** One hash for a set of changes, by the README's rule. Both lists are already in path order. */
function changesDigest(changes: readonly string[], descriptions: readonly string[]): string {
  const lines: readonly string[] = changes.map(
    (path: string, index: number): string => `${path}\0${descriptions[index] ?? ""}\n`,
  );
  return createHash("sha256").update(lines.join("")).digest("hex");
}

async function describeChange(file: string): Promise<string> {
  let found: Stats;
  try {
    found = await lstat(file);
  } catch (error) {
    if (!existsSync(file)) return "gone";
    throw new ReceiptError(`a changed file could not be read: ${errorText(error)}`, { cause: error });
  }
  if (found.isSymbolicLink())
    return `link:${createHash("sha256")
      .update(await readlink(file))
      .digest("hex")}`;
  if (!found.isDirectory()) return `file:${(await hashFile(file, file)).sha256}`;
  // Git reports a repository inside this one as a folder: a submodule, or a clone that was never added.
  const inner: Source = await readSource(file);
  switch (inner.kind) {
    case "clean":
      return `repository:${inner.commit}:clean`;
    case "dirty":
      return `repository:${inner.commit}:${inner.digest}`;
    case "unknown":
      throw new ReceiptError(`a changed file could not be read: ${file}: ${inner.reason}`);
    default:
      return assertNever(inner);
  }
}

function runGit(folder: string, words: readonly string[], options: GitOptions = {}): Promise<GitAnswer> {
  // In a Git hook, GIT_DIR and GIT_INDEX_FILE would answer for another folder. The lock is left alone so that a
  // receipt never makes a commit somewhere else fail. A path means itself, whatever characters it has.
  const kept: readonly [string, string | undefined][] = Object.entries(process.env).filter(
    ([name]: [string, string | undefined]): boolean => !name.startsWith("GIT_"),
  );
  const env: NodeJS.ProcessEnv = {
    ...Object.fromEntries(kept),
    GIT_OPTIONAL_LOCKS: "0",
    GIT_LITERAL_PATHSPECS: "1",
    LC_ALL: "C",
    ...(options.index === undefined ? {} : { GIT_INDEX_FILE: options.index }),
  };
  return new Promise((resolve: (answer: GitAnswer) => void): void => {
    let child: ChildProcessWithoutNullStreams = spawn("git", words, { cwd: folder, env, windowsHide: true });
    let stdout: Buffer[] = [];
    let stderr: string = "";
    child.stdout.on("data", (block: Buffer): number => stdout.push(block));
    child.stderr.on("data", (block: Buffer): void => {
      stderr += block.toString();
    });
    // Git may end before it has read everything. Its exit code says why.
    child.stdin.on("error", (): void => {});
    child.stdin.end(options.stdin);
    child.on("error", (error: Error): void => resolve({ code: 127, stdout: Buffer.alloc(0), stderr: error.message }));
    child.on("close", (code: number | null): void =>
      resolve({ code: code ?? 1, stdout: Buffer.concat(stdout), stderr }),
    );
  });
}

function firstLine(text: string): string {
  return text.trim().split(/\r?\n/)[0] || "it gave no reason";
}

function assertNever(value: never): never {
  throw new Error("Unexpected source kind", { cause: value });
}
