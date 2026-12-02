// Winter level store (GDD 6.6, 9.4, 21): drive the store like a player, then check that replaying the
// recorded events with the engine reproduces the store's own result.
import { describe, expect, it } from 'vitest';
import { content } from '../content';
import { evaluateLoad, winterReplay, type LevelDef, type RunEvent } from '../engine';
import { solveWinter } from '../ui/debug';
import { ShakeDetector } from '../ui/drag';
import { AUTO_FINISH_MS, canStartWasher, createWinterStore, type WinterPayoff } from '../ui/winterStore';

const { itemsById: defs, config: cfg } = content;
const levelById = (id: string) => content.levels.find((l) => l.id === id)!;
const winterLevels = content.levels.filter((l) => l.flags.dryer);

function setup(id: string | LevelDef, card: string | null = null) {
  let now = 0;
  let ended: { payoff: WinterPayoff; events: RunEvent[] } | null = null;
  let abandoned: RunEvent[] | null = null;
  const level = typeof id === 'string' ? levelById(id) : id;
  const store = createWinterStore({
    level, defs, cfg, card, clock: () => now,
    onEnd: (payoff, events) => { ended = { payoff, events }; },
    onAbandon: (events) => { abandoned = events; },
  });
  return {
    level, store,
    advance: (ms: number) => { now += ms; },
    ended: () => ended,
    abandoned: () => abandoned,
  };
}

describe('winter store: par plan through Solve', () => {
  it.each(winterLevels.map((l) => l.id))('%s: 3 stars, and the recorded run replays to the same result', (id) => {
    const { level, store, ended } = setup(id);
    expect(solveWinter(store)).toBe(true);
    const { payoff, events } = ended()!;
    expect(payoff.outcome).toBe('finished');
    expect(payoff.stars).toBe(3);
    expect(payoff.perLoad).toHaveLength(level.par.solution.length);
    const again = winterReplay(defs, level, events, cfg);
    expect(again).toEqual(payoff.winter);
    // The clock ends exactly at the last finish time (no decision time passed on the fake clock).
    expect(events.at(-1)).toEqual({ t: payoff.totalTimeMs, type: 'levelEnd', outcome: 'finished' });
  });

  it('with a tutorial card, Solve dismisses it first', () => {
    const { store } = setup('5-1', 't5_dryer');
    expect(store.getState().phase).toBe('card');
    expect(solveWinter(store)).toBe(true);
    expect(store.getState().payoff!.stars).toBe(3);
  });
});

describe('winter store: the parallel clock (GDD 9.4)', () => {
  it('Start does not move the clock; opening a busy washer adds only the remaining time', () => {
    const { store, advance } = setup('5-1');
    const s = store.getState();
    s.interact();
    advance(1000);
    for (const d of ['hoodie_white', 'towel_white', 'towel_pastel', 'tee_white']) s.place(`${d}#1`, 'drum');
    const cost = evaluateLoad(defs, store.getState().sim.drumLoad(), cfg).cycleCostMs;
    expect(store.getState().startWasher()).toBe(true);
    expect(store.getState().timeMs()).toBe(1000);
    advance(2000);
    expect(store.getState().unload('washer')).toBe(true);
    expect(store.getState().events.at(-1)).toEqual({ t: 3000, type: 'unload', machine: 'washer', waitMs: 1000 + cost - 3000 });
    expect(store.getState().timeMs()).toBe(1000 + cost);
  });

  it('a finished wash opens by itself on tick, without a wait', () => {
    const { store, advance } = setup('5-1');
    const s = store.getState();
    s.place('tee_white#1', 'drum');
    s.startWasher();
    advance(60_000);
    store.getState().tick();
    expect(store.getState().events.at(-1)).toMatchObject({ type: 'unload', machine: 'washer', waitMs: 0 });
    expect(store.getState().sim.where['tee_white#1']).toBe('washer');
  });
});

