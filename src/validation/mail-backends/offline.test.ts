import { it, expect } from 'vitest';
import { execFileSync } from 'node:child_process';
import { rmSync } from 'node:fs';
import { join } from 'node:path';
import { createRun, removeRunDirectory } from './run';
import { corpus, NOW, attachmentDigests } from './corpus';
import { gmailFixtureClient, appleFixture } from './fixtures';
import { gmailBaseline, appleBaseline } from './baselines';
it('reopens retained bodies and verifies complete attachment bytes in a fresh process without either upstream fixture', async () => {
  const run = createRun('a'.repeat(40));
  try {
    const cases = [corpus()[3]!];
    await gmailBaseline(run, gmailFixtureClient(run, cases, 'a'), 'fixture-a@gmail.com', NOW);
    await appleBaseline(run, await appleFixture(run, cases), NOW);
    rmSync(join(run.root, 'Mail'), { recursive: true });
    for (const [lane, prefix] of [
      ['gmail', 'gmail'],
      ['apple-mail', 'apple_mail'],
    ] as const) {
      const script = `const D=require('better-sqlite3'),fs=require('node:fs'),p=require('node:path'),crypto=require('node:crypto');
    const db=new D(process.argv[1],{readonly:true});
    const row=db.prepare('SELECT body,normalized_body FROM ${prefix}_messages').get();
    const jobs=db.prepare("SELECT digest,byte_count FROM ${prefix}_attachment_downloads WHERE state='downloaded'").all();
    const hashes=[];const walk=d=>{for(const e of fs.readdirSync(d,{withFileTypes:true})){const f=p.join(d,e.name);if(e.isDirectory())walk(f);else if(e.isFile()){const b=fs.readFileSync(f);hashes.push({bytes:b.length,sha256:crypto.createHash('sha256').update(b).digest('hex')});}}};
    walk(process.argv[2]);db.close();console.log(JSON.stringify({row,jobs,hashes}));`;
      const result = JSON.parse(
        execFileSync(
          process.execPath,
          ['-e', script, join(run.root, lane, 'source.db'), join(run.root, lane, 'files')],
          { encoding: 'utf8' },
        ),
      ) as { row: { body: string; normalized_body: string }; hashes: { bytes: number; sha256: string }[] };
      expect(result.row).toEqual({ body: 'Hello fixture.', normalized_body: 'Hello fixture.' });
      const expected = attachmentDigests(cases[0]!)[0]!;
      expect(result.hashes).toContainEqual({ bytes: expected.bytes, sha256: expected.sha256 });
    }
  } finally {
    removeRunDirectory(run);
  }
});
