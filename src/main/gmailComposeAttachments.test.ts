/**
 * One composer's attachment set (add-gmail-compose task 5.3, R25, R29, R32):
 * picked files held by path and re-read before each save, parts already in
 * the Gmail draft re-attached from Brief's verified copies, the 25 MB total,
 * and when a save passes paths.
 */
import { describe, expect, it } from 'vitest';
import { ComposeAttachments, type CopyOf } from './gmailComposeAttachments';

const MB = 1024 * 1024;
function files(initial: Record<string, number>): { fileSize: (path: string) => number; sizes: Map<string, number> } {
  const sizes = new Map(Object.entries(initial));
  return {
    sizes,
    fileSize: (path) => {
      const size = sizes.get(path);
      if (size === undefined) throw Object.assign(new Error(`ENOENT: ${path}`), { code: 'ENOENT' });
      return size;
    },
  };
}
const picked = (): ReturnType<typeof files> =>
  files({ '/picked/small.pdf': 10 * MB, '/picked/large.mov': 20 * MB, '/picked/note.txt': 1 * MB });
const copies: Record<string, string> = { 'a.pdf:100': '/copies/a.pdf', 'b.pdf:200': '/copies/b.pdf' };
const copyOf: CopyOf = async ({ name, size }) => copies[`${name}:${size}`];
const draftParts = [
  { filename: 'a.pdf', size: 100 },
  { filename: 'b.pdf', size: 200 },
];
const set = (fs = picked(), copy: CopyOf = copyOf): ComposeAttachments =>
  new ComposeAttachments({ copyOf: copy, fileSize: fs.fileSize });
const shape = (s: ComposeAttachments) => s.list().map(({ name, size, forwarded }) => ({ name, size, forwarded }));
async function version(s: ComposeAttachments): Promise<number> {
  const plan = await s.plan();
  if ('refused' in plan) throw new Error(`refused ${plan.refused}`);
  return plan.version;
}

describe('picked files', () => {
  it('adds files in order while the total stays within 25 MB; the rest are refused', async () => {
    const s = set();
    expect(await s.add(['/picked/small.pdf', '/picked/large.mov', '/picked/note.txt'])).toEqual({
      refused: 1,
      unreadable: 0,
    });
    expect(shape(s)).toEqual([
      { name: 'small.pdf', size: 10 * MB, forwarded: false },
      { name: 'note.txt', size: 1 * MB, forwarded: false },
    ]);
    expect(await s.plan()).toMatchObject({ attachPaths: ['/picked/small.pdf', '/picked/note.txt'] });
  });

  it('gives the window ids that carry no path, and counts a file it cannot read as unreadable (R32)', async () => {
    const s = set();
    expect(await s.add(['/picked/small.pdf', '/picked/gone.pdf'])).toEqual({ refused: 0, unreadable: 1 });
    expect(s.list()).toHaveLength(1);
    expect(s.list()[0]?.attachmentId).not.toMatch(/[/\\]/);
    expect(JSON.stringify(s.list())).not.toContain('/picked');
  });

  it('passes no paths while the set is unchanged, and stays changed when a pick lands after the planned save', async () => {
    const s = set();
    expect(await s.plan()).toMatchObject({ attachPaths: undefined });
    await s.add(['/picked/small.pdf']);
    const first = await version(s);
    await s.add(['/picked/note.txt']);
    s.written(first);
    expect(s.changed).toBe(true);
    s.written(await version(s));
    expect(s.changed).toBe(false);
    expect(await s.plan()).toMatchObject({ attachPaths: undefined });
  });

  it('re-reads every picked file before a save: one grown past 25 MB or gone refuses the save (Fix round 1)', async () => {
    const fs = picked();
    const s = set(fs);
    await s.add(['/picked/small.pdf', '/picked/note.txt']);
    fs.sizes.set('/picked/note.txt', 16 * MB);
    expect(await s.plan()).toEqual({ refused: 'attachments-too-large' });
    fs.sizes.set('/picked/note.txt', 2 * MB);
    expect(await s.plan()).toMatchObject({ attachPaths: ['/picked/small.pdf', '/picked/note.txt'] });
    expect(s.list().map((a) => a.size)).toEqual([10 * MB, 2 * MB]);
    fs.sizes.delete('/picked/small.pdf');
    expect(await s.plan()).toEqual({ refused: 'attachments-invalid' });
  });
});

