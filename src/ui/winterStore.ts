// UI store for one attempt at a winter level (GDD 6.6, 9.4). Every move becomes a RunEvent that is
// applied to the engine's WinterSim before it is recorded, so the store cannot record a move the
// replay would reject. The clock is the run timer; machine waits are added to it as costs.
// No React here, so tests can drive it directly.
import { createStore, type StoreApi } from 'zustand/vanilla';
import {
  baseId, consequencesFor, evaluateDryer, evaluateLoad, expandLevel, ReplayError, shuffleIds, WinterSim,
  type Config, type DryerEval, type InstanceId, type ItemDef, type ItemOutcome, type LevelDef, type LoadEval,
  type PlaceTo, type RunEvent, type Violation, type WinterBagId, type WinterResult,
} from '../engine';
import { RunTimer, type Clock } from '../services/timer';
import type { FloorPos, Payoff } from './levelStore';

export type WinterPhase = 'card' | 'playing' | 'payoff' | 'abandoned';
export type WinterBagTarget = 'slot' | 'drum' | 'washer' | 'dryer';

/** Once only waiting is left (the dryer or the rack still running), the level finishes by itself after this. */
export const AUTO_FINISH_MS = 1500;

/** The classic payoff shape (one consequence map per wash) plus everything the winter run scored. */
export interface WinterPayoff extends Payoff {
  winter: WinterResult;
  /** Every violation of the run: washes, dryer runs and the rack. */
  violations: Violation[];
}

export interface WinterState {
  level: LevelDef;
  sim: WinterSim;
  /** Bumped on every applied event, so subscribers re-render (the sim itself is mutable). */
  rev: number;
  phase: WinterPhase;
  card: string | null;
  rulebookOpen: boolean;
  paused: boolean;
  selected: InstanceId | null;
  /** The bag whose popover is open (taking items out one by one, GDD 6.6). */
  openBag: WinterBagId | null;
  hamperOrder: InstanceId[];
  floorPos: Record<InstanceId, FloorPos>;
  floorOrder: InstanceId[];
  events: RunEvent[];
  payoff: WinterPayoff | null;
  /** Clock time at which the level finishes by itself: nothing is left to do but wait (null otherwise). */
  autoFinishAt: number | null;

  timeMs(): number;
  interact(): void;
  dismissCard(): void;
  setRulebook(open: boolean): void;
  toggleSelect(id: InstanceId): void;
  /** Moves an item; false when the move is not allowed (the UI shakes the target). */
  place(id: InstanceId, to: PlaceTo, pos?: FloorPos): boolean;
  placeSelected(to: PlaceTo, pos?: FloorPos): boolean;
  moveBag(bag: WinterBagId, to: WinterBagTarget): boolean;
  setOpenBag(bag: WinterBagId | null): void;
  startWasher(): boolean;
  startDryer(): boolean;
  /** Opens a running machine, fast-forwarding the clock to its finish if needed (GDD 9.4). */
  unload(machine: 'washer' | 'dryer'): boolean;
  shake(id: InstanceId): boolean;
  finish(): boolean;
  /**
   * Called by the UI a few times a second: a finished wash opens by itself (GDD 4), and once only
   * waiting is left the level finishes by itself after AUTO_FINISH_MS (the same `finish` a tap makes).
   */
  tick(): void;
  setHidden(hidden: boolean): void;
  setPaused(paused: boolean): void;
  abandon(): void;
}

export interface WinterStoreDeps {
  level: LevelDef;
  defs: Record<string, ItemDef>;
  cfg: Config;
  clock: Clock;
  card?: string | null;
  onCardSeen?(id: string): void;
  onEnd?(payoff: WinterPayoff, events: RunEvent[]): void;
  onAbandon?(events: RunEvent[], loads: number): void;
}

export type WinterStore = StoreApi<WinterState>;

export const WINTER_BAGS: readonly WinterBagId[] = [1, 2];

export function winterBagIds(level: LevelDef): WinterBagId[] {
  return WINTER_BAGS.filter((b) => b <= level.bags);
}

