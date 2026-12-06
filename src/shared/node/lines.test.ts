import { PassThrough } from 'node:stream';
import { describe, expect, it } from 'vitest';
import { onLines } from './lines';

function collect(chunks: Buffer[]): Promise<string[]> {
  const stream = new PassThrough();
  const lines: string[] = [];
  onLines(stream, (line) => lines.push(line));
  const done = new Promise<string[]>((resolve) => stream.on('end', () => resolve(lines)));
  for (const chunk of chunks) stream.write(chunk);
  stream.end();
  return done;
}

describe('onLines', () => {
  it('splits on \\n only, never on U+2028 or U+2029', async () => {
    const text = '{"a":"one two"}\n{"b":"three four"}\n';
    expect(await collect([Buffer.from(text)])).toEqual(['{"a":"one two"}', '{"b":"three four"}']);
  });

  it('decodes a multi-byte character split across chunks', async () => {
    const bytes = Buffer.from('{"e":"é🙂"}\n');
    const cut = bytes.indexOf(0xf0) + 2; // inside the 4-byte emoji
    expect(await collect([bytes.subarray(0, cut), bytes.subarray(cut)])).toEqual(['{"e":"é🙂"}']);
  });

  it('joins a line spread over many chunks and emits a trailing partial line at end', async () => {
    expect(await collect([Buffer.from('ab'), Buffer.from('c\nde'), Buffer.from('f')])).toEqual(['abc', 'def']);
  });

  it('with a limit, drops an over-long line whole, reports it once, and keeps the lines after it', async () => {
    const stream = new PassThrough();
    const lines: string[] = [];
    let overflows = 0;
    onLines(stream, (line) => lines.push(line), {
      maxLine: 8,
      onOverflow: () => {
        overflows++;
      },
    });
    const done = new Promise<void>((resolve) => stream.on('end', () => resolve()));
    for (const chunk of ['ok\n', '0123', '4567', '89ab', 'cd\n', 'after\n']) stream.write(Buffer.from(chunk));
    stream.end();
    await done;
    expect(lines).toEqual(['ok', 'after']);
    expect(overflows).toBe(1);
  });
});
