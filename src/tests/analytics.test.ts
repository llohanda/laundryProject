// Replay and analytics (GDD 15, 16, 21): recorded runs replay to their own result, the
// outbox dedupes and caps, the upload is idempotent (409 = success) and needs consent.
import { describe, expect, it } from 'vitest';
import { content } from '../content';
import { replay, solutionLoads, type LevelDef, type RunEvent, type RunRecord } from '../engine';
import { createAnalytics } from '../services/analytics';
import { MemoryOutbox, OUTBOX_CAP } from '../services/outbox';
import { abandonedRecord, finishedRecord, type RunMeta } from '../services/runRecord';
import { flushOutbox, postFromEnv, runRow, serialFlusher, supabasePost, type PostRun } from '../services/upload';
import { createLevelStore, type Payoff } from '../ui/levelStore';

const { itemsById: defs, config: cfg } = content;
const levelById = (id: string) => content.levels.find((l) => l.id === id)!;

const meta = (levelId: string, runId = 'run-1'): RunMeta => ({
  runId, playerId: 'player-1', levelId, startedAt: '2026-11-16T00:00:00.000Z', gameVersion: 'test',
});

/** Play the par solution through the level store, the way the UI does, and capture what onEnd sees. */
function playPar(level: LevelDef, stepMs = 700) {
  let now = 0;
  let ended: { payoff: Payoff; events: RunEvent[] } | null = null;
  const store = createLevelStore({ level, defs, cfg, clock: () => now, onEnd: (payoff, events) => { ended = { payoff, events }; } });
  for (const load of solutionLoads(level)) {
    for (const id of load.items) {
      now += stepMs;
      store.getState().place(id, 'drum');
    }
    for (const [k, contents] of load.bags.entries()) {
      const bag = ([1, 2] as const).filter((b) => store.getState().bags[b] === 'slot')[k]!;
      for (const id of contents) {
        now += stepMs;
        store.getState().place(id, `bag:${bag}`);
      }
      now += stepMs;
      store.getState().moveBag(bag, 'drum');
    }
    now += stepMs;
    store.getState().start();
    now += 1500;
    store.getState().finishWash(false);
  }
  return ended!;
}

const run = (runId: string): RunRecord => abandonedRecord(meta('1-1', runId), [{ t: 0, type: 'abandon' }], 0);

describe('run record', () => {
  it.each(content.levels.filter((l) => !l.flags.dryer).map((l) => l.id))('%s: a played par run replays to its recorded result', (id) => {
    const level = levelById(id);
    const { payoff, events } = playPar(level);
    const rec = finishedRecord(meta(id), events, payoff);
    expect(rec.result.outcome).toBe('finished');
    expect(rec.result.loads).toBe(level.par.solution.length);
    expect(rec.events.at(-1)).toEqual({ t: rec.result.timeMs, type: 'levelEnd', outcome: 'finished' });
    const again = replay(defs, level, rec, cfg);
    expect(again.stars).toBe(rec.result.stars);
    expect(again.totalTimeMs).toBe(rec.result.timeMs);
    expect(again.perLoad.flatMap((l) => l.violations.map((v) => [v.rule, v.severity]))).toEqual(rec.result.violations);
    // The record survives the JSON round trip the outbox and upload put it through.
    expect(replay(defs, level, JSON.parse(JSON.stringify(rec)), cfg).stars).toBe(rec.result.stars);
  });

  it('records violations as [rule, severity] pairs', () => {
    const level = levelById('1-1');
    let ended: { payoff: Payoff; events: RunEvent[] } | null = null;
    const store = createLevelStore({ level, defs, cfg, clock: () => 0, onEnd: (payoff, events) => { ended = { payoff, events }; } });
    for (const id of Object.keys(store.getState().where)) store.getState().place(id, 'drum');
    store.getState().start();
    store.getState().finishWash(false);
    const rec = finishedRecord(meta('1-1'), ended!.events, ended!.payoff);
    expect(rec.result.stars).toBe(0);
    expect(rec.result.violations.length).toBeGreaterThan(0);
    expect(rec.result.violations[0]).toEqual([expect.any(String), 'fatal']);
    expect(replay(defs, level, rec, cfg).stars).toBe(0);
  });

  it('an abandoned run ends with abandon, scores 0 stars, and keeps the timer value', () => {
    const level = levelById('1-1');
    let now = 0;
    let got: { events: RunEvent[]; loads: number } | null = null;
    const store = createLevelStore({ level, defs, cfg, clock: () => now, onAbandon: (events, loads) => { got = { events, loads }; } });
    now += 1000;
    store.getState().place('tee_white#1', 'drum');
    now += 2500;
    store.getState().abandon();
    const rec = abandonedRecord(meta('1-1'), got!.events, got!.loads);
    expect(rec.events.at(-1)).toEqual({ t: 2500, type: 'abandon' });
    expect(rec.result).toEqual({ outcome: 'abandon', stars: 0, timeMs: 2500, loads: 0, violations: [] });
  });
});