describe('parts already in the Gmail draft', () => {
  it('lists them as forwarded and keeps them by passing no paths until the set changes', async () => {
    const s = set();
    s.setDraftParts(draftParts);
    expect(shape(s)).toEqual([
      { name: 'a.pdf', size: 100, forwarded: true },
      { name: 'b.pdf', size: 200, forwarded: true },
    ]);
    expect(s.changed).toBe(false);
    expect(await s.plan()).toMatchObject({ attachPaths: undefined });
  });

  it('counts them toward 25 MB when files are picked', async () => {
    const big = new ComposeAttachments({ copyOf: async () => '/copies/big', fileSize: picked().fileSize });
    big.setDraftParts([{ filename: 'big.zip', size: 20 * MB }]);
    expect(await big.add(['/picked/small.pdf', '/picked/note.txt'])).toEqual({ refused: 1, unreadable: 0 });
    expect(big.list().map((a) => a.name)).toEqual(['big.zip', 'note.txt']);
  });

  it('a removal re-attaches the remaining parts from their verified copies', async () => {
    const s = set();
    s.setDraftParts(draftParts);
    expect(await s.remove(s.list()[0]?.attachmentId ?? '')).toBe('removed');
    expect(s.list().map((x) => x.name)).toEqual(['b.pdf']);
    expect(await s.plan()).toMatchObject({ attachPaths: ['/copies/b.pdf'] });
  });

  it('a pick re-attaches them too, ahead of the picked file', async () => {
    const s = set();
    s.setDraftParts(draftParts);
    expect(await s.add(['/picked/note.txt'])).toEqual({ refused: 0, unreadable: 0 });
    expect(await s.plan()).toMatchObject({ attachPaths: ['/copies/a.pdf', '/copies/b.pdf', '/picked/note.txt'] });
  });

  it('a change that would keep a part with no copy is refused and leaves the set as it was', async () => {
    const s = set();
    s.setDraftParts([...draftParts, { filename: 'c.pdf', size: 300 }]);
    const before = s.list();
    const [a, , c] = before.map((x) => x.attachmentId);
    expect(await s.remove(a ?? '')).toBe('no-copy');
    expect(await s.add(['/picked/note.txt'])).toBe('no-copy');
    expect(s.list()).toEqual(before);
    expect(s.changed).toBe(false);
    // Removing the part that has no copy is allowed: the others have theirs.
    expect(await s.remove(c ?? '')).toBe('removed');
    expect(await s.plan()).toMatchObject({ attachPaths: ['/copies/a.pdf', '/copies/b.pdf'] });
  });

  it('an unknown id removes nothing', async () => {
    const s = set();
    s.setDraftParts(draftParts);
    expect(await s.remove('nope')).toBe('missing');
    expect(s.changed).toBe(false);
  });

  it('a part that lost its copy refuses the plan', async () => {
    let copy: string | undefined = '/copies/a.pdf';
    const s = set(picked(), async () => copy);
    s.setDraftParts([{ filename: 'a.pdf', size: 100 }]);
    await s.add(['/picked/note.txt']);
    copy = undefined;
    const fresh = set(picked(), async () => copy);
    fresh.setDraftParts([{ filename: 'a.pdf', size: 100 }]);
    fresh.rewriteAll();
    expect(await fresh.plan()).toEqual({ refused: 'helper-unavailable' });
    // A part already given its copy keeps it.
    expect(await s.plan()).toMatchObject({ attachPaths: ['/copies/a.pdf', '/picked/note.txt'] });
  });

  it('rewriteAll makes the next save pass every attachment (a new draft starts without them)', async () => {
    const s = set();
    s.setDraftParts(draftParts);
    s.rewriteAll();
    expect(await s.plan()).toMatchObject({ attachPaths: ['/copies/a.pdf', '/copies/b.pdf'] });
    const empty = set();
    empty.rewriteAll();
    expect(empty.changed).toBe(false);
  });
});

describe('reconcile with the draft Gmail holds (R29)', () => {
  it('takes the draft’s set while unchanged, keeping the ids of parts that match by name and size', async () => {
    const s = set();
    s.setDraftParts(draftParts);
    const [a] = s.list();
    expect(
      s.reconcile([
        { filename: 'a.pdf', size: 100 },
        { filename: 'extra.doc', size: 50 },
      ]),
    ).toBe(true);
    expect(shape(s)).toEqual([
      { name: 'a.pdf', size: 100, forwarded: true },
      { name: 'extra.doc', size: 50, forwarded: true },
    ]);
    expect(s.list()[0]?.attachmentId).toBe(a?.attachmentId);
    expect(s.changed).toBe(false);
  });

  it('leaves a changed set alone: the pending save replaces the draft’s', async () => {
    const s = set();
    s.setDraftParts(draftParts);
    await s.add(['/picked/note.txt']);
    const before = s.list();
    expect(s.reconcile([{ filename: 'other.pdf', size: 1 }])).toBe(false);
    expect(s.list()).toEqual(before);
  });
});

describe('copies found on the disk (R34: the copy lookup is async)', () => {
  it('keeps the set as it was when the composer stopped taking changes while the copies were found', async () => {
    const s = set();
    s.setDraftParts(draftParts);
    const before = s.list();
    expect(await s.add(['/picked/note.txt'], () => false)).toBe('stale');
    expect(await s.remove(before[0]?.attachmentId ?? '', () => false)).toBe('stale');
    expect(s.list()).toEqual(before);
    expect(s.changed).toBe(false);
  });

  it('applies a pick to the set as it is once its copies are found, after a removal that landed meanwhile', async () => {
    let release: () => void = () => undefined;
    const gate = new Promise<void>((resolve) => {
      release = resolve;
    });
    const s = set(picked(), async (part) => {
      await gate;
      return copies[`${part.name}:${part.size}`];
    });
    s.setDraftParts(draftParts);
    const [a] = s.list();
    const pick = s.add(['/picked/note.txt']);
    const removal = s.remove(a?.attachmentId ?? '');
    release();
    expect(await removal).toBe('removed');
    expect(await pick).toEqual({ refused: 0, unreadable: 0 });
    expect(shape(s).map((x) => x.name)).toEqual(['b.pdf', 'note.txt']);
    expect(await s.plan()).toMatchObject({ attachPaths: ['/copies/b.pdf', '/picked/note.txt'] });
  });
});