describe('winter store: skipping and finishing by itself', () => {
  // One tee: wash it, dry it, then only the dryer is left running.
  const oneTee: LevelDef = { ...levelById('5-1'), items: [{ id: 'tee_white', count: 1 }] };
  const toDryer = (store: ReturnType<typeof setup>['store']) => {
    store.getState().place('tee_white#1', 'drum');
    store.getState().startWasher();
    store.getState().unload('washer');
    store.getState().place('tee_white#1', 'dryer');
    expect(store.getState().startDryer()).toBe(true);
  };

  it('skipping the dryer adds exactly its remaining time to the clock', () => {
    const { store, advance } = setup(oneTee);
    store.getState().interact();
    toDryer(store);
    const { doneAt } = store.getState().sim.dryer;
    const t0 = store.getState().timeMs();
    advance(500);
    expect(store.getState().unload('dryer')).toBe(true);
    expect(store.getState().events.at(-1)).toEqual({ t: t0 + 500, type: 'unload', machine: 'dryer', waitMs: doneAt - t0 - 500 });
    expect(store.getState().timeMs()).toBe(doneAt);
  });

  it('once only the dryer is left, the level finishes by itself after the delay', () => {
    const { level, store, advance, ended } = setup(oneTee);
    store.getState().interact();
    toDryer(store);
    const { doneAt } = store.getState().sim.dryer;
    store.getState().tick();
    expect(store.getState().autoFinishAt).toBe(store.getState().timeMs() + AUTO_FINISH_MS);
    advance(AUTO_FINISH_MS - 1);
    store.getState().tick();
    expect(ended()).toBeNull();
    advance(1);
    store.getState().tick();
    const { payoff, events } = ended()!;
    expect(payoff.outcome).toBe('finished');
    expect(payoff.totalTimeMs).toBe(doneAt);
    // The same `finish` a tap records: the run still replays.
    expect(winterReplay(defs, level, events, cfg)).toEqual(payoff.winter);
  });

  it('does not count down while there is still something to do', () => {
    const { store } = setup('5-1');
    store.getState().interact();
    store.getState().tick();
    expect(store.getState().autoFinishAt).toBeNull();
  });
});

describe('winter store: parallel washer in 4-1 to 4-3 (round 2)', () => {
  const parallel = content.levels.filter((l) => l.flags.parallel);

  it('is exactly Tutorial 4', () => {
    expect(parallel.map((l) => l.id)).toEqual(['4-1', '4-2', '4-3']);
  });

  it.each(parallel.map((l) => l.id))('%s: Solve earns 3 stars and the run replays', (id) => {
    const { level, store, ended } = setup(id);
    expect(solveWinter(store)).toBe(true);
    const { payoff, events } = ended()!;
    expect(payoff.stars).toBe(3);
    expect(winterReplay(defs, level, events, cfg)).toEqual(payoff.winter);
  });

  it('bags fill while the washer runs; the drum is closed until it is opened', () => {
    const { store } = setup('4-1');
    const s = store.getState();
    s.place('tee_white#1', 'drum');
    expect(store.getState().startWasher()).toBe(true);
    expect(store.getState().place('sock_black#1', 'bag:1')).toBe(true);
    expect(store.getState().place('jeans_blue#1', 'drum')).toBe(false);
    expect(store.getState().moveBag(1, 'drum')).toBe(false);
    expect(store.getState().unload('washer')).toBe(true);
    expect(store.getState().sim.where['tee_white#1']).toBe('done');   // no dryer: a finished wash is done
    expect(store.getState().moveBag(1, 'drum')).toBe(true);
  });
});

