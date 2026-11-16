// The app's analytics instance (GDD 16): the IndexedDB outbox, consent from the save,
// and the Supabase uploader from build-time env vars (disabled when they are missing).
import { createAnalytics, type Analytics } from '../services/analytics';
import { openOutbox } from '../services/outbox';
import { postFromEnv } from '../services/upload';
import { progressStore } from './progressStore';

let app: Analytics | null = null;

export function analytics(): Analytics {
  app ??= createAnalytics(openOutbox(), () => progressStore().getState().save.consent, postFromEnv(import.meta.env));
  return app;
}

/** Flush on launch, whenever the browser comes back online, and when consent turns to yes. */
export function startAnalytics(): void {
  const a = analytics();
  void a.flush();
  window.addEventListener('online', () => void a.flush());
  progressStore().subscribe((s, prev) => {
    if (s.save.consent === 'yes' && prev.save.consent !== 'yes') void a.flush();
  });
}
