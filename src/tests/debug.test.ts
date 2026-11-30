// Debug mode (GDD 17): the flag, unlock-all-but-last, par override, and Solve.
import { describe, expect, it } from 'vitest';
import { content } from '../content';
import { replay, type RunEvent } from '../engine';
import { finishedRecord } from '../services/runRecord';
import { freshSave } from '../services/storage';
import { debugFromSearch, debugUnlocked, solve, withPar } from '../ui/debug';
import { createLevelStore, type Payoff } from '../ui/levelStore';
import { applyRun, unlockedLevels } from '../ui/progressStore';

const { itemsById: defs, config: cfg, levels } = content;
const levelById = (id: string) => levels.find((l) => l.id === id)!;
const last = levels.at(-1)!;

function setup(id: string, card: string | null = null) {
  let now = 0;
  let ended: { payoff: Payoff; events: RunEvent[] } | null = null;
  const level = levelById(id);
  const store = createLevelStore({
    level, defs, cfg, card, clock: () => now,
    onEnd: (payoff, events) => { ended = { payoff, events }; },
  });
  return { level, store, advance: (ms: number) => { now += ms; }, ended: () => ended };
}

describe('debug flag', () => {
  it('is on only for debug=1 in the query string', () => {
    expect(debugFromSearch('?debug=1')).toBe(true);
    expect(debugFromSearch('?x=2&debug=1')).toBe(true);
    expect(debugFromSearch('')).toBe(false);
    expect(debugFromSearch('?debug=0')).toBe(false);
    expect(debugFromSearch('?debug')).toBe(false);
  });
});

describe('debug unlocks', () => {
  it('opens every level except the last one', () => {
    const open = debugUnlocked(levels, unlockedLevels(levels, freshSave('p')));
    expect(open.size).toBe(levels.length - 1);
    expect(open.has(last.id)).toBe(false);
    expect(open.has(levels[0]!.id)).toBe(true);
  });

  it('the last level still unlocks the normal way', () => {
    const beforeLast = levels.at(-2)!;
    const save = applyRun(freshSave('p'), beforeLast.id, { stars: 1, completed: true, totalTimeMs: 1 });
    expect(debugUnlocked(levels, unlockedLevels(levels, save)).has(last.id)).toBe(true);
  });
});

describe('par override', () => {
  it('replaces par.seconds only, and stars follow it', () => {
    const level = levelById('1-1');
    const strict = withPar(level, 1);
    expect(strict.par).toEqual({ ...level.par, seconds: 1 });
    expect(withPar(level, undefined)).toBe(level);

    const store = createLevelStore({ level: strict, defs, cfg, clock: () => 0 });
    solve(store);
    // The par solution costs more than a second of cycle time, so it misses a 1 s par.
    expect(store.getState().payoff!.stars).toBeLessThan(3);
  });
});

describe('solve', () => {
  it.each(levels.filter((l) => !l.flags.dryer).map((l) => l.id))('%s: solves for 3 stars and the run replays', (id) => {
    const { level, store, ended } = setup(id);
    expect(solve(store)).toBe(true);
    const { payoff, events } = ended()!;
    expect(payoff.outcome).toBe('finished');
    expect(payoff.stars).toBe(3);
    expect(payoff.perLoad).toHaveLength(level.par.solution.length);
    const rec = finishedRecord({ runId: 'r', playerId: 'p', levelId: id, startedAt: 'x', gameVersion: 't' }, events, payoff);
    expect(replay(defs, level, rec, cfg).stars).toBe(3);
  });

  it('dismisses a tutorial card first', () => {
    const { store } = setup('1-1', 't1_sort');
    expect(store.getState().phase).toBe('card');
    expect(solve(store)).toBe(true);
    expect(store.getState().payoff!.stars).toBe(3);
  });

  it('clears whatever the player had placed, including bags in the drum', () => {
    const { store } = setup('4-1');
    const st = store.getState();
    const small = Object.keys(st.where).find((id) => defs[id.split('#')[0]!]!.small)!;
    const big = Object.keys(st.where).find((id) => !defs[id.split('#')[0]!]!.small)!;
    st.place(big, 'drum');
    st.place(small, 'bag:2');
    st.moveBag(2, 'drum');
    expect(solve(store)).toBe(true);
    expect(store.getState().payoff!.stars).toBe(3);
  });

  it('refuses once a load has been washed', () => {
    const { store } = setup('1-1');
    store.getState().place('tee_white#1', 'drum');
    store.getState().start();
    store.getState().finishWash(true);
    expect(solve(store)).toBe(false);
    expect(store.getState().phase).toBe('playing');
  });
});
