// What an app does with a manifest it has read.
import type { Update, UpdateFile } from "./read.js";
import { compareSystems, compareVersions, isVersion } from "./versions.js";

export type Installed = {
  readonly version: string;
  /** Android's number for this build. When both sides have one, it decides. */
  readonly versionCode?: number;
  /** What this computer can install, best first, such as `["linux-x64-deb", "linux-x64-tar"]`. Empty: only the page. */
  readonly targets: readonly string[];
  /** This system's own version, when the app knows it: an Android API level, `14.2`, `10.0.26100`. */
  readonly system?: string;
};

export type OfferUpdate = {
  readonly kind: "offer";
  readonly version: string;
  /** The file to install. Left out when there is only a page to open. */
  readonly file?: UpdateFile;
};

/** This version is the newest, or newer than the manifest says. Never offer an older one. */
export type AlreadyCurrent = {
  readonly kind: "current";
};

export type SystemTooOld = {
  readonly kind: "system-too-old";
  readonly minSystem: string;
};

/** There is a newer version, but nothing for this computer, and no page. */
export type NothingForThisTarget = {
  readonly kind: "no-file";
};

/** Neither side can be told to be newer, such as `Winter release` without a version code. */
export type CannotCompare = {
  readonly kind: "cannot-compare";
};

export type Decision = OfferUpdate | AlreadyCurrent | SystemTooOld | NothingForThisTarget | CannotCompare;

export function decideUpdate(update: Update, installed: Installed): Decision {
  const order: number | undefined = compareWithInstalled(update, installed);
  if (order === undefined) return { kind: "cannot-compare" };
  if (order <= 0) return { kind: "current" };
  const fitting: readonly UpdateFile[] = installed.targets.flatMap((target: string): readonly UpdateFile[] =>
    update.files.filter((file: UpdateFile): boolean => file.target === target),
  );
  const [first]: readonly UpdateFile[] = fitting;
  if (first === undefined) {
    return update.page === undefined ? { kind: "no-file" } : { kind: "offer", version: update.version };
  }
  const file: UpdateFile | undefined = fitting.find(
    ({ minSystem }: UpdateFile): boolean =>
      minSystem === undefined || installed.system === undefined || compareSystems(installed.system, minSystem) >= 0,
  );
  if (file === undefined) return { kind: "system-too-old", minSystem: first.minSystem ?? "" };
  return { kind: "offer", version: update.version, file };
}

/**
 * Whether it is time to ask again. Keep the time of each attempt, not only of the ones that worked, so that a site
 * that is down is not asked at every start. A clock that was set back counts as due.
 */
export function isCheckDue(lastAttemptMs: number | undefined, nowMs: number, intervalMs: number): boolean {
  return lastAttemptMs === undefined || nowMs < lastAttemptMs || nowMs - lastAttemptMs >= intervalMs;
}

function compareWithInstalled(update: Update, installed: Installed): number | undefined {
  if (update.versionCode !== undefined && installed.versionCode !== undefined) {
    return update.versionCode - installed.versionCode;
  }
  if (!isVersion(update.version) || !isVersion(installed.version)) return undefined;
  return compareVersions(update.version, installed.version);
}
