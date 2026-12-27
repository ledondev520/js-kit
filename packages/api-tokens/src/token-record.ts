// A stored token as the application sees it. The digest is left out on purpose: nothing that is
// listed, logged or returned from an API should carry it.

export type ApiToken = {
  readonly id: string;
  readonly ownerId: string;
  readonly name: string;
  readonly kind: string | null;
  readonly scopes: readonly string[];
  readonly hint: string;
  readonly createdAt: Date;
  /** `null` for a token that never expires. */
  readonly expiresAt: Date | null;
  readonly revokedAt: Date | null;
  readonly lastUsedAt: Date | null;
};

export type TokenState = "active" | "expired" | "revoked";

export type TokenTimes = {
  readonly expiresAt: Date | string | null;
  readonly revokedAt: Date | string | null;
};

// What SQLite's datetime('now') and a Postgres `timestamp` give: a time in UTC that does not say so.
const TIME_WITHOUT_ZONE: RegExp = /^(\d{4}-\d{2}-\d{2})[ T](\d{2}:\d{2}(?::\d{2}(?:\.\d+)?)?)$/;

/**
 * Reads a stored time. One without a zone is UTC, where `new Date` would take the machine's own zone and let a token
 * live hours longer. Throws when it is not a time, because comparing with an invalid date is always false.
 */
export function parseTime(value: Date | string, column: string): Date {
  const time: Date = new Date(typeof value === "string" ? value.replace(TIME_WITHOUT_ZONE, "$1T$2Z") : value);
  if (Number.isNaN(time.getTime())) {
    throw new Error(`${column} does not hold a time`);
  }
  return time;
}

/**
 * Whether a token may be used at `now`. A token expires at its expiry, not after it. For an
 * application with its own table; `createApiTokens` calls it for you.
 */
export function tokenState(times: TokenTimes, now: Date): TokenState {
  if (times.revokedAt !== null) {
    return "revoked";
  }
  if (times.expiresAt !== null && parseTime(times.expiresAt, "expiresAt").getTime() <= now.getTime()) {
    return "expired";
  }
  return "active";
}
