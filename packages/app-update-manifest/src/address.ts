// Where a file may be downloaded from. Plain text rules, so that every language comes to the same address: no
// escapes, no `..`, no user name, no query.

const SEGMENTS: string = "[A-Za-z0-9._~+@=-]+(?:/[A-Za-z0-9._~+@=-]+)*";
const HOST: string = "[a-z0-9]+(?:[.-]+[a-z0-9]+)*(?::[0-9]{1,5})?";
const PLACE: RegExp = new RegExp(`^/?${SEGMENTS}$`);
const FILE_ADDRESS: RegExp = new RegExp(`^(https?://${HOST})/${SEGMENTS}$`);
const PAGE: RegExp = new RegExp(`^https://${HOST}(?:[/?#][!#-;=?-[\\]-~]*)?$`);
const MANIFEST: RegExp = new RegExp(`^(https?://${HOST})(/[^?#]*)?(?:[?#].*)?$`);
// This computer, and the name an Android emulator has for the computer it runs on.
const LOOPBACK: RegExp = /^http:\/\/(?:localhost|127\.0\.0\.1|10\.0\.2\.2)(?::[0-9]{1,5})?$/;

/** Text that may be shown as a link: https only. */
export function isPage(value: string): boolean {
  return PAGE.test(value);
}

/** `https://host/`, or plain http on this computer. Throws for anything else, because the app supplies it. */
export function originOf(manifestUrl: string): string {
  const origin: string | undefined = MANIFEST.exec(manifestUrl)?.[1];
  if (origin === undefined || !isSafeOrigin(origin)) throw new Error(`not an https address: ${manifestUrl}`);
  return `${origin}/`;
}

/**
 * The full address of a file. `place` is a full address, a path from the root of the manifest's own host, or a name
 * beside the manifest. `undefined` when it is none of these or begins with none of `allowed`.
 */
export function fileAddress(place: string, manifestUrl: string, allowed: readonly string[]): string | undefined {
  const isWhole: boolean = /^https?:/.test(place);
  if (!isWhole && !PLACE.test(place)) return undefined;
  const beside: string = MANIFEST.exec(manifestUrl)?.[2]?.replace(/^\/|[^/]*$/g, "") ?? "";
  const origin: string = originOf(manifestUrl);
  const address: string = isWhole ? place : `${origin}${place.startsWith("/") ? place.slice(1) : beside + place}`;
  const match: RegExpExecArray | null = FILE_ADDRESS.exec(address);
  if (match === null || !isSafeOrigin(match[1] ?? "") || /\/\.{1,2}(?:\/|$)/.test(address)) return undefined;
  return allowed.some((prefix: string): boolean => address.startsWith(prefix)) ? address : undefined;
}

function isSafeOrigin(origin: string): boolean {
  return origin.startsWith("https://") || LOOPBACK.test(origin);
}