describe('outbox', () => {
  it('keeps one entry per runId, oldest first', async () => {
    const box = new MemoryOutbox();
    await box.put(run('a'));
    await box.put(run('b'));
    await box.put(run('a'));
    expect((await box.all()).map((r) => r.runId)).toEqual(['a', 'b']);
  });

  it(`holds at most ${OUTBOX_CAP} runs and drops the oldest`, async () => {
    const box = new MemoryOutbox();
    for (let i = 0; i < OUTBOX_CAP + 5; i++) await box.put(run(`r${i}`));
    const ids = (await box.all()).map((r) => r.runId);
    expect(ids).toHaveLength(OUTBOX_CAP);
    expect(ids[0]).toBe('r5');
    expect(ids.at(-1)).toBe(`r${OUTBOX_CAP + 4}`);
  });

  it('refuses a run over the 100 KB payload limit', async () => {
    const box = new MemoryOutbox();
    const big = run('big');
    big.events = Array.from({ length: 5000 }, (_, t) => ({ t, type: 'rulebook', open: t % 2 === 0 }) as RunEvent);
    await box.put(big);
    expect(await box.all()).toEqual([]);
  });
});

describe('upload', () => {
  const statuses = (...codes: (number | Error)[]) => {
    const sent: string[] = [];
    const post: PostRun = async (r) => {
      sent.push(r.runId);
      const c = codes.shift() ?? 201;
      if (c instanceof Error) throw c;
      return c;
    };
    return { post, sent };
  };
  const filled = async (...ids: string[]) => {
    const box = new MemoryOutbox();
    for (const id of ids) await box.put(run(id));
    return box;
  };
  const left = async (box: MemoryOutbox) => (await box.all()).map((r) => r.runId);

  it('201 and 409 both count as uploaded; a refused run stays queued', async () => {
    const box = await filled('a', 'b', 'c');
    const { post } = statuses(201, 409, 500);
    expect(await flushOutbox(box, 'yes', post)).toEqual({ sent: 2, failed: 1 });
    expect(await left(box)).toEqual(['c']);
  });

  it('a network error stops the flush and keeps every unsent run', async () => {
    const box = await filled('a', 'b');
    const { post, sent } = statuses(new TypeError('Failed to fetch'));
    await flushOutbox(box, 'yes', post);
    expect(sent).toEqual(['a']);
    expect(await left(box)).toEqual(['a', 'b']);
  });

  it('sends nothing without consent or without a configured backend', async () => {
    const box = await filled('a');
    const { post, sent } = statuses();
    await flushOutbox(box, 'unset', post);
    await flushOutbox(box, 'no', post);
    await flushOutbox(box, 'yes', null);
    expect(sent).toEqual([]);
    expect(await left(box)).toEqual(['a']);
  });

  it('a retry after a lost response uploads exactly once (409 on the second try)', async () => {
    const box = await filled('a');
    const server = new Set<string>();
    let dropResponse = true;
    const post: PostRun = async (r) => {
      const status = server.has(r.runId) ? 409 : 201;
      server.add(r.runId);
      if (dropResponse) { dropResponse = false; throw new TypeError('connection reset'); }
      return status;
    };
    await flushOutbox(box, 'yes', post);
    expect(await left(box)).toEqual(['a']);
    await flushOutbox(box, 'yes', post);
    expect(await left(box)).toEqual([]);
    expect([...server]).toEqual(['a']);
  });

  it('overlapping flushes never post the same run twice at once', async () => {
    const box = await filled('a', 'b');
    const sent: string[] = [];
    const post: PostRun = async (r) => { sent.push(r.runId); await new Promise((res) => setTimeout(res, 5)); return 201; };
    const flush = serialFlusher(() => flushOutbox(box, 'yes', post));
    await Promise.all([flush(), flush(), flush()]);
    expect(sent).toEqual(['a', 'b']);
  });

  it('queues runs whatever the consent and uploads once consent is yes', async () => {
    const box = new MemoryOutbox();
    let consent: 'unset' | 'yes' | 'no' = 'no';
    const { post, sent } = statuses();
    const a = createAnalytics(Promise.resolve(box), () => consent, post);
    await a.queue(run('a'));
    expect(sent).toEqual([]);
    expect(await left(box)).toEqual(['a']);
    consent = 'yes';
    await a.flush();
    expect(sent).toEqual(['a']);
    expect(await left(box)).toEqual([]);
  });

  it('posts the runs row to Supabase REST with the publishable key and return=minimal', async () => {
    const calls: { url: string; init: RequestInit }[] = [];
    const fakeFetch = (async (url: string, init: RequestInit) => {
      calls.push({ url, init });
      return new Response(null, { status: 201 });
    }) as unknown as typeof fetch;
    const rec = run('a');
    expect(await supabasePost('https://x.supabase.co/', 'sb_publishable_k', fakeFetch)(rec)).toBe(201);
    expect(calls[0]!.url).toBe('https://x.supabase.co/rest/v1/runs');
    expect(calls[0]!.init.method).toBe('POST');
    expect(calls[0]!.init.headers).toEqual({ apikey: 'sb_publishable_k', 'Content-Type': 'application/json', Prefer: 'return=minimal' });
    expect(JSON.parse(calls[0]!.init.body as string)).toEqual({
      id: 'a', player_id: 'player-1', game_version: 'test', level_id: '1-1',
      outcome: 'abandon', stars: 0, time_ms: 0, payload: rec,
    });
    expect(runRow(rec).payload).toBe(rec);
  });

  it('uploading is disabled when either env var is missing', () => {
    expect(postFromEnv({})).toBeNull();
    expect(postFromEnv({ VITE_SUPABASE_URL: 'https://x.supabase.co' })).toBeNull();
    expect(postFromEnv({ VITE_SUPABASE_URL: ' ', VITE_SUPABASE_ANON_KEY: 'k' })).toBeNull();
    expect(postFromEnv({ VITE_SUPABASE_URL: 'https://x.supabase.co', VITE_SUPABASE_ANON_KEY: 'k' })).not.toBeNull();
  });
});
