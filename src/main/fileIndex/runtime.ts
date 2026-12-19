import { createHash } from 'node:crypto';
import type { Db } from '../../db';
import { getAddedKnowledgeFile } from '../../db/knowledge/knowledgeStorage';
import { ragModelState } from '../../db/rag/model';
import * as queue from '../../db/fileIndex/queue';
import type { FilePolicy } from '../../shared/web/fileIndex';
import type { AskBackendId } from '../../shared/web/askBackends';
import { askBackendKeyPresent, type RouterEnv } from '../../llm/askRoute';
import type { BackfillClient } from '../workers/backfill-client';
import { openSelectedSourceFile } from '../storage/sourceFileSafety';
import type { ResolvedSourceFile } from '../storage/sourceFileResolution';
import type { DomainHandlers } from '../ipc/registry';
import * as media from '../fileMedia';
import { analyze, checkRoute } from './provider';
import { policyForVendor, rememberSelection, suggestedModel } from './defaults';

interface Deps {
  db(): Db | undefined;
  backfill(): Pick<BackfillClient, 'knowledgeFiles'>;
  resolve(db: Db, id: string): Promise<ResolvedSourceFile | null>;
  vendor(): { backend: AskBackendId; model: string };
  keys(): RouterEnv;
  directory(): string;
  acquireText?(): Promise<unknown>;
  isolated?: boolean;
}
async function openFile(deps: Deps, db: Db, job: queue.Job) {
  if (job.attachment_id) {
    const file = await deps.resolve(db, job.attachment_id);
    if (file?.digest !== job.digest || file.accountId !== job.account_id || file.source !== job.source)
      throw Error('stale');
    return file;
  }
  const id = job.added_id!;
  const meta = getAddedKnowledgeFile(db, id);
  if (!meta || meta.digest !== job.digest) throw Error('stale');
  const result = await deps.backfill().knowledgeFiles({ action: 'verify', id });
  if (result.action !== 'verify' || !result.path) throw Error('stale');
  const path = result.path;
  const current = () => {
    const live = deps.db() === db && getAddedKnowledgeFile(db, id);
    return !!live && live.digest === meta.digest && live.inode === meta.inode && live.device === meta.device;
  };
  return {
    bytes: meta.bytes,
    current,
    open: async () => {
      const { identity, file } = await openSelectedSourceFile(path);
      if (
        current() &&
        identity.size === meta.bytes &&
        String(identity.device) === meta.device &&
        String(identity.inode) === meta.inode
      )
        return file;
      await file.close();
      throw Error('stale');
    },
  };
}
async function readBytes(file: Awaited<ReturnType<typeof openFile>>, job: queue.Job, signal: AbortSignal) {
  if (file.bytes <= 0 || file.bytes > (job.mime === 'application/pdf' ? 256 : 100) * 1024 * 1024 || !file.current())
    throw Error('limit');
  const handle = await file.open();
  try {
    const bytes = Buffer.alloc(file.bytes);
    let offset = 0;
    const hash = createHash('sha256');
    while (offset < bytes.length) {
      signal.throwIfAborted();
      const { bytesRead } = await handle.read(bytes, offset, Math.min(1024 * 1024, bytes.length - offset), offset);
      if (!bytesRead) throw Error('truncated');
      hash.update(bytes.subarray(offset, offset + bytesRead));
      offset += bytesRead;
    }
    if (hash.digest('hex') !== job.digest || !file.current()) throw Error('stale');
    return bytes;
  } finally {
    await handle.close();
  }
}

