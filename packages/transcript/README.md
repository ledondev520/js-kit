# @uppercut-labs/transcript

One shape for timed words and captions. It reads the word JSON that speech recognisers and video tools write, and reads and writes SRT and WebVTT.

Hand-written caption code tends to go wrong in the same places: a time just under a minute prints as `00:00:60,000`, `$1` and `.93` come out as two words, `&` breaks a WebVTT file. Times here are whole milliseconds from the moment they are read, so those times cannot be printed.

The Python package `uppercut-transcript` reads and writes the same files and passes the same cases. It also breaks words into captions, which this one does not.

## Install

```sh
npm install @uppercut-labs/transcript
```

No dependencies. Node 22 or later, browsers and Cloudflare Workers.

## Use

```ts
import { parseSrt, parseTranscript, srtText, vttText } from "@uppercut-labs/transcript";

const { words } = parseTranscript([
  { text: "It", start: 57.9, end: 58.1 },
  { text: "costs", start: 58.1, end: 58.4 },
  { text: "$1", start: 58.4, end: 58.7 },
  { text: ".93", start: 58.7, end: 59.9996 },
]);
// words[2] is { text: "$1.93", startMs: 58400, endMs: 60000 }

const srt = srtText([{ startMs: 57900, endMs: 60000, lines: ["Salt & pepper"] }]);
const vtt = vttText(parseSrt(srt));
```

`vtt` then holds:

```text
WEBVTT

00:00:57.900 --> 00:01:00.000
Salt &amp; pepper
```

## Functions

| Function | What it does |
| --- | --- |
| `parseTranscript(value)` | Decoded JSON to `{ words, phrases }`. `phrases` has the segments, when the file has them |
| `parseSrt(text)`, `parseVtt(text)` | Text to captions: `{ startMs, endMs, lines, identifier? }` |
| `srtText(cues)`, `vttText(cues)` | Captions to text. WebVTT gets `&`, `<` and `>` escaped |
| `checkCues(cues)` | Throws for no captions, an empty one, one with no length, or two at once. Both writers call it first |
| `toMs(seconds)`, `parseTime(text)`, `srtTime(ms)`, `vttTime(ms)` | Times |

A problem throws a `TranscriptError`.

## What parseTranscript reads

| Shape | Written by |
| --- | --- |
| `{"segments": [{"start", "end", "text", "words": [[start, end, word, probability]]}]}` | Scripts around faster-whisper |
| `{"segments": [{"words": [{"word", "start", "end", "probability"}]}]}` | Whisper's own JSON |
| `[{"text", "start", "end"}]` | HTML video tools |
| `{"words": [{"text", "start_ms", "end_ms"}]}` | Recorders that count in milliseconds |
| `[{"w", "s", "e"}]`, `[["word", start, end]]` | Short forms, on their own or inside another list |
| `{"beats": [...]}`, `{"word_timestamps": [...]}` | The same words under another name |

Seconds become milliseconds once, halves rounded up. Pieces that a recogniser split off a word are joined to it: `$1` `.93`, `$50` `,000`, `one` `-time`, `50` `%`.

Automatic WebVTT captions that roll, where each caption repeats the line above it, come back with each line once.

A file that would be misread is refused, and the message says where: a time that is missing, below zero or text, an end before its start, words out of order, a segment that has text but lost its word times, a caption time such as `00:00:60,000`, text that belongs to no caption.

## Limits

- Positions, colours and voices in WebVTT are left out when it reads a file, and so are the word times inside its lines.
- It reads the names that WebVTT itself lists, such as `&amp;`, and characters written as numbers, such as `&#233;`. `&eacute;` stays as it is.

## Tests

```sh
npm install && npm test
```

`cases/` holds the times, word files and caption files that both languages must agree on. The tests run on Linux, macOS and Windows.

## License

MIT
