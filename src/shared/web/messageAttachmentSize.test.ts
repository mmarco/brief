import { describe, expect, it } from 'vitest';
import { autoDownloadMessageAttachment } from './messageAttachmentSize';

describe('automatic message attachment size', () => {
  it.each([0, 24_999_999])('queues a known eligible size of %s', (size) => {
    expect(autoDownloadMessageAttachment(size)).toBe(true);
  });
  it.each([null, undefined, -1, NaN, 25_000_000, 25_000_001])('requires an explicit download for %s', (size) => {
    expect(autoDownloadMessageAttachment(size)).toBe(false);
  });
});