/** The washer's live cost and evaluation for what is in the drum now, or null when it is empty. */
export function washerPreview(s: Pick<WinterState, 'sim'>): LoadEval | null {
  const load = s.sim.drumLoad();
  if (load.items.length + load.bags.flat().length === 0) return null;
  return evaluateLoad(s.sim.defs, load, s.sim.cfg, { smallItemLoss: s.sim.level.flags.smallItemLoss });
}

/** The dryer's live evaluation for what is in it now, or null when it is empty. */
export function dryerPreview(s: Pick<WinterState, 'sim'>): DryerEval | null {
  const run = s.sim.dryerLoad();
  if (run.items.length + run.bags.length === 0) return null;
  return evaluateDryer(s.sim.defs, run, s.sim.cfg);
}

export function canStartWasher(s: Pick<WinterState, 'sim' | 'phase'>): boolean {
  const load = s.sim.drumLoad();
  return s.phase === 'playing' && s.sim.washerEmpty() && load.items.length + load.bags.flat().length > 0;
}

export function canStartDryer(s: Pick<WinterState, 'sim' | 'phase'>): boolean {
  if (s.phase !== 'playing' || s.sim.dryer.running) return false;
  const d = dryerPreview(s);
  return d !== null && d.illegal.length === 0;
}

function defaultFloorPos(n: number): FloorPos {
  return { x: 12 + (n % 5) * 68, y: 6 };
}

