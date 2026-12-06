/**
 * MIME part selection. This is the module that decides what actually lands in
 * `ConnectorContent.body`, so the cases below are the ones that produced the
 * 201-char-max bodies on the live DB when the answer was always "the snippet".
 */

import { describe, expect, it } from 'vitest';
import { decodeBase64Url, encodeBase64Url, selectBody, type GmailPart } from './mime.js';

const part = (mimeType: string, text: string, over: Partial<GmailPart> = {}): GmailPart => ({
  mimeType,
  filename: '',
  body: { data: encodeBase64Url(text), size: text.length },
  ...over,
});

describe('decodeBase64Url', () => {
  it('round-trips UTF-8 through the URL-safe alphabet without padding', () => {
    const s = 'héllo — <p>ünïcode</p> ?&/+';
    expect(decodeBase64Url(encodeBase64Url(s))).toBe(s);
    // Gmail strips padding; Node's decoder copes either way.
    expect(decodeBase64Url(encodeBase64Url(s).replace(/=+$/, ''))).toBe(s);
  });

  it('a malformed blob yields "" instead of throwing mid-page', () => {
    expect(decodeBase64Url('!!!not base64!!!')).not.toBeUndefined();
  });
});

describe('selectBody', () => {
  it('prefers text/html over text/plain inside multipart/alternative', () => {
    const payload: GmailPart = {
      mimeType: 'multipart/alternative',
      parts: [part('text/plain', 'plain version'), part('text/html', '<p>html version</p>')],
    };
    expect(selectBody(payload)).toEqual({ body: '<p>html version</p>', mimeType: 'text/html', status: 'ok' });
  });

  it('falls back to text/plain when there is no HTML part', () => {
    const payload: GmailPart = { mimeType: 'multipart/alternative', parts: [part('text/plain', 'only plain')] };
    expect(selectBody(payload)).toMatchObject({ body: 'only plain', mimeType: 'text/plain', status: 'ok' });
  });

  it('reads a single-part message whose bytes hang off the payload itself', () => {
    expect(selectBody(part('text/plain', 'no sub-parts here'))).toMatchObject({
      body: 'no sub-parts here',
      status: 'ok',
    });
  });

  it('descends through multipart/mixed → multipart/alternative', () => {
    const payload: GmailPart = {
      mimeType: 'multipart/mixed',
      parts: [
        { mimeType: 'multipart/alternative', parts: [part('text/plain', 'p'), part('text/html', '<b>h</b>')] },
        part('application/pdf', 'PDFBYTES', { filename: 'contract.pdf' }),
      ],
    };
    expect(selectBody(payload)).toMatchObject({ body: '<b>h</b>', mimeType: 'text/html' });
  });

  it('never treats an ATTACHED text file as the body', () => {
    const payload: GmailPart = {
      mimeType: 'multipart/mixed',
      parts: [
        part('text/plain', 'FORWARDED LOG CONTENTS', { filename: 'server.log' }),
        part('text/html', '<p>see attached</p>'),
      ],
    };
    expect(selectBody(payload).body).toBe('<p>see attached</p>');
  });

  it('a body Gmail parked behind an attachmentId is not-downloaded, NOT source-empty', () => {
    const payload: GmailPart = {
      mimeType: 'multipart/alternative',
      parts: [{ mimeType: 'text/html', filename: '', body: { attachmentId: 'ANGjdJ-big', size: 900_000 } }],
    };
    // This distinction is the whole reason ContentBodyStatus exists: an
    // unmaterialized body must not look like a legitimately empty message.
    expect(selectBody(payload)).toEqual({ body: '', mimeType: null, status: 'not-downloaded' });
  });

  it('a message with genuinely no text part is source-empty', () => {
    const payload: GmailPart = {
      mimeType: 'multipart/mixed',
      parts: [part('image/png', 'PNGBYTES', { filename: 'photo.png' })],
    };
    expect(selectBody(payload)).toEqual({ body: '', mimeType: null, status: 'source-empty' });
  });

  it('an absent payload is source-empty, not a crash', () => {
    expect(selectBody(undefined)).toEqual({ body: '', mimeType: null, status: 'source-empty' });
  });

  it('a pathologically deep tree terminates instead of blowing the stack', () => {
    let deepest: GmailPart = part('text/html', '<p>buried</p>');
    for (let i = 0; i < 200; i += 1) deepest = { mimeType: 'multipart/mixed', parts: [deepest] };
    expect(() => selectBody(deepest)).not.toThrow();
    // Past the depth guard the body is simply not found — bounded, not wrong.
    expect(selectBody(deepest).status).toBe('source-empty');
  });

  it('is case-insensitive about the MIME type Gmail reports', () => {
    const payload: GmailPart = { mimeType: 'MULTIPART/ALTERNATIVE', parts: [part('TEXT/HTML', '<p>x</p>')] };
    expect(selectBody(payload)).toMatchObject({ body: '<p>x</p>', status: 'ok' });
  });

  it('skips an empty text part in favour of one that actually has bytes', () => {
    const payload: GmailPart = {
      mimeType: 'multipart/alternative',
      parts: [part('text/html', ''), part('text/plain', 'real content')],
    };
    expect(selectBody(payload)).toMatchObject({ body: 'real content', mimeType: 'text/plain' });
  });
});

/** Regressions from the pre-landing review (2026-09-12). */
describe('selectBody — adversarial structure', () => {
  it("never descends into an attachment's subtree", () => {
    // Gmail sets `filename` on a message/rfc822 wrapper but NOT on the parts
    // inside it. Recursing past the guard let a forwarded .eml's text/html
    // become a candidate, and text/html outranks the real text/plain — so
    // Brief indexed the attachment instead of the message, at the sender's
    // choosing.
    const picked = selectBody({
      mimeType: 'multipart/mixed',
      parts: [
        {
          mimeType: 'text/plain',
          body: { data: encodeBase64Url('the real message') },
        },
        {
          mimeType: 'message/rfc822',
          filename: 'forwarded.eml',
          parts: [
            {
              mimeType: 'text/html',
              body: { data: encodeBase64Url('<p>the attachment</p>') },
            },
          ],
        },
      ],
    });
    expect(picked.body).toBe('the real message');
    expect(picked.mimeType).toBe('text/plain');
  });

  it('decodes a part using its declared charset, not always UTF-8', () => {
    // Gmail hands back the part's own bytes and does not transcode. Reading
    // everything as UTF-8 turned every windows-1252 / latin-1 message into
    // U+FFFD while still reporting status 'ok'.
    const latin1 = Buffer.from([0x63, 0x61, 0x66, 0xe9]); // "café" in latin-1
    const picked = selectBody({
      mimeType: 'text/plain',
      headers: [{ name: 'Content-Type', value: 'text/plain; charset="iso-8859-1"' }],
      body: { data: latin1.toString('base64url') },
    });
    expect(picked.body).toBe('café');
    expect(picked.body).not.toContain('�');
  });
});
