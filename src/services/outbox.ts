// Run outbox (GDD 16.1): finished, jammed and abandoned runs wait here until uploaded.
// IndexedDB store `runs`, key `runId`; capped at 200 runs, oldest dropped first. Where
// IndexedDB is unavailable (some private modes) the outbox lives in memory for the session.
import type { RunRecord } from '../engine';
import { MAX_RUN_BYTES, runBytes } from './runRecord';

export const OUTBOX_CAP = 200;

export interface Outbox {
  /** Queues a run; the same runId twice keeps one entry. Oversized runs are dropped. */
  put(run: RunRecord): Promise<void>;
  /** Oldest first. */
  all(): Promise<RunRecord[]>;
  remove(runId: string): Promise<void>;
}

interface Entry { runId: string; addedAt: number; run: RunRecord; }

export class MemoryOutbox implements Outbox {
  private entries = new Map<string, Entry>();
  private seq = 0;

  async put(run: RunRecord) {
    if (runBytes(run) > MAX_RUN_BYTES) return;
    const prev = this.entries.get(run.runId);
    this.entries.set(run.runId, { runId: run.runId, addedAt: prev?.addedAt ?? ++this.seq, run });
    const extra = this.entries.size - OUTBOX_CAP;
    if (extra > 0) for (const e of this.sorted().slice(0, extra)) this.entries.delete(e.runId);
  }

  async all() {
    return this.sorted().map((e) => e.run);
  }

  async remove(runId: string) {
    this.entries.delete(runId);
  }

  private sorted() {
    return [...this.entries.values()].sort((a, b) => a.addedAt - b.addedAt);
  }
}

const DB_NAME = 'laundrydays';
const STORE = 'runs';

const done = <T>(req: IDBRequest<T>) =>
  new Promise<T>((resolve, reject) => {
    req.onsuccess = () => resolve(req.result);
    req.onerror = () => reject(req.error);
  });

const committed = (tx: IDBTransaction) =>
  new Promise<void>((resolve, reject) => {
    tx.oncomplete = () => resolve();
    tx.onerror = () => reject(tx.error);
    tx.onabort = () => reject(tx.error);
  });

export class IndexedDbOutbox implements Outbox {
  constructor(private db: IDBDatabase) {}

  static async open(factory: IDBFactory): Promise<IndexedDbOutbox> {
    const req = factory.open(DB_NAME, 1);
    req.onupgradeneeded = () => {
      const store = req.result.createObjectStore(STORE, { keyPath: 'runId' });
      store.createIndex('addedAt', 'addedAt');
    };
    return new IndexedDbOutbox(await done(req));
  }

  async put(run: RunRecord) {
    if (runBytes(run) > MAX_RUN_BYTES) return;
    const tx = this.db.transaction(STORE, 'readwrite');
    const store = tx.objectStore(STORE);
    const prev = await done(store.get(run.runId)) as Entry | undefined;
    store.put({ runId: run.runId, addedAt: prev?.addedAt ?? Date.now(), run } satisfies Entry);
    const count = await done(store.count());
    if (count > OUTBOX_CAP) {
      const oldest = await done(store.index('addedAt').getAllKeys(null, count - OUTBOX_CAP));
      for (const key of oldest) store.delete(key);
    }
    await committed(tx);
  }

  async all() {
    const tx = this.db.transaction(STORE, 'readonly');
    const entries = await done(tx.objectStore(STORE).index('addedAt').getAll()) as Entry[];
    return entries.map((e) => e.run);
  }

  async remove(runId: string) {
    const tx = this.db.transaction(STORE, 'readwrite');
    tx.objectStore(STORE).delete(runId);
    await committed(tx);
  }
}

/** The browser's IndexedDB outbox, or a memory one when IndexedDB cannot be opened. */
export async function openOutbox(): Promise<Outbox> {
  try {
    if (typeof indexedDB === 'undefined') return new MemoryOutbox();
    return await IndexedDbOutbox.open(indexedDB);
  } catch {
    return new MemoryOutbox();
  }
}
