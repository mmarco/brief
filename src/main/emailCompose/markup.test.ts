import { Worker } from 'node:worker_threads';
import { describe, expect, it } from 'vitest';
import { EmailMarkupService } from './markup';
import { markupJobSchema, markupReplySchema } from './markup-protocol';

// The real thread is the slow/external seam. Parsing is covered by emailMarkup.test.ts.
const echoWorker = (): Worker =>
  new Worker(
    `
  const { parentPort } = require('node:worker_threads');
  parentPort.on('message', job => {
    if (job.markdown === 'exit') process.exit(2);
    setTimeout(() => parentPort.postMessage({ id: job.id, kind: job.kind,
      result: { kind: 'ok', html: '<p>' + job.markdown + '</p>', text: job.markdown,
        semanticFingerprint: 'a'.repeat(64) } }), job.markdown === 'hold' ? 100 : 0);
  });
`,
    { eval: true },
  );

const normalizeWorker = (): Worker =>
  new Worker(
    `
  const { parentPort } = require('node:worker_threads');
  parentPort.on('message', job => parentPort.postMessage({
    id: job.id, kind: job.kind, html: job.html === 'known-wrapper' ? '<p>authored</p>' : job.html
  }));
`,
    { eval: true },
  );

describe('isolated email markup jobs', () => {
  it('accepts only bounded text-only quote jobs and validates their results', async () => {
    expect(
      markupJobSchema.safeParse({ id: 1, kind: 'prepare-reply-quote', markdown: '![Logo](cid:logo)' }).success,
    ).toBe(true);
    expect(
      markupJobSchema.safeParse({ id: 1, kind: 'prepare-reply-quote', markdown: 'x', path: '/secret' }).success,
    ).toBe(false);
    expect(
      markupJobSchema.safeParse({ id: 1, kind: 'prepare-reply-quote', markdown: 'x'.repeat(1_048_577) }).success,
    ).toBe(false);
    expect(
      markupReplySchema.safeParse({
        id: 1,
        kind: 'prepare-reply-quote',
        result: { kind: 'ok', markdown: '[Image omitted]' },
      }).success,
    ).toBe(true);
    expect(
      markupReplySchema.safeParse({
        id: 1,
        kind: 'prepare-reply-quote',
        result: { kind: 'ok', markdown: 'x', html: '<img>' },
      }).success,
    ).toBe(false);
    const service = new EmailMarkupService('/unused-in-test', {
      spawn: () =>
        new Worker(
          `
      const {parentPort} = require('node:worker_threads');
      parentPort.on('message', job => parentPort.postMessage({id:job.id,kind:job.kind,result:{kind:'ok',markdown:'[Image omitted]'}}));
    `,
          { eval: true },
        ),
    });
    try {
      expect(await service.prepareReplyQuote('![Logo](cid:logo)')).toEqual({ kind: 'ok', markdown: '[Image omitted]' });
    } finally {
      await service.dispose();
    }
  });
  it('uses a distinct bounded, strict worker job and reply for native-only HTML normalization', async () => {
    expect(markupJobSchema.safeParse({ id: 1, kind: 'normalize-apple-mail-html', html: '<p>x</p>' }).success).toBe(
      true,
    );
    expect(
      markupJobSchema.safeParse({ id: 1, kind: 'normalize-apple-mail-html', html: '<p>x</p>', path: '/tmp/x' }).success,
    ).toBe(false);
    expect(
      markupJobSchema.safeParse({ id: 1, kind: 'normalize-apple-mail-html', html: 'x'.repeat(1_048_577) }).success,
    ).toBe(false);
    expect(markupReplySchema.safeParse({ id: 1, kind: 'normalize-apple-mail-html', html: '<p>x</p>' }).success).toBe(
      true,
    );
    expect(
      markupReplySchema.safeParse({ id: 1, kind: 'normalize-apple-mail-html', html: '<p>x</p>', path: '/tmp/x' })
        .success,
    ).toBe(false);
    const service = new EmailMarkupService('/unused-in-test', { spawn: normalizeWorker });
    try {
      expect(await service.normalizeAppleMailHtml('known-wrapper')).toBe('<p>authored</p>');
      expect(await service.normalizeAppleMailHtml('<p>ordinary</p>')).toBe('<p>ordinary</p>');
      await expect(service.normalizeAppleMailHtml('x'.repeat(1_048_577))).rejects.toMatchObject({
        code: 'markup-invalid-input',
      });
    } finally {
      await service.dispose();
    }
  });
  it('keeps main responsive and replaces only queued revisions of the same draft', async () => {
    const service = new EmailMarkupService('/unused-in-test', { spawn: echoWorker });
    try {
      const first = service.render('a', 1, 'hold');
      let firstSettled = false;
      void first.then(() => {
        firstSettled = true;
      });
      const stale = service.render('a', 2, 'stale').catch((error: unknown) => error);
      const latest = service.render('a', 3, 'latest');
      const other = service.render('b', 1, 'other');
      await new Promise<void>((resolve) => setTimeout(resolve, 0));
      expect(firstSettled).toBe(false);
      expect(await stale).toMatchObject({ code: 'markup-superseded' });
      expect(await first).toMatchObject({ kind: 'ok', text: 'hold' });
      expect(await latest).toMatchObject({ kind: 'ok', text: 'latest' });
      expect(await other).toMatchObject({ kind: 'ok', text: 'other' });
    } finally {
      await service.dispose();
    }
  });

  it('settles active and queued jobs when their worker exits', async () => {
    const service = new EmailMarkupService('/unused-in-test', { spawn: echoWorker });
    try {
      const active = service.render('a', 1, 'exit').catch((error: unknown) => error);
      const queued = service.render('b', 1, 'queued').catch((error: unknown) => error);
      expect(await active).toMatchObject({ code: 'markup-unavailable' });
      expect(await queued).toMatchObject({ code: 'markup-unavailable' });
      expect(await service.render('c', 1, 'recovered')).toMatchObject({ text: 'recovered' });
    } finally {
      await service.dispose();
    }
  });

  it('reaps the owned thread and rejects later work on disposal', async () => {
    const service = new EmailMarkupService('/unused-in-test', { spawn: echoWorker });
    const active = service.render('a', 1, 'hold').catch((error: unknown) => error);
    await service.dispose();
    expect(await active).toMatchObject({ code: 'markup-stopped' });
    await expect(service.render('a', 2, 'late')).rejects.toMatchObject({ code: 'markup-stopped' });
  });

  it('does not let a late older revision replace a newer queued revision', async () => {
    const service = new EmailMarkupService('/unused-in-test', { spawn: echoWorker });
    try {
      const first = service.render('a', 1, 'hold');
      const latest = service.render('a', 3, 'latest').catch((error: unknown) => error);
      const stale = service.render('a', 2, 'stale').catch((error: unknown) => error);
      expect(await stale).toMatchObject({ code: 'markup-superseded' });
      expect(await latest).toMatchObject({ text: 'latest' });
      await first;
    } finally {
      await service.dispose();
    }
  });

  it('bounds pending documents instead of retaining an unbounded queue', async () => {
    const service = new EmailMarkupService('/unused-in-test', { spawn: echoWorker });
    try {
      const active = service.render('active', 1, 'hold').catch((error: unknown) => error);
      const queued = Array.from({ length: 32 }, (_, i) =>
        service.render(`queued-${i}`, 1, 'body').catch((error: unknown) => error),
      );
      await expect(service.render('overflow', 1, 'body')).rejects.toMatchObject({ code: 'markup-unavailable' });
      await service.dispose();
      await Promise.all([active, ...queued]);
    } finally {
      await service.dispose();
    }
  });

  it('terminates a silent worker at its deadline without blocking other work', async () => {
    const silent = (): Worker => new Worker('setInterval(() => {}, 1000)', { eval: true });
    const service = new EmailMarkupService('/unused-in-test', { spawn: silent, deadlineMs: 30 });
    try {
      await expect(service.render('a', 1, 'body')).rejects.toMatchObject({ code: 'markup-unavailable' });
    } finally {
      await service.dispose();
    }
  });
});
