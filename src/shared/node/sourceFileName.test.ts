import { describe, expect, it } from 'vitest';
import {
  sourceFileLeaf,
  sourceFileCandidate,
  sourceFileCandidates,
  sourceFileCollisionKey,
  sourceFileMinute,
  needsSourceFileHeader,
} from './sourceFileName';
describe('private-copy filename policy', () => {
  it('preserves ordinary names and bounds sanitized components including suffixes', () => {
    expect(sourceFileLeaf({ filename: 'Reçu 2026.PDF' })).toBe('Reçu 2026.PDF');
    expect(sourceFileLeaf({ filename: '../../.invoice:\0.pdf' })).toBe('invoice__.pdf');
    expect(sourceFileLeaf({ filename: 'C:\\files\\statement.pdf' })).toBe('statement.pdf');
    expect(sourceFileLeaf({ filename: '...' })).toBe('Attachment.bin');
    const name = sourceFileCandidate('🙂'.repeat(200) + '.tar.gz', ' (2026-09-27 14-35 a1b2c3d4)');
    expect(Buffer.byteLength(name)).toBeLessThanOrEqual(240);
    expect(name).toMatch(/ \(2026-09-27 14-35 a1b2c3d4\)\.tar.gz$/);
    expect(sourceFileLeaf({ filename: '.brief-transfer-any.tmp' })).not.toMatch(/^\./);
  });
  it('uses only supported metadata and keeps ordinary conflicting extensions', () => {
    expect(sourceFileLeaf({ mime: 'IMAGE/JPEG; quality=1' })).toBe('Photo.jpg');
    expect(sourceFileLeaf({ media: 'video', mime: 'video/mp4' })).toBe('Video.mp4');
    expect(sourceFileLeaf({ media: 'sticker', mime: 'image/webp' })).toBe('Sticker.webp');
    expect(sourceFileLeaf({ filename: 'Statement', uti: 'com.adobe.pdf' })).toBe('Statement.pdf');
    expect(sourceFileLeaf({ filename: 'source.mov', mime: 'image/png' })).toBe('source.mov');
    expect(sourceFileLeaf({ filename: 'unknown', mime: 'application/octet-stream', uti: 'dyn.unknown' })).toBe(
      'unknown',
    );
    expect(sourceFileLeaf({ bodyFormat: 'html' })).toBe('Message.html');
  });
  it('recognizes only eligible iMessage names without changing the descriptor', () => {
    const d = { filename: 'image.pluginPayloadAttachment', imessage: true, mime: null };
    expect(sourceFileLeaf(d, 'ico')).toBe('image.ico');
    expect(sourceFileLeaf(d)).toBe(d.filename);
    expect(d.filename).toBe('image.pluginPayloadAttachment');
    expect(sourceFileLeaf({ filename: 'image.mov', imessage: true }, 'png')).toBe('image.mov');
    expect(sourceFileLeaf({ filename: 'image', imessage: true }, 'jpg')).toBe('image.jpg');
    expect(needsSourceFileHeader(d)).toBe(true);
    expect(needsSourceFileHeader({ filename: 'image.png', imessage: true })).toBe(false);
  });
  it('uses local source time, resolves same-minute collisions and folds case/Unicode', () => {
    const minute = sourceFileMinute(Date.parse('2026-09-27T18:35:59Z'), 0, 'America/New_York');
    expect(minute).toBe('2026-09-27 14-35');
    expect(sourceFileMinute(null, Date.parse('2026-09-27T18:35Z'), 'America/New_York')).toBe(minute);
    expect(sourceFileCandidates('report.pdf', minute, 'a'.repeat(64)).slice(0, 3)).toEqual([
      'report.pdf',
      'report (2026-09-27 14-35).pdf',
      'report (2026-09-27 14-35 aaaaaaaa).pdf',
    ]);
    expect(sourceFileCollisionKey('É.PDF')).toBe(sourceFileCollisionKey('e\u0301.pdf'));
    expect(sourceFileMinute(Date.parse('2026-11-01T05:30Z'), 0, 'America/New_York')).toBe(
      sourceFileMinute(Date.parse('2026-11-01T06:30Z'), 0, 'America/New_York'),
    );
  });
});

describe('target filesystem filename rules', () => {
  it.each([
    'CON',
    'con.txt',
    'PRN.pdf',
    'AUX',
    'NUL.tar.gz',
    'COM1.txt',
    'LPT9.txt',
    'COM¹.txt',
    'LPT².txt',
    'CON .txt',
  ])('reserves %s as an ordinary legal Windows file without changing Mac behavior', (filename) => {
    const descriptor = Object.freeze({ filename });
    const windows = sourceFileLeaf(descriptor, undefined, 'win32');
    expect(windows).not.toBe(filename);
    expect(windows).toMatch(/^_/);
    expect(sourceFileLeaf(descriptor, undefined, 'darwin')).toBe(filename);
    expect(descriptor.filename).toBe(filename);
  });
  it('removes Windows forbidden characters while preserving Unicode, extensions and bounded suffixes', () => {
    const descriptor = Object.freeze({ filename: 'Reçu <draft>|"what?*.PDF.  ' });
    const leaf = sourceFileLeaf(descriptor, undefined, 'win32');
    expect(leaf).toBe('Reçu _draft___what__.PDF');
    expect(sourceFileLeaf(descriptor, undefined, 'darwin')).toBe('Reçu <draft>|"what?*.PDF');
    expect(sourceFileLeaf({ filename: 'stream:name.txt' }, undefined, 'win32')).toBe('stream_name.txt');
    for (const filename of ['..', ' . ', '🙂'.repeat(200) + '.tar.gz', 'COM10.txt', 'CONSOLE.txt']) {
      for (const candidate of sourceFileCandidates(
        sourceFileLeaf({ filename }, undefined, 'win32'),
        '2026-10-19 12-00',
        'a'.repeat(64),
        'win32',
      )) {
        expect(candidate).not.toMatch(/[<>:"/\\|?*\x00-\x1f]/);
        expect(candidate).not.toMatch(/[. ]$/);
        expect(Buffer.byteLength(candidate)).toBeLessThanOrEqual(240);
      }
    }
    expect(sourceFileLeaf({ filename: 'COM10.txt' }, undefined, 'win32')).toBe('COM10.txt');
    expect(sourceFileLeaf({ filename: 'CONSOLE.txt' }, undefined, 'win32')).toBe('CONSOLE.txt');
    expect(sourceFileCandidate('NUL.txt', ' (1)', 'win32')).toBe('_NUL (1).txt');
    expect(descriptor.filename).toBe('Reçu <draft>|"what?*.PDF.  ');
  });
});

it('retains the existing Mac caller-supplied first candidate', () => {
  const original = 'x'.repeat(300) + '.txt';
  expect(sourceFileCandidates(original, '2026-10-19 12-00', 'a'.repeat(64), 'darwin')[0]).toBe(original);
});
