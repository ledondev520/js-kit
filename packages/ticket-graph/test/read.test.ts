import { describe, expect, it } from 'vitest';
import { dependenciesOf, readState, readyTickets } from '../src/index.js';
import type { Dependency, TicketGraph, TicketNode } from '../src/index.js';
import { findNode, readGraph, waits } from './support.js';

/** Two finished tickets that the ticket under test can name. */
const OTHERS: Readonly<Record<string, string>> = {
  'tickets/PRJ-001-first.md': '# PRJ-001 - First\n',
  'tickets/PRJ-002-second.md': '# PRJ-002 - Second\n',
  'tickets/PRJ-003-third.md': '# PRJ-003 - Third\n',
  'tickets/PRJ-004-fourth.md': '# PRJ-004 - Fourth\n',
};

async function waitsWith(text: string): Promise<readonly string[]> {
  return waits(await readGraph({ ...OTHERS, 'tickets/PRJ-009-last.md': `# PRJ-009 - Last\n\n${text}\n` }), 'PRJ-009');
}

describe('dependencies', (): void => {
  it.each([
    ['a section', '## Dependencies\n\nPRJ-001, PRJ-002.'],
    ['a section with "and"', '## Dependencies\nPRJ-001 and PRJ-002.'],
    ['a list with titles', '## Dependencies\n\n- [PRJ-001](PRJ-001-first.md): Release PRJ-003 again\n- PRJ-002 - Second\n- Gate: a go'],
    ['a line', 'Status: open\nDepends on: PRJ-001, PRJ-002\nReferences: PRJ-003'],
    ['a bold line', '**Status:** Pending\n**Blocked by:** PRJ-001 (the tables must exist), PRJ-002\n**Parent epics:** PRJ-003'],
    ['a bold label without a colon', '**Workstream** Search  \n**Dependencies** PRJ-001, PRJ-002'],
    ['one line with several fields', '**Status:** Done; **Dependencies:** PRJ-001, PRJ-002; **Assigned to:** the PRJ-003 team'],
    ['a sentence after the status', 'Status: planned, not started. Dependencies: PRJ-001, PRJ-002.'],
    [
      'a line inside another section',
      '## Problem\n\nMilestone: M0. Dependencies: [PRJ-001](PRJ-001-first.md), PRJ-002.\n\n## Work\n\nPRJ-003',
    ],
    ['small letters', '## Dependencies\n\nprj-001, prj-2.'],
    ['a label with a word before it', '**Integration dependencies:** [PRJ-001](PRJ-001-first.md), [PRJ-002](PRJ-002-second.md)'],
    [
      'a labelled line below capability names',
      '## Prerequisites\n\n- stock-runner\n\nDependency leaves: PRJ-001, PRJ-002\n\nProduces: new-runner',
    ],
    ['a second sentence of ids', '## Dependencies\n\nPRJ-001.\nPRJ-002.'],
    ['a second sentence that says it is needed', '## Dependencies\n\nPRJ-001. The pictures need PRJ-002 merged.'],
    ['a later paragraph of ids', '## Dependencies\n\nPRJ-001 fixed the login.\n\nPRJ-002 (reuse its menu).'],
    ['a line that wraps', '**Depends on:** PRJ-001,\nPRJ-002\n\nPRJ-003 is next.'],
    ['an aside before the colon', '- Dependencies (from the plan): PRJ-001, PRJ-002\n- Scope: PRJ-003'],
    ['a bold label with an aside', '**Depends on (hard):** PRJ-001, PRJ-002\n'],
    ['a line without a colon', '## Acceptance criteria\n\n- It works.\n\nDepends on PRJ-001, PRJ-002; ADR-029. Planning only.\n\nPRJ-003'],
    ['a list with empty lines between its items', 'Depends on:\n\n- PRJ-001\n\n- PRJ-002\n\nPRJ-003 is next.'],
    ['a deeper heading', '## Details\n\n### Dependencies\n\nPRJ-001, PRJ-002\n\n### Later\n\nPRJ-003'],
    ['a slash', 'Depends on: PRJ-001/PRJ-002'],
    ['a slash and a bare number', 'Depends on: PRJ-001/002 for 240 frames'],
    ['a bare number after a comma', 'Depends on: PRJ-001, 002'],
    ['code inside a line above it', '```npm test``` runs it.\n\n## Dependencies\n\nPRJ-001, PRJ-002'],
    ['a fence in a fence above it', '```md\n```js\nDepends on: PRJ-003\n```\n\n## Dependencies\n\nPRJ-001, PRJ-002'],
    ['a comment beside it', '<!--\nDepends on: PRJ-003\n-->\nDepends on: PRJ-001, PRJ-002'],
  ])('reads %s', async (_: string, text: string): Promise<void> => {
    expect((await waitsWith(text)).map((id: string): string => id.toUpperCase())).toEqual(['PRJ-001', 'PRJ-002']);
  });

  it.each([
    ['to', 'PRJ-001 to PRJ-004'],
    ['through', 'PRJ-001 through PRJ-004'],
    ['an en dash', 'PRJ-001–PRJ-004'],
    ['an en dash and a bare number', 'PRJ-001–004 as applicable'],
    ['dots', 'PRJ-001..004'],
  ])('reads every ticket of a range written with %s', async (_: string, range: string): Promise<void> => {
    expect(await waitsWith(`Depends on: ${range}`)).toEqual(['PRJ-001', 'PRJ-002', 'PRJ-003', 'PRJ-004']);
  });

  it('takes a dash with spaces for the title, not for a range', async (): Promise<void> => {
    expect(await waitsWith('## Dependencies\n\n- PRJ-001 - 3 new screens')).toEqual(['PRJ-001']);
  });

  it.each([
    'None.',
    'none (parallel with PRJ-001)',
    'None. It uses a stand-in until PRJ-001 exists.',
    'No dependencies; PRJ-001 can run beside it.',
    '',
  ])('reads "%s" as no dependency', async (text: string): Promise<void> => {
    expect(await waitsWith(`## Dependencies\n\n${text}`)).toEqual([]);
  });

  it('keeps ids that are only talked about apart from the ones it waits for', async (): Promise<void> => {
    const graph: TicketGraph = await readGraph({
      ...OTHERS,
      'tickets/PRJ-009-last.md':
        "# PRJ-009 - Last\n\n## Dependencies\n\nPRJ-001. PRJ-002 may launch later. This does not need PRJ-003.\n\nPRJ-004's page is required by the release.\n",
    });
    expect(waits(graph, 'PRJ-009')).toEqual(['PRJ-001']);
    expect(findNode(graph, 'PRJ-009').mentions).toEqual(['PRJ-002', 'PRJ-003', 'PRJ-004']);
  });

  it('ignores ids of other things and code blocks', async (): Promise<void> => {
    expect(await waitsWith('## Dependencies\n\nPRJ-001, SHA-256 and ADR-004.\n\n```\nDepends on: PRJ-002\n```')).toEqual(['PRJ-001']);
  });

  it('shows ids that are like no ticket it read, so they are not lost', async (): Promise<void> => {
    const graph: TicketGraph = await readGraph({
      ...OTHERS,
      'tickets/PRJ-009-last.md': '# PRJ-009 - Last\n\nDepends on: PRJ-001, OPS-004 and ADR-030\n\n## Notes\n\nOPS-005\n',
    });
    expect(waits(graph, 'PRJ-009')).toEqual(['PRJ-001']);
    expect(findNode(graph, 'PRJ-009').foreign).toEqual(['OPS-004', 'ADR-030']);
  });

  it('waits for a ticket that says it blocks this one', async (): Promise<void> => {
    const graph: TicketGraph = await readGraph({
      'tickets/PRJ-001-release.md': '# PRJ-001 - Release\n\n## Dependencies\n\nPRJ-002.\n',
      'tickets/PRJ-002-a.md': '# PRJ-002 - A\n\n## Blocks\n\nPRJ-001\n\nIssue: issue #242.\n',
      'tickets/PRJ-003-b.md': '# PRJ-003 - B\n\n**Depends on:** none. **Blocks:** PRJ-001. **Owner:** nobody\n',
    });
    expect(waits(graph, 'PRJ-001')).toEqual(['PRJ-002', 'PRJ-003']);
    expect(waits(graph, 'PRJ-003')).toEqual([]);
  });

  it('reads front matter lists, short and long', async (): Promise<void> => {
    const graph: TicketGraph = await readGraph({
      'tickets/LAB-001-A.md': '---\nid: "LAB-001-A"\ntitle: "Build it"\nstatus: "done"\ndepends_on: []\n---\n# LAB-001-A — Build it\n',
      'tickets/LAB-001-B.md': '---\nid: LAB-001-B # the proof\nstatus: planned\ndepends_on: ["LAB-001-A", LAB-002]\n---\n',
      'tickets/LAB-002.md':
        '---\nid: LAB-002\ntitle: Third\nassignment:\n  role: tester\ndependencies:\n  - LAB-001-A\n  - "LAB-001-B"\n---\n\nText\n',
    });
    expect(waits(graph, 'LAB-001-B')).toEqual(['LAB-001-A', 'LAB-002']);
    expect(waits(graph, 'LAB-002')).toEqual(['LAB-001-A', 'LAB-001-B']);
    expect(findNode(graph, 'LAB-001-A')).toMatchObject({ title: 'Build it', state: 'done' });
    expect(findNode(graph, 'LAB-002').title).toBe('Third');
  });

  it('reads a front matter list over several lines, and a fence with a space after it', async (): Promise<void> => {
    const graph: TicketGraph = await readGraph({
      ...OTHERS,
      'tickets/PRJ-009-last.md': '--- \nid: PRJ-009\nstatus: open\ndepends_on: [\n  PRJ-001,\n  "PRJ-002"\n]\n---  \n# PRJ-009 - Last\n',
    });
    expect(waits(graph, 'PRJ-009')).toEqual(['PRJ-001', 'PRJ-002']);
    expect(findNode(graph, 'PRJ-009').state).toBe('todo');
  });

  it('waits for both when two files have one id, and only once for a file with several', async (): Promise<void> => {
    const graph: TicketGraph = await readGraph({
      'tickets/PRJ-001-a.md': '# PRJ-001 - A\n\nStatus: done\n',
      'tickets/more/PRJ-001-b.md': '# PRJ-001 - B\n\nStatus: open\n',
      'tickets/PRJ-002-004-c.md': '# PRJ-002–004 - C\n\nStatus: done\n',
      'tickets/PRJ-009-last.md': '# PRJ-009 - Last\n\nStatus: open\nDepends on: PRJ-001 to PRJ-004\n',
    });
    expect(dependenciesOf(graph, findNode(graph, 'PRJ-009')).map((one: Dependency): string => one.id)).toEqual([
      'PRJ-001',
      'PRJ-001',
      'PRJ-002',
    ]);
    expect(readyTickets(graph).map((node: TicketNode): string => node.id)).toEqual(['PRJ-001']);
  });

  it('lets an id without a file stand for the parts it was split into', async (): Promise<void> => {
    const graph: TicketGraph = await readGraph({
      'tickets/LAB-001-A.md': '# LAB-001-A\n',
      'tickets/LAB-001-B.md': '# LAB-001-B\n',
      'tickets/LAB-002.md': '# LAB-002\n\nDepends on: LAB-001\n',
    });
    expect(waits(graph, 'LAB-002')).toEqual(['LAB-001-A', 'LAB-001-B']);
  });

  it('finds a ticket of another folder in the same repository', async (): Promise<void> => {
    const graph: TicketGraph = await readGraph({
      'packs/web/tickets/WEB-001-core.md': '# WEB-001 - Core\n',
      'packs/desktop/tickets/DSK-001-shell.md': '# DSK-001 - Shell\n\nDepends on: WEB-001 verified core; WEB-007\n',
    });
    expect(waits(graph, 'DSK-001')).toEqual(['WEB-001', 'WEB-007?']);
  });
});

