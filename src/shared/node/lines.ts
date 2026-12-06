/**
 * The one line splitter for helper processes that speak line-delimited JSON
 * (imsg's JSON-RPC stdout, wacli's NDJSON events on stderr).
 *
 * Deliberately NOT node:readline. JSON escapes \n and \r inside strings but
 * leaves U+2028 and U+2029 raw, and both helpers emit them as-is. readline
 * treats both as line breaks, so an iMessage containing one arrived as two
 * unparseable halves, its request never resolved, and Connect hung.
 *
 * UTF-8 is decoded across chunk boundaries, and only the new chunk is scanned
 * for '\n', so a multi-megabyte line stays linear. A final unterminated line
 * is delivered at end of stream. With `maxLine`, a line longer than that many
 * characters is dropped whole and `onOverflow` is told, so a helper that never
 * ends a line cannot grow the buffer without bound.
 *
 * Inside a source run (src/shared/node/runActivity.ts), each line counts as
 * that run's progress: the run is captured here, when the stream is set up.
 */
import type { Readable } from 'node:stream';
import { StringDecoder } from 'node:string_decoder';
import { runActivityReporter } from './runActivity.js';

export function onLines(
  stream: Readable,
  onLine: (line: string) => void,
  limit?: { maxLine: number; onOverflow: () => void },
): void {
  const report = runActivityReporter();
  const decoder = new StringDecoder('utf8');
  let partial: string[] = [];
  let size = 0;
  let dropping = false;
  const hold = (piece: string): void => {
    if (dropping) return;
    size += piece.length;
    if (limit && size > limit.maxLine) {
      dropping = true;
      partial = [];
      limit.onOverflow();
      return;
    }
    partial.push(piece);
  };
  const feed = (text: string): void => {
    let start = 0;
    for (let nl = text.indexOf('\n'); nl !== -1; nl = text.indexOf('\n', start)) {
      hold(text.slice(start, nl));
      const line = partial.join('');
      const dropped = dropping;
      partial = [];
      size = 0;
      dropping = false;
      start = nl + 1;
      report();
      if (!dropped) onLine(line);
    }
    if (start < text.length) hold(text.slice(start));
  };
  stream.on('data', (chunk: Buffer) => feed(decoder.write(chunk)));
  stream.on('end', () => {
    feed(decoder.end());
    if (partial.length > 0) onLine(partial.join(''));
  });
}
