import type { Dirent } from 'node:fs';
import { access, readdir, readFile } from 'node:fs/promises';
import { basename, dirname, join, relative, resolve } from 'node:path';
import { fileId, idPrefix } from './ids.js';
import type { StatusWords } from './states.js';
import { parseTicket, ticketIds } from './ticket.js';
import type { Ticket, TicketFile } from './ticket.js';

const SKIPPED_FOLDERS: ReadonlySet<string> = new Set(['node_modules', 'templates', 'vendor', 'dist', 'build']);
const TICKET_FOLDER_NAME: string = 'tickets';

export type TicketFolder = {
  /** Absolute path. */
  readonly path: string;
  readonly tickets: readonly Ticket[];
  /** Markdown files in the folder that hold no ticket, such as README.md. */
  readonly otherFiles: readonly string[];
};

export type ReadOptions = {
  /** Status wordings of your own, added to the known ones. */
  readonly words?: StatusWords;
  /**
   * The file that proves a ticket is done, such as `verification/{id}.md`, from the folder that holds the ticket
   * folder. A ticket without a status is done when it exists. It must hold `{id}`: one file proves one ticket.
   */
  readonly evidence?: string;
};

type FolderFiles = {
  readonly path: string;
  readonly files: readonly TicketFile[];
};

function isWantedFolder(entry: Dirent): boolean {
  return entry.isDirectory() && !entry.name.startsWith('.') && !SKIPPED_FOLDERS.has(entry.name);
}

async function readEntries(path: string): Promise<readonly Dirent[]> {
  const entries: readonly Dirent[] = await readdir(path, { withFileTypes: true });
  return entries.toSorted((a: Dirent, b: Dirent): number => (a.name < b.name ? -1 : 1));
}

/** Markdown files under a folder, by path. `._x.md` is macOS's own side file and is left out. */
async function readMarkdownFiles(path: string, root: string = path): Promise<readonly TicketFile[]> {
  let files: TicketFile[] = [];
  for (const entry of await readEntries(path)) {
    const child: string = join(path, entry.name);
    if (isWantedFolder(entry)) {
      files.push(...(await readMarkdownFiles(child, root)));
    } else if (entry.isFile() && entry.name.endsWith('.md') && !entry.name.startsWith('.')) {
      files.push({ file: relative(root, child).replaceAll('\\', '/'), text: await readFile(child, 'utf8') });
    }
  }
  return files;
}

/** The `tickets` folders under a path, the outer ones only. */
async function findTicketFolders(path: string): Promise<readonly string[]> {
  let found: string[] = [];
  for (const entry of await readEntries(path)) {
    if (isWantedFolder(entry)) {
      const child: string = join(path, entry.name);
      found.push(...(entry.name.toLowerCase() === TICKET_FOLDER_NAME ? [child] : await findTicketFolders(child)));
    }
  }
  return found;
}

/** Whether tickets are what a folder is for: at least half of the Markdown files directly in it are named after one. */
async function holdsTickets(path: string): Promise<boolean> {
  const names: readonly string[] = (await readEntries(path))
    .filter((entry: Dirent): boolean => entry.isFile() && entry.name.endsWith('.md'))
    .map((entry: Dirent): string => entry.name);
  const ticketCount: number = names.filter((name: string): boolean => fileId(name) !== undefined).length;
  return ticketCount > 0 && ticketCount * 2 >= names.length;
}

async function resolveFolders(path: string): Promise<readonly string[]> {
  if (basename(path).toLowerCase() === TICKET_FOLDER_NAME) {
    return [path];
  }
  const below: readonly string[] = await findTicketFolders(path);
  return below.length === 0 && (await holdsTickets(path)) ? [path] : below;
}

async function withEvidence(ticket: Ticket, pattern: string): Promise<Ticket> {
  try {
    await access(pattern.replaceAll('{id}', ticket.id));
  } catch {
    // No file is an answer here, not a failure: the ticket has no proof yet.
    return { ...ticket, evidence: 'absent' };
  }
  return { ...ticket, evidence: 'present', state: ticket.state === 'unstated' ? 'done' : ticket.state };
}

/**
 * Read the tickets under some paths. A path is a ticket folder, or a repository whose folders named `tickets` are read.
 * Every ticket is read against the ids of all of them, so a ticket may wait for one in another folder.
 */
export async function readTicketFolders(paths: readonly string[], options: ReadOptions = {}): Promise<readonly TicketFolder[]> {
  if (options.evidence !== undefined && !options.evidence.includes('{id}')) {
    throw new RangeError(`the evidence file needs {id} in its path, which "${options.evidence}" has not: one file cannot prove every ticket`);
  }
  let folders: FolderFiles[] = [];
  for (const path of paths) {
    for (const folder of await resolveFolders(resolve(path))) {
      if (!folders.some((known: FolderFiles): boolean => known.path === folder)) {
        folders.push({ path: folder, files: await readMarkdownFiles(folder) });
      }
    }
  }
  const prefixes: ReadonlySet<string> = new Set(
    folders.flatMap(({ files }: FolderFiles): readonly string[] => files.flatMap(ticketIds).map(idPrefix)),
  );
  let read: TicketFolder[] = [];
  for (const { path, files } of folders) {
    let tickets: Ticket[] = [];
    let otherFiles: string[] = [];
    for (const file of files) {
      const ticket: Ticket | undefined = parseTicket(file, prefixes, options.words);
      if (ticket === undefined) {
        otherFiles.push(file.file);
      } else {
        tickets.push(options.evidence === undefined ? ticket : await withEvidence(ticket, join(dirname(path), options.evidence)));
      }
    }
    read.push({ path, tickets, otherFiles });
  }
  return read;
}
