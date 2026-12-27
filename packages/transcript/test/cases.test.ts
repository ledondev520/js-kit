import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import * as transcript from "../src/index.js";

type WordRow = readonly [string, number, number, number | null];
type PhraseRow = readonly [string, number, number];
type CueRow = { readonly start: number; readonly end: number; readonly lines: readonly string[]; readonly identifier?: string };
type Accepted = {
  readonly name: string;
  readonly input: unknown;
  readonly words: readonly WordRow[];
  readonly phrases: readonly PhraseRow[];
};
type RefusedInput = { readonly name: string; readonly input: unknown; readonly says: string };
type ReadCase = { readonly name: string; readonly text: string; readonly cues: readonly CueRow[] };
type RefusedText = { readonly name: string; readonly text: string; readonly says: string };
type RefusedCues = { readonly name: string; readonly cues: readonly CueRow[]; readonly says: string };
type Written = { readonly cues: readonly CueRow[]; readonly srt: string; readonly vtt: string };
type SecondsCase = { readonly seconds: number; readonly ms: number };
type PrintedCase = { readonly ms: number; readonly srt: string; readonly vtt: string };
type ParsedCase = { readonly text: string; readonly ms: number };
type TimesFile = {
  readonly seconds: readonly SecondsCase[];
  readonly refusedSeconds: readonly number[];
  readonly printed: readonly PrintedCase[];
  readonly parsed: readonly ParsedCase[];
  readonly refusedTexts: readonly string[];
};
type TranscriptsFile = { readonly accepted: readonly Accepted[]; readonly refused: readonly RefusedInput[] };
type CaptionsFile = {
  readonly srt: readonly ReadCase[];
  readonly vtt: readonly ReadCase[];
  readonly refusedSrt: readonly RefusedText[];
  readonly refusedVtt: readonly RefusedText[];
  readonly written: Written;
  readonly refusedCues: readonly RefusedCues[];
};

// The files are this package's own fixtures, so their shape is taken as written.
function readCases(name: string): unknown {
  return JSON.parse(readFileSync(new URL(`../cases/${name}.json`, import.meta.url), "utf8"));
}
const times: TimesFile = readCases("times") as TimesFile;
const transcripts: TranscriptsFile = readCases("transcripts") as TranscriptsFile;
const captions: CaptionsFile = readCases("captions") as CaptionsFile;

function toCue(row: CueRow): transcript.Cue {
  const name: { readonly identifier?: string } = row.identifier === undefined ? {} : { identifier: row.identifier };
  return { startMs: row.start, endMs: row.end, lines: row.lines, ...name };
}

describe("times", (): void => {
  it.each(times.seconds)("$seconds seconds is $ms ms", ({ seconds, ms }: SecondsCase): void => {
    expect(transcript.toMs(seconds)).toBe(ms);
  });
  it.each(times.refusedSeconds)("refuses %s seconds", (seconds: number): void => {
    expect((): number => transcript.toMs(seconds)).toThrow(transcript.TranscriptError);
  });
  it("refuses a number that is not a time", (): void => {
    expect((): number => transcript.toMs(Number.NaN)).toThrow(transcript.TranscriptError);
    expect((): string => transcript.srtTime(1.5)).toThrow(transcript.TranscriptError);
    expect((): string => transcript.vttTime(-1)).toThrow(transcript.TranscriptError);
  });
  it.each(times.printed)("prints $srt", ({ ms, srt, vtt }: PrintedCase): void => {
    expect([transcript.srtTime(ms), transcript.vttTime(ms)]).toEqual([srt, vtt]);
    expect([transcript.parseTime(srt), transcript.parseTime(vtt)]).toEqual([ms, ms]);
  });
  it.each(times.parsed)("reads $text", ({ text, ms }: ParsedCase): void => {
    expect(transcript.parseTime(text)).toBe(ms);
  });
  it.each(times.refusedTexts)("refuses %j", (text: string): void => {
    expect((): number => transcript.parseTime(text)).toThrow(transcript.TranscriptError);
  });
});

describe("word JSON", (): void => {
  it.each(transcripts.accepted)("reads $name", ({ input, words, phrases }: Accepted): void => {
    const found: transcript.Transcript = transcript.parseTranscript(input);
    expect(
      found.words.map((word: transcript.Word): WordRow => [word.text, word.startMs, word.endMs, word.probability ?? null]),
    ).toEqual(words);
    expect(found.phrases.map((cue: transcript.Cue): PhraseRow => [cue.lines.join(" "), cue.startMs, cue.endMs])).toEqual(
      phrases,
    );
  });
  it.each(transcripts.refused)("refuses $name", ({ input, says }: RefusedInput): void => {
    expect((): transcript.Transcript => transcript.parseTranscript(input)).toThrow(says);
  });
});

describe("caption files", (): void => {
  it.each(captions.srt)("reads SRT with $name", ({ text, cues }: ReadCase): void => {
    expect(transcript.parseSrt(text)).toEqual(cues.map(toCue));
  });
  it.each(captions.vtt)("reads WebVTT with $name", ({ text, cues }: ReadCase): void => {
    expect(transcript.parseVtt(text)).toEqual(cues.map(toCue));
  });
  it.each(captions.refusedSrt)("refuses SRT with $name", ({ text, says }: RefusedText): void => {
    expect((): readonly transcript.Cue[] => transcript.parseSrt(text)).toThrow(says);
  });
  it.each(captions.refusedVtt)("refuses WebVTT with $name", ({ text, says }: RefusedText): void => {
    expect((): readonly transcript.Cue[] => transcript.parseVtt(text)).toThrow(says);
  });
  it("writes the agreed text", (): void => {
    const cues: readonly transcript.Cue[] = captions.written.cues.map(toCue);
    expect(transcript.srtText(cues)).toBe(captions.written.srt);
    expect(transcript.vttText(cues)).toBe(captions.written.vtt);
  });
  it.each(captions.refusedCues)("refuses to write $name", ({ cues, says }: RefusedCues): void => {
    expect((): string => transcript.srtText(cues.map(toCue))).toThrow(says);
    expect((): string => transcript.vttText(cues.map(toCue))).toThrow(says);
  });
});
