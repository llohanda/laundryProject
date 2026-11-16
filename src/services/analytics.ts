// Analytics wiring (GDD 16.1): queue every run locally, upload when consent allows.
// Flushes on launch, on the window `online` event, after each queued run and when the
// player says yes. No Background Sync (Safari does not support it).
import type { RunRecord } from '../engine';
import type { Outbox } from './outbox';
import type { Consent } from './storage';
import { flushOutbox, serialFlusher, type PostRun } from './upload';

export interface Analytics {
  /** Records a run locally whatever the consent, then tries to upload. */
  queue(run: RunRecord): Promise<void>;
  flush(): Promise<void>;
}

export function createAnalytics(outbox: Promise<Outbox>, consent: () => Consent, post: PostRun | null): Analytics {
  const flush = serialFlusher(async () => flushOutbox(await outbox, consent(), post));
  return {
    async queue(run) {
      try {
        await (await outbox).put(run);
      } catch {
        // Losing one analytics run is better than interrupting play.
      }
      await flush();
    },
    flush,
  };
}
