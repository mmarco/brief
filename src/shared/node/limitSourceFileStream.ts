import { Transform } from 'node:stream';

/** Stops a native copy before it writes the chunk that reaches the automatic limit. */
export function limitSourceFileStream(maxBytes?: number): Transform {
  let bytes = 0;
  return new Transform({
    transform(chunk: Buffer, _encoding, callback) {
      bytes += chunk.length;
      if (maxBytes !== undefined && bytes >= maxBytes)
        callback(Object.assign(new Error('attachment-auto-size-limit'), { code: 'attachment-auto-size-limit' }));
      else callback(null, chunk);
    },
  });
}
