// Replay recording (GDD 15): one RunRecord per attempt, built from the level store's events
// at level end or abandonment. `replay()` recomputes `result` from `events` exactly.
import type { RuleId, RunEvent, RunRecord, RunResult, Severity, Violation } from '../engine';

export interface RunMeta {
  runId: string;
  playerId: string;
  levelId: string;
  startedAt: string;
  gameVersion: string;
}

/**
 * A finished or jammed run, scored by the engine. Winter runs pass every violation (washes, dryer
 * runs and the rack); otherwise they are read from the washes.
 */
export function finishedRecord(meta: RunMeta, events: RunEvent[], run: RunResult, all?: Violation[]): RunRecord {
  return {
    schema: 1,
    ...meta,
    events: [...events],
    result: {
      outcome: run.outcome,
      stars: run.stars,
      timeMs: run.totalTimeMs,
      loads: run.perLoad.length,
      violations: (all ?? run.perLoad.flatMap((l) => l.violations)).map((v): [RuleId, Severity] => [v.rule, v.severity]),
    },
  };
}

/** An abandoned run has no levelEnd; it ends with `abandon`, scores 0 stars, and its time is the timer at abandonment. */
export function abandonedRecord(meta: RunMeta, events: RunEvent[], loads: number): RunRecord {
  const last = events[events.length - 1];
  return {
    schema: 1,
    ...meta,
    events: [...events],
    result: { outcome: 'abandon', stars: 0, timeMs: last?.t ?? 0, loads, violations: [] },
  };
}

/** The payload limit (GDD 15): about 100 KB, also enforced by the database. */
export const MAX_RUN_BYTES = 100 * 1024;

export function runBytes(run: RunRecord): number {
  return new TextEncoder().encode(JSON.stringify(run)).length;
}