export function fileIndexRuntime(deps: Deps) {
  let running: AbortController | undefined, download: AbortController | undefined;
  let initialized: Db | undefined,
    message = '',
    checked = '',
    expires = 0,
    delayUntil = 0,
    month = -1,
    visual = false,
    stopped = false;
  let lastAvailable = false;
  function syncPolicy(db: Db) {
    const saved = queue.config(db);
    const policy = policyForVendor(saved?.policy, deps.vendor());
    if (policy !== saved?.policy) queue.configure(db, policy, {}, media.VISION_RECIPE);
    return policy;
  }
  function startVision() {
    if (download) return;
    download = new AbortController();
    const signal = download.signal;
    void media
      .downloadVision(signal)
      .catch(() => {
        message = signal.aborted ? 'Download canceled.' : 'Could not verify the Vision download.';
      })
      .finally(() => {
        download = undefined;
      });
  }
  function prepareModels(db: Db, policy: FilePolicy) {
    if (deps.isolated || !deps.acquireText || !queue.hasFileWork(db)) return policy;
    const state = ragModelState(db);
    // A previously active model that the user disabled has advanced beyond the initial generation (1).
    if (!state.enabled && state.generation > 1) return policy;
    const text = !policy.attemptedText && !state.enabled;
    const vision = !policy.attemptedVision && !media.visionInstalled();
    if (!text && !vision) return policy;
    const next = { ...policy, attemptedText: true, attemptedVision: true };
    queue.configure(db, next, {}, media.VISION_RECIPE);
    if (text)
      void deps.acquireText().catch(() => {
        message = 'Nomic text setup failed. Retry in Semantic search.';
      });
    if (vision) startVision();
    return next;
  }
  function init() {
    const db = deps.db();
    if (!db?.open) throw Error('Unavailable');
    if (initialized !== db) {
      media.setVisionDirectory(deps.directory());
      queue.recover(db);
      const saved = queue.config(db);
      if (saved && saved.recipe !== media.VISION_RECIPE) queue.configure(db, saved.policy, {}, media.VISION_RECIPE);
      initialized = db;
      visual = false;
    }
    return db;
  }
  async function processPage(db: Db, policy: FilePolicy, job: queue.Job, signal: AbortSignal) {
    const file = await openFile(deps, db, job);
    function assertCurrent() {
      signal.throwIfAborted();
      if (deps.db() !== db || !db.open) throw Error('stale');
      const current = queue.config(db)?.policy;
      if (
        !file.current() ||
        !queue.currentJob(db, job) ||
        !current ||
        current.paused ||
        current.vendor !== policy.vendor ||
        current.model !== policy.model
      )
        throw Error('stale');
      return current;
    }
    assertCurrent();
    const cached = queue.cachedPage(db, job);
    const needVisual = visual && !cached?.vector;
    const uncertain = cached?.status === 'Analysis unavailable. Retry may incur charges.';
    const needCloud = !!policy.vendor && !cached?.description && !uncertain;
    if (cached && !needVisual && !needCloud && cached.status === 'ready') {
      queue.savePage(db, job, cached);
      return;
    }
    const bytes = await readBytes(file, job, signal);
    const { nativeText, jpeg, pageCount } = await media
      .preparePage(bytes, job.mime, job.next_page, signal)
      .catch((error: unknown) => {
        if (job.mime !== 'application/pdf' || job.next_page === 1) throw error;
        return { nativeText: '', jpeg: new Uint8Array(), pageCount: job.page_count };
      });
    assertCurrent();
    if (!jpeg.length) {
      queue.savePage(db, job, {
        nativeText,
        ocr: '',
        description: '',
        model: '',
        status: 'Page unavailable',
        pageCount,
        vector: null,
      });
      return;
    }
    assertCurrent();
    let ocr = cached?.ocr ?? '',
      description = cached?.description ?? '',
      model = cached?.model ?? 'Native text',
      status = uncertain ? cached.status : 'ready';
    let vector = cached?.vector ?? null;
    if (needCloud && !lastAvailable) {
      status = 'Waiting for provider';
    } else if (needCloud) {
      const { backend } = deps.vendor();
      const route = { vendor: backend, model: policy.model, env: deps.keys() };
      const local = backend === 'ollama';
      const identity = backend + '/' + policy.model;
      try {
        if (backend !== policy.vendor) throw Error('vendor');
        if (checked !== identity || expires < Date.now()) {
          await checkRoute(route, AbortSignal.any([signal, AbortSignal.timeout(15000)]));
          checked = identity;
          expires = Date.now() + 300000;
        }
        const current = assertCurrent();
        if (deps.vendor().backend !== backend || (!local && !askBackendKeyPresent(backend, deps.keys())))
          throw Error('vendor');
        if (!local && !queue.beginSend(db, job, current.allowance, new Date())) {
          status = 'Monthly request limit reached';
        } else {
          const output = await analyze(route, jpeg, AbortSignal.any([signal, AbortSignal.timeout(90000)]));
          assertCurrent();
          if (deps.vendor().backend !== backend) throw Error('vendor');
          ocr = output.ocr;
          description = output.description;
          model = identity;
        }
      } catch (error) {
        assertCurrent();
        status = 'Analysis unavailable. Retry may incur charges.';
        delayUntil = Date.now() + (error instanceof Error && error.message === 'rate-limited' ? 60000 : 5000);
      }
    }
    if (!ocr && nativeText.trim().length < 50) {
      try {
        ocr = await media.localOcr(jpeg, signal);
        model = (description ? model + ' + ' : '') + 'Tesseract (English)';
      } catch {
        if (status === 'ready') status = 'Local OCR unavailable';
      }
    }
    assertCurrent();
    if (needVisual && ragModelState(db).enabled) {
      try {
        vector = await media.embedImage(jpeg, signal);
      } catch {
        if (status === 'ready') status = 'Visual embedding unavailable';
      }
    }
    assertCurrent();
    if (pageCount > 100 && job.next_page === 100) status = 'Only the first 100 pages are indexed';
    if (status !== 'ready') message = status;
    queue.savePage(db, job, {
      nativeText,
      ocr,
      description,
      model,
      status,
      pageCount,
      vector,
      recipe: media.VISION_RECIPE,
    });
  }
  async function tick() {
    if (stopped || running || !deps.db()?.open || Date.now() < delayUntil) return;
    const db = init();
    let policy = syncPolicy(db);
    if (policy.paused) return;
    policy = prepareModels(db, policy);
    const { backend } = deps.vendor();
    const available =
      !deps.isolated &&
      !!policy.vendor &&
      !!policy.model &&
      (backend === 'ollama' || askBackendKeyPresent(backend, deps.keys()));
    if (available && !lastAvailable) queue.resumeProvider(db);
    lastAvailable = available;
    const today = new Date();
    const period = today.getFullYear() * 12 + today.getMonth();
    if (month !== period) {
      if (policy.allowance === null || queue.usage(db, today) < policy.allowance) queue.resumeBudget(db);
      month = period;
    }
    const enabled = !!ragModelState(db).enabled && media.visionInstalled();
    if (enabled && !visual) queue.scheduleVisuals(db);
    visual = enabled;
    const job = queue.claimPage(db);
    if (!job) return;
    running = new AbortController();
    const signal = AbortSignal.any([running.signal, AbortSignal.timeout(180000)]);
    try {
      await processPage(db, policy, job, signal);
    } catch {
      if (deps.db() === db && db.open) queue.interrupt(db, job, running.signal.aborted);
    } finally {
      running = undefined;
    }
  }
  const timer = setInterval(() => {
    void tick().catch(() => {
      message = 'File processing is temporarily unavailable.';
    });
  }, 1500);
  timer.unref();
  const handlers = {
    fileIndexStatus: () => {
      const db = init();
      const { backend: vendor, model } = deps.vendor();
      const policy = policyForVendor(queue.config(db)?.policy, { backend: vendor, model });
      return {
        ...queue.indexCounts(db),
        coverage: queue.coverageBySource(db, policy),
        suggested: policy.models?.[vendor] ?? suggestedModel({ backend: vendor, model }),
        defaultModel: suggestedModel({ backend: vendor, model }),
        policy,
        vendor,
        available: vendor === 'ollama' || askBackendKeyPresent(vendor, deps.keys()),
        vision: media.visionInstalled(),
        semantic: !!ragModelState(db).enabled,
        downloading: !!download,
        used: queue.usage(db, new Date()),
        message,
      };
    },
    configureFileIndex: async (_e, change) => {
      const db = init();
      const previous = syncPolicy(db);
      const persist = (next: FilePolicy) => {
        queue.configure(db, next, {}, media.VISION_RECIPE);
        if (next.allowance === null || queue.usage(db, new Date()) < next.allowance) queue.resumeBudget(db);
      };
      let policy: FilePolicy;
      if ('change' in change) {
        if (change.change === 'account') {
          persist(queue.accountPolicy(db, previous, change));
          return;
        }
        if (change.change === 'search') {
          persist({ ...previous, allowance: change.allowance });
          return;
        }
        if (change.vendor !== deps.vendor().backend || (change.enabled && !change.model))
          throw Error('Review the selected vendor.');
        policy = {
          ...previous,
          vendor: change.enabled ? change.vendor : null,
          model: change.enabled ? change.model : '',
        };
      } else policy = change;
      if (policy.vendor && (previous.vendor !== policy.vendor || previous.model !== policy.model)) {
        const { backend } = deps.vendor();
        if (policy.vendor !== backend) throw Error('Review the selected vendor.');
        await checkRoute({ vendor: backend, model: policy.model, env: deps.keys() }, AbortSignal.timeout(15000)).catch(
          () => {
            throw Error('Confirm image input support and the provider key.');
          },
        );
        if (
          deps.db() !== db ||
          backend !== deps.vendor().backend ||
          JSON.stringify(previous) !== JSON.stringify(queue.config(db)?.policy)
        )
          throw Error('Review the selected vendor.');
      }
      running?.abort();
      message = '';
      checked = '';
      persist(rememberSelection(previous, policy));
    },
    fileIndexAction: (_e, action) => {
      const db = init(),
        policy = syncPolicy(db);
      if (action === 'pause' || action === 'resume') {
        if (action === 'pause') running?.abort();
        queue.configure(db, { ...policy, paused: action === 'pause' }, {}, media.VISION_RECIPE);
      }
      if (action === 'retry') {
        queue.retryFiles(db);
        message = '';
        delayUntil = 0;
      }
      if (action === 'cancel') download?.abort();
      if (action === 'download' && !download) {
        message = '';
        startVision();
      }
    },
  } satisfies DomainHandlers;
  return {
    handlers,
    commitVision(vendor: AskBackendId, vision: { enabled: boolean; model: string }) {
      const db = init(),
        previous = syncPolicy(db);
      if (deps.vendor().backend !== vendor) throw Error('stale');
      const next = rememberSelection(previous, {
        ...previous,
        vendor: vision.enabled ? vendor : null,
        model: vision.enabled ? vision.model : '',
      });
      queue.configure(db, next, {}, media.VISION_RECIPE);
      running?.abort();
      checked = '';
      message = '';
    },
    tick,
    stop() {
      stopped = true;
      clearInterval(timer);
      download?.abort();
      running?.abort();
    },
  };
}
