import { allowedByAttention, fileAttentionParams } from './attention';
import { randomUUID } from 'node:crypto';
import type { Db } from '../index';
import { knowledgeAttachmentSourceSql } from '../source/sourceAttachments';
import { sourceEligibleSql } from '../source/sourceRetrieval';
import { FILE_SOURCES, type FilePolicy } from '../../shared/web/fileIndex';
import { split } from '../rag/chunker';
import { vecBlob } from '../rag/schema';

export interface Job {
  id: string;
  revision: string;
  source: import('../../shared/web/fileIndex').FileSourceKind;
  account_id: string | null;
  record_id: string | null;
  attachment_id: string | null;
  added_id: string | null;
  digest: string;
  title: string;
  mime: string;
  next_page: number;
  page_count: number;
  stamp: number | null;
  attempt: string;
  generation: number | null;
}
export interface PageData {
  nativeText: string;
  ocr: string;
  description: string;
  model: string;
  status: string;
  pageCount: number;
  vector: number[] | null;
  recipe?: string;
}
export type Windows = Record<string, number>;
// Both the immediate purge and subsequent sweeps must respect account exceptions.
const included = `coalesce((SELECT json_extract(a.value,'$.enabled') FROM json_each(@accounts) a
 WHERE json_extract(a.value,'$.accountId')=f.account_id AND json_extract(a.value,'$.source')=f.source),
 f.source NOT IN (SELECT value FROM json_each(@excluded)))`;