describe('winter store: what may go where (GDD 6.6)', () => {
  it('wet items go only to the dryer or the rack', () => {
    const { store } = setup('5-2');
    const s = store.getState();
    s.place('sport_tee_white#1', 'drum');
    s.startWasher();
    store.getState().unload('washer');
    expect(store.getState().place('sport_tee_white#1', 'hamper')).toBe(false);
    expect(store.getState().place('sport_tee_white#1', 'floor')).toBe(false);
    expect(store.getState().place('sport_tee_white#1', 'rack')).toBe(true);
    expect(store.getState().sim.where['sport_tee_white#1']).toBe('rack');
  });

  it('the washer starts again only when it has been emptied', () => {
    const { store } = setup('5-1');
    const s = store.getState();
    s.place('tee_white#1', 'drum');
    s.startWasher();
    store.getState().unload('washer');
    store.getState().place('tee_black#1', 'drum');
    expect(canStartWasher(store.getState())).toBe(false);
    store.getState().place('tee_white#1', 'dryer');
    expect(canStartWasher(store.getState())).toBe(true);
  });

  it('an item on the rack keeps its spot after it is dry', () => {
    const { store, advance } = setup('5-2');
    const s = store.getState();
    s.place('sport_tee_white#1', 'drum');
    s.startWasher();
    store.getState().unload('washer');
    store.getState().place('sport_tee_white#1', 'rack');
    advance(10 * cfg.rackDryMs.slow);
    expect(store.getState().sim.rackUse(store.getState().timeMs()).spots).toBe(1);
  });

  it('the rack refuses dryer-only outerwear (puffer, jackets)', () => {
    const { store } = setup('6-3');
    const s = store.getState();
    s.place('puffer_navy#1', 'drum');
    s.startWasher();
    store.getState().unload('washer');
    expect(store.getState().place('puffer_navy#1', 'rack')).toBe(false);
    expect(store.getState().place('puffer_navy#1', 'dryer')).toBe(true);
  });

  it('a no-rack level refuses the rack', () => {
    const { store } = setup('5-1');
    const s = store.getState();
    s.place('tee_white#1', 'drum');
    s.startWasher();
    store.getState().unload('washer');
    expect(store.getState().place('tee_white#1', 'rack')).toBe(false);
  });

  it('bags take hand-wash items but not other big items', () => {
    const { store } = setup('6-1');
    const s = store.getState();
    expect(s.place('sweater_wool_cream#1', 'bag:1')).toBe(true);
    expect(store.getState().place('tee_white#1', 'bag:2')).toBe(false);
    // A 12-bulk sweater fills a bag on its own (GDD 5.3).
    expect(store.getState().place('blouse_silk#1', 'bag:1')).toBe(false);
  });

  it('a closed bag goes into the dryer whole; items taken out of an opened bag go one by one', () => {
    const { store } = setup('5-2');
    const s = store.getState();
    for (const id of ['beanie_navy#1', 'sock_black#1', 'sock_black#2']) s.place(id, 'bag:1');
    store.getState().moveBag(1, 'drum');
    store.getState().place('jeans_blue#1', 'drum');
    store.getState().startWasher();
    store.getState().unload('washer');
    store.getState().setOpenBag(1);
    expect(store.getState().events.at(-1)).toMatchObject({ type: 'openBag', bag: 1 });
    expect(store.getState().place('beanie_navy#1', 'rack')).toBe(true);
    store.getState().setOpenBag(null);
    expect(store.getState().moveBag(1, 'dryer')).toBe(true);
    expect(store.getState().sim.dryerLoad().bags).toEqual([['sock_black#1', 'sock_black#2']]);
  });

  it('shaking needs a wet item and counts once; an unshaken wrinkle-prone hang is creased', () => {
    const { store } = setup('5-3');
    const s = store.getState();
    expect(s.shake('blouse_rayon#1')).toBe(false);   // still dry
    s.place('blouse_rayon#1', 'drum');
    s.place('shirt_white#1', 'drum');
    store.getState().startWasher();
    store.getState().unload('washer');
    expect(store.getState().shake('blouse_rayon#1')).toBe(true);
    expect(store.getState().shake('blouse_rayon#1')).toBe(false);
    store.getState().place('blouse_rayon#1', 'rack');
    store.getState().place('shirt_white#1', 'rack');   // not shaken
    expect(store.getState().sim.rackViolations.map((v) => v.instanceIds)).toEqual([['shirt_white#1']]);
  });

  it('abandoning records abandon and reports the washes so far', () => {
    const { store, abandoned } = setup('5-1');
    store.getState().place('tee_white#1', 'drum');
    store.getState().startWasher();
    store.getState().abandon();
    expect(abandoned()!.at(-1)).toMatchObject({ type: 'abandon' });
    expect(store.getState().phase).toBe('abandoned');
  });
});

describe('shake gesture (GDD 6.6)', () => {
  const run = (xs: number[], dt = 50) => {
    const d = new ShakeDetector();
    return xs.some((x, i) => d.feed(x, i * dt));
  };

  it('three reversals of 24 px within 600 ms is a shake', () => {
    expect(run([0, 30, 0, 30, 0])).toBe(true);
  });

  it('two reversals are not', () => {
    expect(run([0, 30, 0, 30])).toBe(false);
  });

  it('small wiggles are not', () => {
    expect(run([0, 10, 0, 10, 0, 10, 0])).toBe(false);
  });

  it('a slow back-and-forth is not', () => {
    expect(run([0, 30, 0, 30, 0], 400)).toBe(false);
  });
});