describe('ids', (): void => {
  it('reads folders whose tickets are plain numbers', async (): Promise<void> => {
    const graph: TicketGraph = await readGraph({
      'tickets/01-scaffold.md': '# T-01 Scaffold\n',
      'tickets/02.md': '# 02: Rules\n\nDepends on: 1\n',
      'tickets/03-live.md': '# T-03 — Live\n\n**Blocked by:** 01-scaffold; 02 — Rules for 200 players\n',
      'tickets/04-end.md': '# T-04 End\n\nDepends on: T-01, T-03\n',
    });
    expect(waits(graph, '02')).toEqual(['01']);
    expect(waits(graph, '03')).toEqual(['01', '02']);
    expect(waits(graph, '04')).toEqual(['01', '03']);
  });

  it.each([
    ['SHOP-API-004-cli.md', '# SHOP-API-004 - Thin CLI', 'SHOP-API-004'],
    ['SHOP-034B-cpu.md', '# SHOP-034B — Paid plan', 'SHOP-034B'],
    ['MAIL-004-06-files.md', '# MAIL-004-06 - Files', 'MAIL-004-06'],
    ['V2X-019-codec.md', '# 05 - Codec (V2X-019)', 'V2X-019'],
    ['e12.md', '# E12 · Blind review', 'E12'],
    ['T001_pin.md', '# T001 - Pin', 'T001'],
    ['PRJ-012-64-bit.md', '# PRJ-012 - 64-bit build', 'PRJ-012'],
    ['ART-1.md', 'No heading', 'ART-1'],
  ])('reads %s', async (name: string, heading: string, id: string): Promise<void> => {
    const graph: TicketGraph = await readGraph({ [`tickets/${name}`]: `${heading}\n` });
    expect(findNode(graph, id).file).toBe(name);
  });

  it('reads one file that covers a range of tickets', async (): Promise<void> => {
    const graph: TicketGraph = await readGraph({
      'tickets/APP-019-021-profiles.md': '# APP-019–021 — Profiles\n\n**Closed 2026-09-20.**\n',
      'tickets/APP-022-end.md': '# APP-022 — End\n\n**Depends on:** APP-020\n',
    });
    expect(findNode(graph, 'APP-019')).toMatchObject({ ids: ['APP-019', 'APP-020', 'APP-021'], title: 'Profiles' });
    expect(waits(graph, 'APP-022')).toEqual(['APP-019']);
  });

  it('leaves out files that are no ticket, templates and hidden folders', async (): Promise<void> => {
    const graph: TicketGraph = await readGraph({
      'tickets/PRJ-001-a.md': '# PRJ-001 - A\n',
      'tickets/PRJ-001.report.md': '# PRJ-001 report\n',
      'tickets/README.md': '# Index\n',
      'tickets/2026-10-01-log.md': '# Log\n',
      'tickets/proposals/PRJ-001-proposal.md': '---\nticket: PRJ-001\nstatus: approved\n---\n# PRJ-001 proposal\n',
      'tickets/._PRJ-002-b.md': 'x',
      'templates/tickets/PRJ-003-c.md': '# PRJ-003 - C\n',
      'node_modules/x/tickets/PRJ-004-d.md': '# PRJ-004 - D\n',
      '.git/tickets/PRJ-005-e.md': '# PRJ-005 - E\n',
    });
    expect(graph.nodes.map(({ file }: { readonly file: string }): string => file)).toEqual(['PRJ-001-a.md']);
  });

  it('reads Windows line ends and a byte order mark', async (): Promise<void> => {
    const graph: TicketGraph = await readGraph({
      'tickets/PRJ-001-a.md': '\uFEFF# PRJ-001 - A\r\n\r\nStatus: done\r\n',
      'tickets/PRJ-002-b.md': '# PRJ-002 - B\r\n\r\n## Dependencies\r\n\r\nPRJ-001.\r\n',
    });
    expect(findNode(graph, 'PRJ-001')).toMatchObject({ title: 'A', state: 'done' });
    expect(waits(graph, 'PRJ-002')).toEqual(['PRJ-001']);
  });
});

