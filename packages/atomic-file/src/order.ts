// Which writes to a file began first. Two writes that overlap end in any order, and an older one that ended last
// would put old content back.

type OpenWrites = {
  count: number;
  /** The newest write that has replaced the file while others were still open. */
  landed: number;
};

let latest: number = 0;
let openWrites: Map<string, OpenWrites> = new Map();

/** Called when a write begins. Its number is higher than that of every write that began before it. */
export function beginWrite(target: string): number {
  latest += 1;
  let writes: OpenWrites = openWrites.get(target) ?? { count: 0, landed: 0 };
  writes.count += 1;
  openWrites.set(target, writes);
  return latest;
}

/** Whether a write that began after this one has already replaced the file. */
export function isOvertaken(target: string, turn: number): boolean {
  return (openWrites.get(target)?.landed ?? 0) > turn;
}

export function recordLanded(target: string, turn: number): void {
  let writes: OpenWrites | undefined = openWrites.get(target);
  if (writes !== undefined) {
    writes.landed = Math.max(writes.landed, turn);
  }
}

/** Forgets the file once no write to it is open. */
export function endWrite(target: string): void {
  let writes: OpenWrites | undefined = openWrites.get(target);
  if (writes === undefined) {
    return;
  }
  writes.count -= 1;
  if (writes.count === 0) {
    openWrites.delete(target);
  }
}
