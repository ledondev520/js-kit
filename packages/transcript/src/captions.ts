import { type Cue, TranscriptError } from "./model.js";
import { parseTime, srtTime, vttTime } from "./times.js";

type Block = { readonly firstLine: number; readonly lines: readonly string[] };
type RawCue = {
  readonly startMs: number;
  readonly endMs: number;
  readonly identifier: string | undefined;
  readonly payload: readonly string[];
};

const TIMING: RegExp = /^\s*([\d:.,]*:[\d.,]+)\s*-->\s*([\d:.,]*:[\d.,]+)(?:\s.*)?$/u;
const SRT_TAG: RegExp = /<\/?(?:[biu]|font)(?:\s[^>]*)?>|\{\\[^}]*\}/giu;
const VTT_TAG: RegExp = /<[^>]*>/gu;
const VTT_WORD_TIME: RegExp = /<(?:\d+:)?\d\d:\d\d\.\d{3}>/u;
const VTT_NOT_CAPTIONS: RegExp = /^(?:NOTE|STYLE|REGION)(?:\s|$)/u;
const IDENTIFIER: RegExp = /^(?!.*-->)[^\r\n]*\S[^\r\n]*$/u;
const LAST_CHARACTER: number = 0x10ffff;
const ENTITIES: Readonly<Record<string, string>> = {
  "&amp;": "&",
  "&lt;": "<",
  "&gt;": ">",
  "&nbsp;": " ",
  "&quot;": '"',
  "&apos;": "'",
  "&lrm;": "",
  "&rlm;": "",
};

/** The captions of an SRT file. Styling tags are left out. */
export function parseSrt(text: string): readonly Cue[] {
  return blocks(text, true).flatMap((block: Block): readonly Cue[] => {
    const raw: RawCue = readBlock(block);
    const lines: readonly string[] = clean(raw.payload.map((line: string): string => line.replace(SRT_TAG, "")));
    return lines.length === 0 ? [] : [{ startMs: raw.startMs, endMs: raw.endMs, lines }];
  });
}

/**
 * The captions of a WebVTT file. Tags are left out and `&amp;` reads as `&`. Automatic captions that roll (each one
 * repeats the line above it) come back with each line once.
 */
export function parseVtt(text: string): readonly Cue[] {
  const [header, ...rest]: readonly Block[] = blocks(text, false);
  if (header?.firstLine !== 1 || !/^WEBVTT(?:\s|$)/u.test(header.lines[0] ?? "")) {
    throw new TranscriptError("a WebVTT file starts with the line WEBVTT");
  }
  const isRolling: boolean = VTT_WORD_TIME.test(text);
  let cues: Cue[] = [];
  let above: readonly string[] = [];
  for (const block of rest) {
    if (VTT_NOT_CAPTIONS.test(block.lines[0] ?? "")) continue;
    const raw: RawCue = readBlock(block);
    const seen: readonly string[] = above;
    const lines: readonly string[] = clean(
      raw.payload
        .filter((line: string): boolean => !isRolling || VTT_WORD_TIME.test(line) || !seen.includes(plain(line)))
        .map(plain),
    );
    above = raw.payload.map(plain);
    if (lines.length === 0) continue;
    cues.push({
      startMs: raw.startMs,
      endMs: raw.endMs,
      lines,
      ...(raw.identifier === undefined ? {} : { identifier: raw.identifier }),
    });
  }
  return cues;
}

/** Captions as an SRT file. */
export function srtText(cues: readonly Cue[]): string {
  checkCues(cues);
  return cues
    .map((cue: Cue, index: number): string => {
      const times: string = `${srtTime(cue.startMs)} --> ${srtTime(cue.endMs)}`;
      return `${index + 1}\n${times}\n${clean(cue.lines).join("\n")}\n`;
    })
    .join("\n");
}

