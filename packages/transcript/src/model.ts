/** A transcript or caption file that cannot be read, or captions that would not play. */
export class TranscriptError extends Error {
  override readonly name: string = "TranscriptError";
}

/** One spoken word. Times are milliseconds from the start of the recording. */
export type Word = {
  readonly text: string;
  readonly startMs: number;
  readonly endMs: number;
  readonly probability?: number;
};

/** One caption: what is on screen, line by line, and when. */
export type Cue = {
  readonly startMs: number;
  readonly endMs: number;
  readonly lines: readonly string[];
  readonly identifier?: string;
};

/** What a file held. `words` is empty when it only had times for whole phrases, `phrases` when it only had words. */
export type Transcript = {
  readonly words: readonly Word[];
  readonly phrases: readonly Cue[];
};
