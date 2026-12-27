import { type Cue, type Transcript, TranscriptError, type Word } from "./model.js";
import { toMs } from "./times.js";

type Fields = Readonly<Record<string, unknown>>;
type SplitPiece = { readonly head: RegExp; readonly tail: RegExp };
type Span = { readonly startMs: number; readonly endMs: number };

const PHRASE_LISTS: readonly string[] = ["segments", "beats"];
const WORD_LISTS: readonly string[] = ["words", "word_timestamps"];
const SPLIT_PIECES: readonly SplitPiece[] = [
  { head: /^[.,:]\d/u, tail: /\d$/u },
  { head: /^%/u, tail: /\d$/u },
  { head: /^[-.'’][\p{L}\p{N}_]/u, tail: /[\p{L}\p{N}_]$/u },
];
const SPLIT_GAP_MS: number = 300;

/**
 * Decoded JSON as a transcript. It accepts the same shapes as the Python reader: words as objects or lists, on their
 * own, under `words` or `word_timestamps`, or inside `segments` or `beats`.
 */
export function parseTranscript(value: unknown): Transcript {
  if (Array.isArray(value)) {
    const first: unknown = value[0];
    if (isFields(first) && "words" in first) return fromPhrases(value, "the list");
    return { words: readWords(value, "the list"), phrases: [] };
  }
  if (!isFields(value)) throw new TranscriptError("a transcript is a JSON object or list");
  const phraseKey: string | undefined = PHRASE_LISTS.find((key: string): boolean => Array.isArray(value[key]));
  const phrases: Transcript | undefined = phraseKey === undefined ? undefined : fromPhrases(value[phraseKey], phraseKey);
  if (phrases !== undefined && phrases.words.length > 0) return phrases;
  const wordKey: string | undefined = WORD_LISTS.find((key: string): boolean => Array.isArray(value[key]));
  if (wordKey !== undefined) return { words: readWords(value[wordKey], wordKey), phrases: phrases?.phrases ?? [] };
  if (phrases === undefined) {
    throw new TranscriptError(`no words found: expected one of ${[...PHRASE_LISTS, ...WORD_LISTS].join(", ")}`);
  }
  return phrases;
}

function fromPhrases(value: unknown, where: string): Transcript {
  if (!Array.isArray(value)) throw new TranscriptError(`${where} must be a list`);
  let words: Word[] = [];
  let phrases: Cue[] = [];
  let wordless: string | undefined;
  for (const [index, entry] of value.entries()) {
    const place: string = `${where}[${index}]`;
    if (!isFields(entry)) throw new TranscriptError(`${place} must be an object`);
    const written: unknown = entry["text"];
    if (!("text" in entry) && !("words" in entry)) throw new TranscriptError(`${place} has neither text nor words`);
    const own: readonly Word[] = readWords(entry["words"] ?? [], `${place}.words`);
    const text: string = oneSpace(
      typeof written === "string" ? written : own.map((word: Word): string => word.text).join(" "),
    );
    if (text === "") continue;
    if (own.length === 0) wordless ??= place;
    words.push(...own);
    phrases.push({ ...readTimes(entry, place), lines: [text] });
  }
  if (words.length > 0 && wordless !== undefined) {
    throw new TranscriptError(`${wordless} has text but no word times, although other parts have them`);
  }
  refuseBackwards(words, where);
  return { words, phrases };
}

function readWords(value: unknown, where: string): readonly Word[] {
  if (!Array.isArray(value)) throw new TranscriptError(`${where} must be a list`);
  const raw: readonly Word[] = value
    .map((entry: unknown, index: number): Word => readWord(entry, `${where}[${index}]`))
    .filter((word: Word): boolean => word.text.trim() !== "");
  const words: readonly Word[] = joinSplit(raw);
  refuseBackwards(words, where);
  return words;
}

function readWord(entry: unknown, place: string): Word {
  const fields: Fields = wordFields(entry, place);
  const text: unknown = fields["text"] ?? fields["word"] ?? fields["w"];
  if (typeof text !== "string") throw new TranscriptError(`${place} has no text`);
  const probability: unknown = fields["probability"] ?? fields["p"];
  return {
    text,
    ...readTimes(fields, place),
    ...(probability === undefined || probability === null
      ? {}
      : { probability: requireNumber(probability, `${place} probability`) }),
  };
}

function wordFields(entry: unknown, place: string): Fields {
  if (isFields(entry)) return entry;
  if (!Array.isArray(entry) || entry.length < 3) throw new TranscriptError(`${place} is not a word with a start and an end`);
  if (typeof entry[0] === "string") return { text: entry[0], start: entry[1], end: entry[2] };
  return { start: entry[0], end: entry[1], text: entry[2], p: entry[3] };
}

function readTimes(fields: Fields, place: string): Span {
  const isInMs: boolean = "start_ms" in fields;
  const scale: number = isInMs ? 1000 : 1;
  const start: number = requireNumber(isInMs ? fields["start_ms"] : (fields["start"] ?? fields["s"]), `${place} start`);
  const end: number = requireNumber(isInMs ? fields["end_ms"] : (fields["end"] ?? fields["e"]), `${place} end`);
  if (start < 0 || end < 0) throw new TranscriptError(`${place}: a time must be 0 seconds or more`);
  const span: Span = { startMs: toMs(start / scale), endMs: toMs(end / scale) };
  if (span.endMs < span.startMs) throw new TranscriptError(`${place} ends before it starts`);
  return span;
}

/** Joins the pieces of a split word. Recognisers that write " word" mark a piece by leaving the space out. */
function joinSplit(raw: readonly Word[]): readonly Word[] {
  const isSpaceMarked: boolean = raw.some((word: Word): boolean => /^\s/u.test(word.text));
  let words: Word[] = [];
  for (const piece of raw) {
    const text: string = oneSpace(piece.text);
    const before: Word | undefined = words.at(-1);
    if (before === undefined || !(isSpaceMarked ? /^\S/u.test(piece.text) : isSplitPiece(before, piece, text))) {
      words.push({ ...piece, text });
      continue;
    }
    const known: readonly number[] = [before.probability, piece.probability].filter(
      (value: number | undefined): value is number => value !== undefined,
    );
    words[words.length - 1] = {
      text: before.text + text,
      startMs: before.startMs,
      endMs: Math.max(before.endMs, piece.endMs),
      ...(known.length > 0 ? { probability: Math.min(...known) } : {}),
    };
  }
  return words;
}

function isSplitPiece(before: Word, piece: Word, text: string): boolean {
  if (piece.startMs - before.endMs >= SPLIT_GAP_MS) return false;
  return SPLIT_PIECES.some((split: SplitPiece): boolean => split.head.test(text) && split.tail.test(before.text));
}

function refuseBackwards(words: readonly Word[], where: string): void {
  for (const [index, word] of words.entries()) {
    const before: Word | undefined = words[index - 1];
    if (before !== undefined && word.startMs < before.startMs) {
      throw new TranscriptError(`${where}: "${word.text}" starts before the word in front of it, "${before.text}"`);
    }
  }
}

function isFields(value: unknown): value is Fields {
  return typeof value === "object" && value !== null && !Array.isArray(value);
}

function requireNumber(value: unknown, what: string): number {
  if (typeof value !== "number") throw new TranscriptError(`${what} must be a number`);
  return value;
}

function oneSpace(text: string): string {
  return text.trim().replace(/\s+/gu, " ");
}