/** Captions as a WebVTT file, with `&`, `<` and `>` escaped. */
export function vttText(cues: readonly Cue[]): string {
  checkCues(cues);
  const texts: readonly string[] = cues.map((cue: Cue): string => {
    const name: string = cue.identifier === undefined ? "" : `${cue.identifier}\n`;
    const spoken: string = clean(cue.lines).join("\n").replaceAll("&", "&amp;").replaceAll("<", "&lt;").replaceAll(">", "&gt;");
    return `${name}${vttTime(cue.startMs)} --> ${vttTime(cue.endMs)}\n${spoken}\n`;
  });
  return ["WEBVTT\n", ...texts].join("\n");
}

/** Throws when captions would not play: none at all, an empty one, one with no length, or two at once. */
export function checkCues(cues: readonly Cue[]): void {
  if (cues.length === 0) throw new TranscriptError("there are no captions");
  let shownUntil: number = 0;
  for (const [index, cue] of cues.entries()) {
    const name: string = `caption ${index + 1}`;
    if (clean(cue.lines).length === 0) throw new TranscriptError(`${name} is empty`);
    if (cue.endMs <= cue.startMs) throw new TranscriptError(`${name} ends at or before its start`);
    if (cue.startMs < shownUntil) throw new TranscriptError(`${name} starts before the one in front of it ends`);
    if (cue.identifier !== undefined && !IDENTIFIER.test(cue.identifier)) {
      throw new TranscriptError(`${name} has an identifier that would break the file`);
    }
    shownUntil = cue.endMs;
  }
}

/** Runs of lines between blank lines. In WebVTT only an empty line ends a caption, not one that holds a space. */
function blocks(text: string, isSpacedLineBlank: boolean): readonly Block[] {
  let found: Block[] = [];
  let lines: string[] = [];
  for (const [index, line] of `${text.replace(/^\uFEFF/u, "").replace(/\r\n?/gu, "\n")}\n`.split("\n").entries()) {
    if ((isSpacedLineBlank ? line.trim() : line) !== "") {
      lines.push(line);
    } else if (lines.length > 0) {
      found.push({ firstLine: index + 1 - lines.length, lines });
      lines = [];
    }
  }
  return found;
}

function readBlock(block: Block): RawCue {
  const first: string = block.lines[0] ?? "";
  const at: number = TIMING.test(first) ? 0 : 1;
  const times: RegExpExecArray | null = TIMING.exec(block.lines[at] ?? "");
  if (times === null) throw new TranscriptError(`line ${block.firstLine}: "${first}" does not belong to a caption`);
  const payload: readonly string[] = block.lines.slice(at + 1);
  const next: number = payload.findIndex((line: string): boolean => TIMING.test(line));
  if (next >= 0) {
    const line: number = block.firstLine + at + 1 + next;
    throw new TranscriptError(`line ${line}: a caption starts here without an empty line before it`);
  }
  const place: string = `line ${block.firstLine + at}`;
  const startMs: number = timeAt(place, times[1] ?? "");
  const endMs: number = timeAt(place, times[2] ?? "");
  if (endMs < startMs) throw new TranscriptError(`${place}: the caption ends before it starts`);
  return { startMs, endMs, identifier: at === 1 ? first.trim() : undefined, payload };
}

function timeAt(place: string, text: string): number {
  try {
    return parseTime(text);
  } catch (error: unknown) {
    throw error instanceof TranscriptError ? new TranscriptError(`${place}: ${error.message}`, { cause: error }) : error;
  }
}

function plain(line: string): string {
  return line
    .replace(VTT_TAG, "")
    .replace(/&(?:[a-z]+|#\d+|#x[\da-f]+);/giu, unescape)
    .replace(/[\u200E\u200F]/gu, "")
    .trim();
}

function unescape(entity: string): string {
  if (!entity.startsWith("&#")) return ENTITIES[entity] ?? entity;
  const code: number = /^&#x/iu.test(entity) ? parseInt(entity.slice(3), 16) : parseInt(entity.slice(2), 10);
  return code > 0 && code <= LAST_CHARACTER ? String.fromCodePoint(code) : entity;
}

function clean(lines: readonly string[]): readonly string[] {
  return lines.map((line: string): string => line.trim().replace(/\s+/gu, " ")).filter((line: string): boolean => line !== "");
}