export function createWinterStore(deps: WinterStoreDeps): WinterStore {
  const { level, defs, cfg, clock } = deps;
  const timer = new RunTimer(clock);
  const sim = new WinterSim(defs, level, cfg);
  const ids = expandLevel(level);
  const card = deps.card ?? null;
  let isHidden = false;
  if (card) timer.pause('card');

  return createStore<WinterState>()((set, get) => {
    const live = () => get().phase === 'playing';

    /** Applies an event to the sim and records it; false (nothing recorded) when the sim refuses it. */
    const apply = (ev: RunEvent): boolean => {
      try {
        sim.apply(ev);
      } catch (e) {
        if (e instanceof ReplayError) return false;
        throw e;
      }
      set((s) => ({ events: [...s.events, ev], rev: s.rev + 1 }));
      return true;
    };

    const end = (outcome: 'finished' | 'jam', t: number) => {
      apply({ t, type: 'levelEnd', outcome });
      timer.pause('ended');
      const result = sim.result();
      const loads = sim.washes.map((w) => w.load);
      // One consequence map per wash, with the dryer and rack looks already merged in (GDD 13.1).
      const consequences = loads.slice(0, result.perLoad.length).map((load, k) => {
        const own = consequencesFor(defs, load, level.seed, k, cfg, { smallItemLoss: level.flags.smallItemLoss });
        return Object.fromEntries(Object.keys(own).map((id): [InstanceId, ItemOutcome] => [id, result.consequences[id] ?? own[id]!]));
      });
      const violations = [
        ...result.perLoad.flatMap((e) => e.violations),
        ...result.perDryerRun.flatMap((d) => d.violations),
        ...result.rackViolations,
      ];
      const payoff: WinterPayoff = { ...result, loads, consequences, winter: result, violations };
      set({ phase: 'payoff', payoff, selected: null, openBag: null, autoFinishAt: null });
      deps.onEnd?.(payoff, get().events);
    };

    return {
      level,
      sim,
      rev: 0,
      phase: card ? 'card' : 'playing',
      card,
      rulebookOpen: false,
      paused: false,
      selected: null,
      openBag: null,
      hamperOrder: shuffleIds(ids, level.seed),
      floorPos: {},
      floorOrder: [],
      events: card ? [{ t: 0, type: 'card', id: card, open: true }] : [],
      payoff: null,
      autoFinishAt: null,

      timeMs: () => timer.nowMs(),

      interact() {
        if (live()) timer.start();
      },

      dismissCard() {
        const s = get();
        if (s.phase !== 'card' || !s.card) return;
        set((st) => ({ events: [...st.events, { t: timer.nowMs(), type: 'card', id: s.card!, open: false }] }));
        timer.resume('card');
        set({ phase: 'playing' });
        deps.onCardSeen?.(s.card);
      },

      setRulebook(open) {
        const s = get();
        if (s.rulebookOpen === open || (open && !live())) return;
        timer.start();
        set((st) => ({ events: [...st.events, { t: timer.nowMs(), type: 'rulebook', open }], rulebookOpen: open, selected: open ? null : st.selected }));
      },

      toggleSelect(id) {
        const s = get();
        if (!live() || !(sim.isDry(id) || sim.isWet(id))) return;
        timer.start();
        set({ selected: s.selected === id ? null : id });
      },

      place(id, to, pos) {
        if (!live()) return false;
        const s = get();
        const def = defs[baseId(id)]!;
        const wet = sim.isWet(id);
        if (to === 'dryer') {
          if (!wet || sim.dryer.running) return false;
          // Over full is refused like a full bag (GDD 6.6).
          const run = sim.dryerLoad();
          const next = sim.where[id] === 'dryer' ? run : { items: [...run.items, id], bags: run.bags.map((b) => b.filter((x) => x !== id)) };
          if (evaluateDryer(defs, next, cfg).illegal.includes('DRYER_CAPACITY')) return false;
        } else if (to === 'rack') {
          if (!sim.canHang(id, timer.nowMs())) return false;
        } else {
          if (!sim.isDry(id)) return false;   // wet clothes never go back to the hamper, floor or drum
          // The drum is closed while it runs: stage the next load on the floor or in a bag (round 2).
          if (to === 'drum' && sim.washer.running) return false;
          if (to === 'bag:1' || to === 'bag:2') {
            const b: WinterBagId = to === 'bag:1' ? 1 : 2;
            const items = sim.bagItems[b];
            if (b > level.bags || (!def.small && !def.handWash) || items.includes(id)) return false;
            if (items.reduce((n, x) => n + defs[baseId(x)]!.bulk, 0) + def.bulk > cfg.bagBulkCap) return false;
          }
        }
        const from = sim.where[id];
        if (from === to) {
          if (to !== 'floor') return true;
        }
        timer.start();
        if (from !== to && !apply({ t: timer.nowMs(), type: 'place', item: id, to })) return false;
        const floorPos = { ...s.floorPos };
        let floorOrder = s.floorOrder.filter((x) => x !== id);
        if (to === 'floor') {
          floorPos[id] = pos ?? s.floorPos[id] ?? defaultFloorPos(s.floorOrder.length);
          floorOrder = [...floorOrder, id];
        } else {
          delete floorPos[id];
        }
        set({ floorPos, floorOrder, selected: null });
        return true;
      },

      placeSelected(to, pos) {
        const { selected } = get();
        return selected ? get().place(selected, to, pos) : false;
      },

      moveBag(bag, to) {
        if (!live() || bag > level.bags) return false;
        const at = sim.bagLoc[bag];
        if (at === to) return true;
        let type: 'bagToDrum' | 'bagFromDrum' | 'bagToDryer' | 'bagFromDryer';
        if (at === 'slot' && to === 'drum' && sim.washer.running) return false;   // the drum is closed while it runs
        if ((at === 'slot' && to === 'drum') || (at === 'drum' && to === 'slot')) {
          type = to === 'drum' ? 'bagToDrum' : 'bagFromDrum';
        } else if (at === 'washer' && to === 'dryer') {
          const run = sim.dryerLoad();
          if (evaluateDryer(defs, { items: run.items, bags: [...run.bags, sim.bagItems[bag]] }, cfg).illegal.length) return false;
          type = 'bagToDryer';
        } else if (at === 'dryer' && to === 'washer') {
          type = 'bagFromDryer';
        } else {
          return false;
        }
        timer.start();
        const ok = apply({ t: timer.nowMs(), type, bag });
        if (ok) set({ selected: null });
        return ok;
      },

      setOpenBag(bag) {
        if (bag !== null && !live()) return;
        timer.start();
        // Opening the popover of a wet bag is the "open the bag" decision (GDD 6.6, 15).
        if (bag !== null && (sim.bagLoc[bag] === 'washer' || sim.bagLoc[bag] === 'dryer') && sim.bagItems[bag].length) {
          apply({ t: timer.nowMs(), type: 'openBag', bag });
        }
        set({ openBag: bag, selected: null });
      },

      startWasher() {
        const s = get();
        if (!canStartWasher(s)) return false;
        timer.start();
        const t = timer.nowMs();
        const e = washerPreview(s)!;
        if (!apply({ t, type: 'start', cycleCostMs: e.cycleCostMs })) return false;
        set({ selected: null });
        if (e.jam) {
          // A jam ends the level at once; the clock shows the cycle that jammed (GDD 4, 9.4).
          timer.addCost(e.cycleCostMs);
          end('jam', t + e.cycleCostMs);
        }
        return true;
      },

      startDryer() {
        const s = get();
        if (!canStartDryer(s)) return false;
        timer.start();
        const ok = apply({ t: timer.nowMs(), type: 'startDryer', dryerCostMs: dryerPreview(s)!.dryerCostMs });
        if (ok) set({ selected: null, openBag: null });
        return ok;
      },

      unload(machine) {
        if (!live()) return false;
        const m = machine === 'washer' ? sim.washer : sim.dryer;
        if (!m.running) return false;
        timer.start();
        const t = timer.nowMs();
        const waitMs = Math.max(0, m.doneAt - t);
        if (!apply({ t, type: 'unload', machine, waitMs })) return false;
        timer.addCost(waitMs);
        set({ selected: null });
        return true;
      },

      shake(id) {
        if (!live() || !sim.isWet(id) || sim.shaken.has(id)) return false;
        timer.start();
        return apply({ t: timer.nowMs(), type: 'shake', item: id });
      },

      finish() {
        if (!live() || !sim.canFinish()) return false;
        timer.start();
        const t = timer.nowMs();
        const waitMs = sim.lastFinish(t) - t;
        if (!apply({ t, type: 'finish', waitMs })) return false;
        timer.addCost(waitMs);
        end('finished', t + waitMs);
        return true;
      },

      tick() {
        if (!live()) return;
        if (sim.washer.running && timer.nowMs() >= sim.washer.doneAt) get().unload('washer');
        // Only a started run can wait itself out; an untouched level never finishes by itself.
        const waiting = timer.isStarted && sim.canFinish();
        const { autoFinishAt } = get();
        if (!waiting) {
          if (autoFinishAt !== null) set({ autoFinishAt: null });
        } else if (sim.lastFinish(timer.nowMs()) <= timer.nowMs()) {
          get().finish();   // nothing left to wait for: end now, so no delay is billed to the clock
        } else if (autoFinishAt === null) {
          set({ autoFinishAt: timer.nowMs() + AUTO_FINISH_MS });
        } else if (timer.nowMs() >= autoFinishAt) {
          get().finish();
        }
      },

      setHidden(hidden) {
        const s = get();
        if (s.phase === 'payoff' || s.phase === 'abandoned' || hidden === isHidden) return;
        isHidden = hidden;
        if (hidden) timer.pause('hidden');
        else timer.resume('hidden');
        if (timer.isStarted) set((st) => ({ events: [...st.events, { t: timer.nowMs(), type: hidden ? 'pause' : 'resume' }] }));
      },

      setPaused(paused) {
        const s = get();
        if (s.paused === paused || (paused && !live())) return;
        if (paused) timer.pause('menu');
        else timer.resume('menu');
        if (timer.isStarted) set((st) => ({ events: [...st.events, { t: timer.nowMs(), type: paused ? 'pause' : 'resume' }] }));
        set({ paused, selected: paused ? null : s.selected, openBag: null });
      },

      abandon() {
        const s = get();
        if (s.phase === 'payoff' || s.phase === 'abandoned') return;
        // An abandoned run ends with `abandon`, which the sim itself never accepts (GDD 15).
        set((st) => ({ events: [...st.events, { t: timer.nowMs(), type: 'abandon' }] }));
        timer.pause('ended');
        set({ phase: 'abandoned', selected: null, rulebookOpen: false, paused: false, openBag: null });
        deps.onAbandon?.(get().events, sim.washes.length);
      },
    };
  });
}

/** Where a wet item's chip is drawn: the open washer, the open dryer, or inside a bag. */
export function wetItems(sim: WinterSim, place: 'washer' | 'dryer'): InstanceId[] {
  return Object.keys(sim.where).filter((id) => sim.where[id] === place);
}