describe('statuses', (): void => {
  it.each([
    ['done 2026-11-08 (branch release), except the deploy', 'done'],
    ['**Complete**; source-only preparation.', 'done'],
    ['resolved', 'done'],
    ['implementation complete; delivery blocked', 'review'],
    ['implemented locally', 'review'],
    ['Production: produced_pending_creator_review.', 'review'],
    ['partial: adapter implemented', 'active'],
    ['IN PROGRESS · **Phase:** 1', 'active'],
    ['WAITING', 'blocked'],
    ['ready-for-agent', 'todo'],
    ['Not started (planning)', 'todo'],
    ['`not-run`.', 'todo'],
    ['Open: the first half is done', 'todo'],
    ['Superseded by PRJ-004', 'dropped'],
    ['EPIC OPEN - 0/11 accepted', 'group'],
    ['The first proof passes.', 'unknown'],
    ['donee', 'unknown'],
  ])('reads "%s" as %s', (status: string, state: string): void => {
    expect(readState(status)).toBe(state);
  });

  it('takes the caller’s own wording first', (): void => {
    expect(readState('expanded-qualification-pending', new Map([['expanded qualification', 'todo']]))).toBe('todo');
    expect(readState('Approved by the owner', new Map([['approved by', 'done']]))).toBe('done');
  });

  it.each([
    ['Status: done\n', 'done', 'done'],
    ['Generated from a file. State: `specified`.\n', 'todo', '`specified`.'],
    ['## Status\n\n**Closed 2026-09-20.** Evidence below.\n', 'done', 'Closed 2026-09-20. Evidence below.'],
    ['## Status (2026-12-22)\n\nBlocked on a key.\n', 'blocked', 'Blocked on a key.'],
    ['<!--\nStatus: done, open or blocked\n-->\nStatus: open\n', 'todo', 'open'],
    ['## Log\n\n### Status\n\nBlocked on a key.\n', 'blocked', 'Blocked on a key.'],
    ['## Scope\n\nShow a status: done or open.\n', 'unstated', ''],
  ])('finds the status in %j', async (text: string, state: string, status: string): Promise<void> => {
    expect(findNode(await readGraph({ 'tickets/PRJ-001-a.md': `# PRJ-001 - A\n\n${text}` }), 'PRJ-001')).toMatchObject({ state, status });
  });

  it('counts a ticket in a done folder as done when it says nothing itself', async (): Promise<void> => {
    const graph: TicketGraph = await readGraph({
      'tickets/done/PRJ-001-a.md': '# PRJ-001 - A\n',
      'tickets/done/PRJ-002-b.md': '# PRJ-002 - B\n\nStatus: open\n',
    });
    expect(findNode(graph, 'PRJ-001').state).toBe('done');
    expect(findNode(graph, 'PRJ-002').state).toBe('todo');
  });
});
