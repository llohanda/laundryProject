// Debug mode (GDD 17): `?debug=1`, read from window.location.search before the hash route.
// Solve, unlock all levels but the last, par override, wet bulk on the ring, live violations.
// Debug runs are never uploaded, so the Solve button cannot skew the playtest data.
// Debug text is developer-only and stays in English here rather than strings.en.json.
import { solutionLoads, type LevelDef } from '../engine';
import { BAG_IDS, type LevelStore } from './levelStore';

export function debugFromSearch(search: string): boolean {
  return new URLSearchParams(search).get('debug') === '1';
}

export const DEBUG = typeof window !== 'undefined' && debugFromSearch(window.location.search);

/**
 * Every level opens except the last one, which still unlocks the normal way (completing
 * the level before it), so the real unlock can be tested at the end of the path.
 */
export function debugUnlocked(levels: LevelDef[], open: Set<string>): Set<string> {
  const all = new Set(open);
  for (const l of levels.slice(0, -1)) all.add(l.id);
  return all;
}

// ---- par override (per level, kept in this browser only) ----

const PAR_KEY = 'freshlaundry.debug.par.v1';

export function readParOverrides(): Record<string, number> {
  try {
    const raw = window.localStorage.getItem(PAR_KEY);
    const parsed: unknown = raw ? JSON.parse(raw) : {};
    if (!parsed || typeof parsed !== 'object') return {};
    return Object.fromEntries(Object.entries(parsed).filter(([, v]) => Number.isInteger(v) && (v as number) > 0)) as Record<string, number>;
  } catch {
    return {};
  }
}

/** `null` clears the override for that level. */
export function writeParOverride(levelId: string, seconds: number | null): void {
  const all = readParOverrides();
  if (seconds === null) delete all[levelId];
  else all[levelId] = seconds;
  try {
    window.localStorage.setItem(PAR_KEY, JSON.stringify(all));
  } catch {
    // Storage unavailable: the override simply does not stick.
  }
}

/** The level with its par replaced; stars are scored against `par.seconds` (GDD 9.3). */
export function withPar(level: LevelDef, seconds: number | undefined): LevelDef {
  return seconds === undefined ? level : { ...level, par: { ...level.par, seconds } };
}

// ---- Solve ----

/**
 * Auto-plays the par solution through the store, the same calls a player's taps make:
 * clear the board, then for each load place the loose items, fill free bags and put them
 * in, Start, skip the spin. Only before the first wash (washed items cannot move).
 * Returns false when it cannot run.
 */
export function solve(store: LevelStore): boolean {
  if (store.getState().phase === 'card') store.getState().dismissCard();
  const s = store.getState();
  if (s.phase !== 'playing' || s.loads.length > 0) return false;
  const { level } = s;

  for (const b of BAG_IDS) if (s.bags[b] === 'drum') s.moveBag(b, 'slot');
  for (const [id, at] of Object.entries(store.getState().where)) {
    if (at !== 'hamper' && at !== 'washed') store.getState().place(id, 'hamper');
  }

  for (const load of solutionLoads(level)) {
    const st = store.getState();
    for (const id of load.items) st.place(id, 'drum');
    const free = BAG_IDS.filter((b) => b <= level.bags && store.getState().bags[b] === 'slot');
    for (const [k, contents] of load.bags.entries()) {
      const bag = free[k];
      if (bag === undefined) return false;
      for (const id of contents) store.getState().place(id, `bag:${bag}`);
      store.getState().moveBag(bag, 'drum');
    }
    store.getState().start();
    store.getState().finishWash(true);
  }
  return store.getState().phase === 'payoff';
}
