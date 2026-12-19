import { describe, expect, it } from 'vitest';
import { autoDownloadMessageAttachment } from './messageAttachmentSize';

describe('automatic message attachment size', () => {
  it.each([0, 24_999_999])('queues a known eligible size of %s', (size) => {
    expect(autoDownloadMessageAttachment(size)).toBe(true);
  });
  it.each([null, undefined, -1, NaN, 25_000_000, 25_000_001])('requires an explicit download for %s', (size) => {
    expect(autoDownloadMessageAttachment(size)).toBe(false);
  });
  it('uses a strict decimal limit and treats manual as no automatic transfer', () => {
    expect(autoDownloadMessageAttachment(9_999_999, 10)).toBe(true);
    expect(autoDownloadMessageAttachment(10_000_000, 10)).toBe(false);
    expect(autoDownloadMessageAttachment(null, 10)).toBe(false);
    expect(autoDownloadMessageAttachment(0, 'manual')).toBe(false);
  });
});