function scopeParams(policy: Pick<FilePolicy, 'excluded' | 'accounts'>) {
  return { accounts: JSON.stringify(policy.accounts ?? []), excluded: JSON.stringify(policy.excluded) };
}
export function accountPolicy(
  db: Db,
  policy: FilePolicy,
  choice: NonNullable<FilePolicy['accounts']>[number],
): FilePolicy {
  const { source, accountId, enabled } = choice;
  if (source === 'added' || !db.prepare('SELECT 1 FROM source_accounts WHERE source=? AND id=?').get(source, accountId))
    throw Error('Unknown file account.');
  const accounts = (policy.accounts ?? []).filter((a) => a.source !== source || a.accountId !== accountId);
  if (enabled === policy.excluded.includes(source)) accounts.push({ source, accountId, enabled });
  return { ...policy, accounts };
}
export function discoverFiles(db: Db, excluded: readonly string[], windows: Windows) {
  // Read the Knowledge owners on the retrieval worker. Never enumerate a directory.
  const sources = FILE_SOURCES;
  const arms = sources.map((source) => {
    if (source === 'added')
      return `SELECT 'added:'||id id, digest revision,'added' source,NULL account_id,NULL record_id,NULL attachment_id,id added_id,
 NULL record_revision,NULL generation,digest,name title,lower(coalesce(mime,'')) mime,added_at stamp FROM knowledge_added_files WHERE state='ready'`;
    const sql = knowledgeAttachmentSourceSql(source, true);
    return `SELECT 'file:'||source||':'||attachmentId id,rr||':'||contentDigest revision,source,accountId account_id,itemId record_id,attachmentId attachment_id,NULL added_id,rr record_revision,gen generation,contentDigest digest,title,lower(coalesce(mime,'')) mime,timestamp stamp
 FROM (${sql} AND r.state='live' AND c.enabled=1 AND c.phase='idle' AND s.fingerprint=a.fingerprint
 AND ${sourceEligibleSql('r', 'c', 'retrieval', db)} ${source === 'whatsapp' ? "AND a.media_type IN ('image','document')" : ''})
 WHERE availability='local' AND contentDigest IS NOT NULL`;
  });
  db.transaction(() => {
    const saved = config(db);
    if (saved && JSON.stringify(saved.policy.excluded) !== JSON.stringify(excluded)) return;
    db.exec(
      'CREATE TEMP TABLE IF NOT EXISTS file_candidates AS SELECT id,revision,source,account_id,record_id,attachment_id,added_id,record_revision,generation,digest,title,mime,stamp FROM file_index_files WHERE 0; DELETE FROM file_candidates',
    );
    if (arms.length)
      db.prepare(
        `INSERT INTO file_candidates SELECT * FROM (${arms.join(' UNION ALL ')}) f WHERE ${included} AND ${allowedByAttention(db)} AND
 (mime IN ('image/png','image/jpeg','image/webp','image/gif','image/tiff','application/pdf') OR lower(title) GLOB '*.pdf' OR lower(title) GLOB '*.jpg' OR lower(title) GLOB '*.jpeg' OR lower(title) GLOB '*.png' OR lower(title) GLOB '*.webp' OR lower(title) GLOB '*.gif' OR lower(title) GLOB '*.tif' OR lower(title) GLOB '*.tiff')
 AND (account_id IS NULL OR NOT EXISTS (SELECT 1 FROM json_each(?) w WHERE w.key=f.account_id AND (f.stamp IS NULL OR f.stamp<w.value)))`,
      ).run(
        {
          ...fileAttentionParams(db),
          ...scopeParams(saved?.policy ?? { excluded: FILE_SOURCES.filter((s) => excluded.includes(s)) }),
        },
        JSON.stringify(windows),
      );
    db.exec(`CREATE UNIQUE INDEX IF NOT EXISTS temp.file_candidate_id ON file_candidates(id);
 DELETE FROM file_index_files AS f WHERE NOT EXISTS (SELECT 1 FROM file_candidates c WHERE c.id=f.id AND c.revision=f.revision AND c.generation IS f.generation);
 INSERT OR IGNORE INTO file_index_files(id,revision,source,account_id,record_id,attachment_id,added_id,record_revision,generation,digest,title,mime,stamp)
 SELECT * FROM file_candidates;
 UPDATE file_index_files SET mime=CASE WHEN lower(title) LIKE '%.pdf' THEN 'application/pdf' WHEN lower(title) LIKE '%.png' THEN 'image/png' WHEN lower(title) LIKE '%.gif' THEN 'image/gif' WHEN lower(title) LIKE '%.tif' OR lower(title) LIKE '%.tiff' THEN 'image/tiff' WHEN lower(title) LIKE '%.webp' THEN 'image/webp' ELSE 'image/jpeg' END WHERE mime NOT IN ('image/png','image/jpeg','image/webp','image/gif','image/tiff','application/pdf');
 DELETE FROM file_candidates;`);
  })();
}
export function configure(db: Db, policy: FilePolicy, windows: Windows, recipe: string) {
  db.transaction(() => {
    const prev = config(db);
    db.prepare('INSERT OR REPLACE INTO file_index_config VALUES (1,?,?,?)').run(
      JSON.stringify(policy),
      JSON.stringify(windows),
      recipe,
    );
    db.prepare(
      `DELETE FROM file_index_files AS f WHERE NOT (${included}) OR EXISTS(SELECT 1 FROM json_each(?) w WHERE w.key=f.account_id AND (f.stamp IS NULL OR f.stamp<w.value))`,
    ).run(scopeParams(policy), JSON.stringify(windows));
    if (prev?.recipe !== recipe) {
      db.exec('UPDATE file_index_pages SET vision=NULL,vision_recipe=NULL WHERE vision IS NOT NULL');
      scheduleVisuals(db);
    }
    if (prev?.policy.vendor !== policy.vendor && policy.vendor)
      db.exec(
        "UPDATE file_index_files SET state='pending',next_page=1 WHERE state='done' AND EXISTS(SELECT 1 FROM file_index_pages WHERE file_id=file_index_files.id AND description='')",
      );
  })();
}
export function config(db: Db) {
  const c = db.prepare('SELECT * FROM file_index_config').get() as
    { policy: string; windows: string; recipe: string } | undefined;
  return c
    ? { policy: JSON.parse(c.policy) as FilePolicy, windows: JSON.parse(c.windows) as Windows, recipe: c.recipe }
    : null;
}
export function claimPage(db: Db): Job | undefined {
  if (!db.prepare("SELECT 1 FROM file_index_files WHERE state='pending' LIMIT 1").get()) return;
  return db
    .prepare(
      `UPDATE file_index_files SET state='running',attempt=?,updated=?,reason=NULL
 WHERE id=(SELECT f.id FROM file_index_files f WHERE state='pending' AND ${allowedByAttention(db)} AND (added_id IS NOT NULL OR EXISTS(SELECT 1 FROM source_records r JOIN source_connections sc ON sc.account_id=r.account_id WHERE r.id=f.record_id AND r.revision=f.record_revision AND sc.enabled=1 AND sc.phase='idle' AND sc.generation=f.generation AND r.state='live' AND ${sourceEligibleSql('r', 'sc', 'retrieval', db)})) ORDER BY stamp DESC,id LIMIT 1)
 RETURNING *`,
    )
    .get(fileAttentionParams(db), randomUUID(), Date.now()) as Job | undefined;
}
export function currentJob(db: Db, job: Job) {
  const lower = job.account_id ? importBounds(db)[job.account_id] : undefined;
  if (lower !== undefined && (job.stamp === null || job.stamp < lower)) return false;
  return !!db
    .prepare(
      `SELECT 1 FROM file_index_files f WHERE id=? AND revision=? AND attempt=? AND state IN ('running','sending') AND ${allowedByAttention(db, job.source)} AND
 (EXISTS(SELECT 1 FROM knowledge_added_files k WHERE k.id=f.added_id AND k.state='ready' AND k.digest=f.digest)
 OR EXISTS(SELECT 1 FROM source_records r JOIN source_connections sc ON sc.account_id=r.account_id WHERE r.id=f.record_id AND r.revision=f.record_revision AND sc.enabled=1 AND sc.phase='idle' AND sc.generation=f.generation AND r.state='live' AND ${sourceEligibleSql('r', 'sc', 'retrieval', db)}))`,
    )
    .get(fileAttentionParams(db), job.id, job.revision, job.attempt);
}
export function savePage(db: Db, job: Job, data: PageData): boolean {
  return db
    .transaction(() => {
      if (!currentJob(db, job)) return false;
      const { id, next_page: page } = job;
      const info = db
        .prepare(
          `INSERT OR REPLACE INTO file_index_pages(file_id,page,native,ocr,description,model,status,indexed_at,vision,vision_recipe) VALUES(?,?,?,?,?,?,?,?,?,?)`,
        )
        .run(
          id,
          page,
          data.nativeText,
          data.ocr,
          data.description,
          data.model,
          data.status,
          Date.now(),
          data.vector ? vecBlob(new Float32Array(data.vector)) : null,
          data.recipe ?? null,
        );
      const insert = db.prepare('INSERT INTO file_index_chunks(page_id,field,text) VALUES(?,?,?)');
      for (const field of ['nativeText', 'ocr', 'description'] as const)
        for (const text of split(data[field])) if (text.trim()) insert.run(info.lastInsertRowid, field, text);
      db.prepare('UPDATE file_index_files SET page_count=?,next_page=?,state=?,attempt=NULL,updated=? WHERE id=?').run(
        data.pageCount,
        page + 1,
        page >= Math.min(data.pageCount, 100) ? 'done' : 'pending',
        Date.now(),
        id,
      );
      return true;
    })
    .immediate();
}
export function stage(db: Db, job: Job, state: string, reason: string | null = null) {
  return (
    db
      .prepare('UPDATE file_index_files SET state=?,reason=?,updated=? WHERE id=? AND attempt=?')
      .run(state, reason, Date.now(), job.id, job.attempt).changes > 0
  );
}
export function recover(db: Db) {
  db.exec(
    "UPDATE file_index_files SET state='pending' WHERE state='running'; UPDATE file_index_files SET state='failed',reason='Delivery uncertain. Retry may incur charges.' WHERE state='sending'",
  );
}
export function retryFiles(db: Db) {
  db.exec(
    "UPDATE file_index_pages SET status='Retry requested' WHERE status='Analysis unavailable. Retry may incur charges.'",
  );
  db.exec("UPDATE file_index_files SET state='pending',reason=NULL WHERE state IN ('failed','blocked')");
  db.exec(
    "UPDATE file_index_files SET state='pending',next_page=1 WHERE state='done' AND EXISTS(SELECT 1 FROM file_index_pages p WHERE p.file_id=file_index_files.id AND p.status<>'ready')",
  );
}
export function resumeBudget(db: Db) {
  db.exec(
    "UPDATE file_index_files SET state='pending',next_page=1 WHERE state='done' AND EXISTS(SELECT 1 FROM file_index_pages p WHERE p.file_id=file_index_files.id AND p.status='Monthly request limit reached')",
  );
}
export function interrupt(db: Db, job: Job, canceled: boolean) {
  db.prepare(
    `UPDATE file_index_files SET state=CASE WHEN state='sending' THEN 'failed' ELSE ? END,
 reason=CASE WHEN state='sending' THEN 'Delivery uncertain. Retry may incur charges.' ELSE ? END WHERE id=? AND attempt=?`,
  ).run(canceled ? 'pending' : 'failed', canceled ? null : 'File could not be prepared.', job.id, job.attempt);
}
function month(now: Date) {
  return now.getFullYear() + '-' + (now.getMonth() + 1);
}
export function importBounds(db: Db): Windows {
  const tables = [
    'gmail_cutover_state',
    'apple_mail_cutover_state',
    'imessage_cutover_state',
    'outlook_mail_account_state',
    'slack_accounts',
    'whatsapp_account_coverage',
  ];
  const rows = db
    .prepare(
      tables
        .map((t) => 'SELECT account_id,lower_bound FROM ' + t + ' WHERE lower_bound IS NOT NULL')
        .join(' UNION ALL '),
    )
    .all() as { account_id: string; lower_bound: number }[];
  return Object.fromEntries(rows.map((r) => [r.account_id, r.lower_bound]));
}
export function scheduleVisuals(db: Db) {
  db.exec(
    "UPDATE file_index_files SET state='pending',next_page=1 WHERE state='done' AND EXISTS (SELECT 1 FROM file_index_pages p WHERE p.file_id=file_index_files.id AND vision IS NULL)",
  );
}
export function cachedPage(db: Db, job: Job) {
  const row = db
    .prepare(
      `SELECT p.native nativeText,p.description,p.ocr,p.model,p.status,p.vision,p.vision_recipe recipe,f.page_count pageCount
 FROM file_index_files f JOIN file_index_pages p ON f.id=p.file_id
 WHERE f.source=? AND f.account_id IS ? AND f.digest=? AND p.page=?
 ORDER BY (p.description<>'') DESC,(p.vision IS NOT NULL) DESC,p.indexed_at DESC LIMIT 1`,
    )
    .get(job.source, job.account_id, job.digest, job.next_page) as
    (Omit<PageData, 'vector'> & { vision: Buffer | null }) | undefined;
  if (!row) return;
  const { vision, ...fields } = row;
  return { ...fields, vector: vision ? Array.from(new Float32Array(Uint8Array.from(vision).buffer)) : null };
}
export function beginSend(db: Db, job: Job, limit: number | null, now: Date) {
  return db
    .transaction(() => currentJob(db, job) && reserveAnalysis(db, limit, now) && stage(db, job, 'sending'))
    .immediate();
}
export function usage(db: Db, now: Date) {
  return (
    (
      db.prepare('SELECT requests FROM file_index_usage WHERE month=?').get(month(now)) as
        { requests: number } | undefined
    )?.requests ?? 0
  );
}
export function reserveAnalysis(db: Db, limit: number | null, now: Date) {
  if (limit !== null && limit <= 0) return false;
  return (
    db
      .prepare(
        `INSERT INTO file_index_usage VALUES(?,1) ON CONFLICT(month) DO UPDATE SET requests=requests+1 WHERE requests<?`,
      )
      .run(month(now), limit ?? Number.MAX_SAFE_INTEGER).changes === 1
  );
}
export function indexCounts(db: Db) {
  return db
    .prepare(
      `SELECT count(*) files,coalesce(sum(page_count),0) pages,coalesce(sum(min(page_count,next_page-1)),0) completed,
 coalesce(sum(state IN ('blocked','failed') OR EXISTS(SELECT 1 FROM file_index_pages p WHERE p.file_id=file_index_files.id AND p.status<>'ready')),0) failed FROM file_index_files`,
    )
    .get() as { files: number; pages: number; completed: number; failed: number };
}
export function hasFileWork(db: Db) {
  return !!db.prepare('SELECT 1 FROM file_index_files LIMIT 1').get();
}
export function coverageBySource(db: Db, policy = config(db)?.policy) {
  const route = policy?.vendor ? policy.vendor + '/' + policy.model : null;
  return db
    .prepare(
      `WITH progress AS (
 SELECT f.source,f.stamp,
   count(p.id)=f.page_count AND min(p.status='ready')=1 complete,
   count(p.id)=f.page_count AND min(p.status NOT IN ('Page unavailable','Local OCR unavailable'))=1 local,
   count(p.id)=f.page_count AND min(p.description<>'' AND (p.model=@route OR p.model=@route||' + Tesseract (English)'))=1 provider
 FROM file_index_files f LEFT JOIN file_index_pages p ON p.file_id=f.id GROUP BY f.id)
 SELECT source,count(*) files,sum(complete) complete,sum(local) local,coalesce(sum(provider),0) provider,
 min(stamp) FILTER (WHERE local) oldestLocal,
 min(stamp) FILTER (WHERE complete) oldest,min(stamp) FILTER (WHERE provider) oldestProvider,
 max(stamp) FILTER (WHERE NOT complete) newestGap FROM progress GROUP BY source ORDER BY source`,
    )
    .all({ route }) as import('../../shared/web/fileIndex').FileSourceCoverage[];
}
export function resumeProvider(db: Db) {
  db.exec(`UPDATE file_index_files SET state='pending',next_page=1 WHERE state='done'
 AND EXISTS (SELECT 1 FROM file_index_pages p WHERE p.file_id=file_index_files.id AND p.status='Waiting for provider')`);
}
