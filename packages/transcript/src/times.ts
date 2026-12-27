import { TranscriptError } from "./model.js";

const TIME: RegExp = /^(?:(\d+):)?([0-5]\d):([0-5]\d)[.,](\d{3})$/;

/** Seconds as whole milliseconds, halves rounded up. */
export function toMs(seconds: number): number {
  if (!Number.isFinite(seconds) || seconds < 0) {
    throw new TranscriptError(`a time must be 0 seconds or more, not ${seconds}`);
  }
  return Math.floor(seconds * 1000 + 0.5);
}

/** `01:02:03,456`, `01:02:03.456` or `02:03.456` as milliseconds. */
export function parseTime(text: string): number {
  const found: RegExpExecArray | null = TIME.exec(text);
  if (found === null) {
    throw new TranscriptError(`"${text}" is not a caption time (minutes and seconds go up to 59, with three decimals)`);
  }
  const [hours, minutes, seconds, ms]: number[] = found.slice(1).map((part: string | undefined): number => Number(part ?? 0));
  return (((hours ?? 0) * 60 + (minutes ?? 0)) * 60 + (seconds ?? 0)) * 1000 + (ms ?? 0);
}

/** Milliseconds as SRT writes them: `01:02:03,456`. */
export function srtTime(ms: number): string {
  return clock(ms, ",");
}

/** Milliseconds as WebVTT writes them: `01:02:03.456`. */
export function vttTime(ms: number): string {
  return clock(ms, ".");
}

function clock(ms: number, separator: "," | "."): string {
  if (!Number.isInteger(ms) || ms < 0) throw new TranscriptError(`a caption time is a whole number of milliseconds, not ${ms}`);
  const seconds: number = Math.floor(ms / 1000);
  const parts: readonly number[] = [Math.floor(seconds / 3600), Math.floor(seconds / 60) % 60, seconds % 60];
  const clockText: string = parts.map((part: number): string => String(part).padStart(2, "0")).join(":");
  return `${clockText}${separator}${String(ms % 1000).padStart(3, "0")}`;
}
