// Debug mode (GDD 17): `?debug=1`, read from window.location.search before the hash route.
// Solve, unlock all levels, par override, wet bulk on the ring, live violations.
// Debug runs are never uploaded, so the Solve button cannot skew the playtest data.
// Debug text is developer-only and stays in English here rather than strings.en.json.
import { baseId, defOf, expandLevel, solutionLoads, type InstanceId, type LevelDef } from '../engine';
import { BAG_IDS, type LevelStore } from './levelStore';
import type { WinterStore } from './winterStore';

export function debugFromSearch(search: string): boolean {
  return new URLSearchParams(search).get('debug') === '1';
}

export const DEBUG = typeof window !== 'undefined' && debugFromSearch(window.location.search);

/** Every level opens, winter stage included. */
export function debugUnlocked(levels: LevelDef[], open: Set<string>): Set<string> {
  const all = new Set(open);
  for (const l of levels) all.add(l.id);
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

/**
 * Winter Solve (GDD 17): plays the par plan through the store, the same calls a player makes. For each
 * wash: fill the drum and bags, Start, open the washer, hang the rack items (shaking wrinkle-prone ones,
 * opening bags to take items out), open the previous dryer run, move the rest into the dryer, Start it.
 * Then Finish. Only before the first wash. Returns false when it cannot run.
 */
export function solveWinter(store: WinterStore): boolean {
  if (store.getState().phase === 'card') store.getState().dismissCard();
  const st = () => store.getState();
  const { level, sim } = st();
  if (st().phase !== 'playing' || sim.washes.length > 0) return false;

  for (const b of BAG_IDS) if (sim.bagLoc[b] === 'drum') st().moveBag(b, 'slot');
  for (const id of Object.keys(sim.where)) {
    if (sim.where[id] !== 'hamper') st().place(id, 'hamper');
  }

  const pool = new Map<string, InstanceId[]>();
  for (const id of expandLevel(level)) pool.set(baseId(id), [...(pool.get(baseId(id)) ?? []), id]);
  const take = (def: string) => pool.get(def)!.shift()!;
  const wrinkles = (id: InstanceId) => defOf(sim.defs, id).wrinkles;

  for (const wash of level.par.solution) {
    const loose = wash.items.map(take);
    const bags: [1 | 2, InstanceId[]][] = [];
    for (const contents of wash.bags) {
      const b = BAG_IDS.find((k) => k <= level.bags && sim.bagLoc[k] === 'slot' && sim.bagItems[k].length === 0);
      if (b === undefined) return false;
      const items = contents.map(take);
      for (const id of items) st().place(id, `bag:${b}`);
      st().moveBag(b, 'drum');
      bags.push([b, items]);
    }
    for (const id of loose) st().place(id, 'drum');
    if (!st().startWasher()) return false;
    st().unload('washer');

    const rack = [...(wash.rack ?? [])];
    const hang = (id: InstanceId) => {
      if (wrinkles(id)) st().shake(id);
      rack.splice(rack.indexOf(baseId(id)), 1);
      return st().place(id, 'rack');
    };
    // Decide per instance as we go: two tees of which one is hung must not both go to the rack.
    for (const id of loose) if (rack.includes(baseId(id)) && !hang(id)) return false;
    for (const [b, items] of bags) {
      if (!items.some((x) => rack.includes(baseId(x)))) continue;
      st().setOpenBag(b);
      for (const id of items) if (rack.includes(baseId(id)) && !hang(id)) return false;
      st().setOpenBag(null);
    }

    const toDryer = Object.keys(sim.where).filter((id) => sim.where[id] === 'washer');
    const dryerBags = BAG_IDS.filter((b) => sim.bagLoc[b] === 'washer' && sim.bagItems[b].length);
    if (toDryer.length + dryerBags.length) {
      if (sim.dryer.running) st().unload('dryer');
      for (const id of toDryer) if (!st().place(id, 'dryer')) return false;
      for (const b of dryerBags) if (!st().moveBag(b, 'dryer')) return false;
      if (!st().startDryer()) return false;
    }
  }
  st().finish();
  return st().phase === 'payoff';
}
