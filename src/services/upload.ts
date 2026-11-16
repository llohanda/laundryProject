// Run upload (GDD 16.1, 16.2): POST each queued run to Supabase, delete it only after
// success. HTTP 409 (duplicate runId) counts as success, so retries are idempotent.
// Nothing is sent unless the player said yes.
import type { RunRecord } from '../engine';
import type { Outbox } from './outbox';
import type { Consent } from './storage';

/** Returns the HTTP status; throws when the request did not get an answer (offline). */
export type PostRun = (run: RunRecord) => Promise<number>;

/** The `public.runs` row for a run (GDD 16.2). */
export function runRow(run: RunRecord) {
  return {
    id: run.runId,
    player_id: run.playerId,
    game_version: run.gameVersion,
    level_id: run.levelId,
    outcome: run.result.outcome,
    stars: run.result.stars,
    time_ms: run.result.timeMs,
    payload: run,
  };
}

/**
 * Supabase REST insert. The key is the project's publishable (anon) key, public by design;
 * row level security allows insert only. There is no select policy, so ask for no rows back.
 */
export function supabasePost(url: string, key: string, fetchFn: typeof fetch = fetch): PostRun {
  const endpoint = `${url.replace(/\/+$/, '')}/rest/v1/runs`;
  return async (run) => {
    const res = await fetchFn(endpoint, {
      method: 'POST',
      headers: { apikey: key, 'Content-Type': 'application/json', Prefer: 'return=minimal' },
      body: JSON.stringify(runRow(run)),
    });
    return res.status;
  };
}

/** The uploader from build-time env vars, or null (uploading disabled) when either is missing. */
export function postFromEnv(env: { VITE_SUPABASE_URL?: string; VITE_SUPABASE_ANON_KEY?: string }): PostRun | null {
  const url = env.VITE_SUPABASE_URL?.trim();
  const key = env.VITE_SUPABASE_ANON_KEY?.trim();
  return url && key ? supabasePost(url, key) : null;
}

export const uploaded = (status: number) => (status >= 200 && status < 300) || status === 409;

export interface FlushResult { sent: number; failed: number; }

/**
 * Upload every queued run, oldest first. A run that is refused (4xx/5xx other than 409)
 * stays queued for the next flush; a network error stops the flush, since the rest would
 * fail the same way.
 */
export async function flushOutbox(outbox: Outbox, consent: Consent, post: PostRun | null): Promise<FlushResult> {
  const result: FlushResult = { sent: 0, failed: 0 };
  if (consent !== 'yes' || !post) return result;
  for (const run of await outbox.all()) {
    let status: number;
    try {
      status = await post(run);
    } catch {
      result.failed++;
      break;
    }
    if (uploaded(status)) {
      await outbox.remove(run.runId);
      result.sent++;
    } else {
      result.failed++;
    }
  }
  return result;
}

/** Runs one flush at a time; a request during a flush runs once more after it, never in parallel. */
export function serialFlusher(flush: () => Promise<unknown>): () => Promise<void> {
  let running: Promise<void> | null = null;
  let again = false;
  const loop = async () => {
    do {
      again = false;
      try {
        await flush();
      } catch {
        // A storage failure must not break the game; the next trigger tries again.
      }
    } while (again);
    running = null;
  };
  return () => {
    if (running) {
      again = true;
      return running;
    }
    running = loop();
    return running;
  };
}
