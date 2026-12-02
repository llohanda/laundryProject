// Winter levels (GDD 6.6, 7.7, 7.8, 9.4): a pure state machine fed with RunEvents. Port of
// `winter_replay` in tools/verify_gdd.py. `winterReplay` scores a recorded run with it, and the
// level store drives the same machine during play, so live play and replay cannot disagree.
// No timers: every event carries its own clock value `t`.
import { consequencesFor } from './consequences';
import { evaluateDryer, rackSpotsFor } from './dryer';
import { defOf, evaluateLoad } from './evaluate';
import { expandLevel } from './level';
import { ReplayError } from './replay';
import { starsFor } from './score';
import type {
  Config, DryerEval, InstanceId, ItemDef, ItemOutcome, LevelDef, LoadEval, LoadInput, RuleId, RunEvent,
  Severity, Shape, Texture, Violation, WinterResult,
} from './types';

export type WinterBagId = 1 | 2;
/** Where an item is. `bag` means inside a bag; the bag's own place is in `bagLoc`. */
export type WinterPlace = 'hamper' | 'floor' | 'drum' | 'bag' | 'washer' | 'dryer' | 'rack' | 'done';
/** A bag sits by the washer (slot), in the drum, in the open washer after a wash (wet), or in the dryer. */
export type WinterBagLoc = 'slot' | 'drum' | 'washer' | 'dryer';

const BAGS: readonly WinterBagId[] = [1, 2];
const SHAPE_RANK: Record<Shape, number> = { normal: 0, stretched: 1, shrunk: 2, lost: 3 };
const TEXTURE_RANK: Record<Texture, number> = { none: 0, creased: 1, pilled: 2, snagged: 3 };

export class WinterSim {
  readonly where: Record<InstanceId, WinterPlace> = {};
  readonly bagItems: Record<WinterBagId, InstanceId[]> = { 1: [], 2: [] };
  readonly bagLoc: Record<WinterBagId, WinterBagLoc> = { 1: 'slot', 2: 'slot' };
  readonly shaken = new Set<InstanceId>();
  readonly damp = new Set<InstanceId>();
  readonly washer = { running: false, doneAt: 0 };
  readonly dryer = { running: false, doneAt: 0, packed: false };
  readonly washes: { load: LoadInput; eval: LoadEval }[] = [];
  readonly dryerRuns: { run: LoadInput; eval: DryerEval }[] = [];
  readonly rackViolations: Violation[] = [];
  /** Items on the rack: when they were hung, when they are dry, and the spots they take (0 = peg hanger). */
  readonly hung: Record<InstanceId, { at: number; dryAt: number; spots: number }> = {};
  jamAt: number | null = null;
  finishAt: number | null = null;
  outcome: 'finished' | 'jam' | null = null;
  endT = 0;
  /** The earliest clock value the next event may carry (an unload or finish wait pushes it forward). */
  minNextT = 0;

  constructor(readonly defs: Record<string, ItemDef>, readonly level: LevelDef, readonly cfg: Config) {
    for (const id of expandLevel(level)) this.where[id] = 'hamper';
  }

  private def(id: InstanceId): ItemDef {
    return defOf(this.defs, id);
  }

  bagOf(id: InstanceId): WinterBagId | null {
    return BAGS.find((b) => this.bagItems[b].includes(id)) ?? null;
  }

  /** A wet item the player can move now: in the open washer, the idle dryer, or a bag in either (GDD 6.6). */
  isWet(id: InstanceId): boolean {
    const w = this.where[id];
    if (w === 'washer') return !this.washer.running;
    if (w === 'dryer') return !this.dryer.running;
    if (w === 'bag') {
      const loc = this.bagLoc[this.bagOf(id)!];
      return (loc === 'washer' && !this.washer.running) || (loc === 'dryer' && !this.dryer.running);
    }
    return false;
  }

  /** Not yet washed: in the hamper, on the floor, in the drum, or in a bag by the washer. */
  isDry(id: InstanceId): boolean {
    const w = this.where[id];
    if (w === 'hamper' || w === 'floor' || w === 'drum') return true;
    if (w === 'bag') {
      const loc = this.bagLoc[this.bagOf(id)!];
      return loc === 'slot' || loc === 'drum';
    }
    return false;
  }

  /** Spots and peg-hanger clips in use. Items stay on the rack until the level ends, dry or not. */
  rackUse(_t?: number): { spots: number; clips: number } {
    let spots = 0;
    let clips = 0;
    for (const h of Object.values(this.hung)) {
      if (h.spots === 0) clips += 1;
      else spots += h.spots;
    }
    return { spots, clips };
  }

  canHang(id: InstanceId, t: number): boolean {
    if (!this.level.flags.rack || !this.isWet(id) || this.def(id).dryerOnly) return false;
    const use = this.rackUse(t);
    const spots = rackSpotsFor(this.def(id), this.cfg);
    return spots === 0 ? use.clips + 1 <= this.cfg.rackPegClips : use.spots + spots <= this.cfg.rackSpots;
  }

  drumLoad(): LoadInput {
    return {
      items: Object.keys(this.where).filter((id) => this.where[id] === 'drum'),
      bags: BAGS.filter((b) => this.bagLoc[b] === 'drum').map((b) => [...this.bagItems[b]]),
    };
  }

  dryerLoad(): LoadInput {
    return {
      items: Object.keys(this.where).filter((id) => this.where[id] === 'dryer'),
      bags: BAGS.filter((b) => this.bagLoc[b] === 'dryer').map((b) => [...this.bagItems[b]]),
    };
  }

  /** The washer can start only when the previous load has left it (GDD 6.6). */
  washerEmpty(): boolean {
    return !this.washer.running
      && !Object.values(this.where).includes('washer')
      && !BAGS.some((b) => this.bagLoc[b] === 'washer');
  }

  /** Nothing left to wash or dry, and no packed run in progress (GDD 6.6 Finish). */
  canFinish(): boolean {
    if (this.washer.running || this.outcome) return false;
    if (Object.values(this.where).some((w) => w === 'hamper' || w === 'floor' || w === 'drum' || w === 'washer')) return false;
    if (BAGS.some((b) => this.bagItems[b].length > 0 && this.bagLoc[b] !== 'dryer')) return false;
    if (!this.dryer.running) {
      if (Object.values(this.where).includes('dryer') || BAGS.some((b) => this.bagLoc[b] === 'dryer')) return false;
    } else if (this.dryer.packed) {
      return false;
    }
    return true;
  }

  /** The latest finish time of everything still drying. */
  lastFinish(t: number): number {
    const ends = Object.values(this.hung).map((h) => h.dryAt);
    if (this.dryer.running) ends.push(this.dryer.doneAt);
    return ends.reduce((m, x) => Math.max(m, x), t);
  }

  private takeOut(id: InstanceId): void {
    const b = this.bagOf(id);
    if (b === null) return;
    this.bagItems[b] = this.bagItems[b].filter((x) => x !== id);
    // An emptied bag goes back to its slot (GDD 6.6).
    if (this.bagItems[b].length === 0 && (this.bagLoc[b] === 'washer' || this.bagLoc[b] === 'dryer')) this.bagLoc[b] = 'slot';
  }

  private checkWait(ev: { t: number; waitMs: number }, doneAt: number): number {
    const want = Math.max(0, doneAt - ev.t);
    if (ev.waitMs !== want) throw new ReplayError(`waitMs ${ev.waitMs} at t=${ev.t}, expected ${want}`);
    return ev.t + want;
  }

  apply(ev: RunEvent): void {
    if (this.outcome) throw new ReplayError(`event after levelEnd: ${ev.type}`);
    if (ev.t < this.minNextT) throw new ReplayError(`event time went backwards at t=${ev.t}`);
    this.minNextT = ev.t;
    switch (ev.type) {
      case 'place': {
        const { item: id, to } = ev;
        if (!(id in this.where)) throw new ReplayError(`unknown item ${id}`);
        if (to === 'dryer') {
          if (!this.level.flags.dryer) throw new ReplayError('this level has no dryer');
          if (!this.isWet(id)) throw new ReplayError(`${id} cannot go to the dryer now`);
          this.takeOut(id);
          this.where[id] = 'dryer';
        } else if (to === 'rack') {
          if (!this.level.flags.rack) throw new ReplayError('this level has no rack');
          if (!this.isWet(id)) throw new ReplayError(`${id} cannot go to the rack now`);
          if (this.def(id).dryerOnly) throw new ReplayError(`${id} must go to the dryer`);
          if (!this.canHang(id, ev.t)) throw new ReplayError('rack full');
          const def = this.def(id);
          if (def.wrinkles && !this.shaken.has(id)) {
            this.rackViolations.push({ rule: 'RACK_WRINKLE', severity: 'minor', instanceIds: [id] });
          }
          this.takeOut(id);
          this.where[id] = 'rack';
          this.hung[id] = { at: ev.t, dryAt: ev.t + this.cfg.rackDryMs[def.dryTime], spots: rackSpotsFor(def, this.cfg) };
        } else {
          if (!this.isDry(id)) throw new ReplayError(`${id} is wet or washed; it can only go to the dryer or rack`);
          if (to === 'bag:1' || to === 'bag:2') {
            const b: WinterBagId = to === 'bag:1' ? 1 : 2;
            if (this.bagLoc[b] !== 'slot' && this.bagLoc[b] !== 'drum') throw new ReplayError(`bag ${b} is not by the washer`);
            this.takeOut(id);
            this.bagItems[b].push(id);
            this.where[id] = 'bag';
          } else {
            this.takeOut(id);
            this.where[id] = to;
          }
        }
        break;
      }
      case 'bagToDrum':
      case 'bagFromDrum': {
        if (this.bagLoc[ev.bag] !== 'slot' && this.bagLoc[ev.bag] !== 'drum') throw new ReplayError(`bag ${ev.bag} is not by the washer`);
        this.bagLoc[ev.bag] = ev.type === 'bagToDrum' ? 'drum' : 'slot';
        break;
      }
      case 'start': {
        if (!this.washerEmpty()) throw new ReplayError('the washer is not empty');
        const load = this.drumLoad();
        const e = evaluateLoad(this.defs, load, this.cfg, { smallItemLoss: this.level.flags.smallItemLoss });
        if (e.illegal.length) throw new ReplayError(`illegal load at t=${ev.t}: ${e.illegal.join(', ')}`);
        if (ev.cycleCostMs !== e.cycleCostMs) throw new ReplayError('cycle cost mismatch');
        this.washes.push({ load, eval: e });
        for (const id of load.items) this.where[id] = 'washer';
        for (const b of BAGS) if (this.bagLoc[b] === 'drum') this.bagLoc[b] = 'washer';
        this.washer.running = true;
        this.washer.doneAt = ev.t + e.cycleCostMs;
        if (e.jam) this.jamAt = ev.t + e.cycleCostMs;
        break;
      }
      case 'unload': {
        const m = ev.machine === 'washer' ? this.washer : this.dryer;
        if (!m.running) throw new ReplayError(`the ${ev.machine} is not running`);
        this.minNextT = this.checkWait(ev, m.doneAt);
        m.running = false;
        if (ev.machine === 'washer' && !this.level.flags.dryer) {
          // A parallel level (no dryer): a finished wash is simply done, and its bags go back to their slots.
          for (const id of Object.keys(this.where)) if (this.where[id] === 'washer') this.where[id] = 'done';
          for (const b of BAGS) {
            if (this.bagLoc[b] === 'washer') {
              for (const id of this.bagItems[b]) this.where[id] = 'done';
              this.bagItems[b] = [];
              this.bagLoc[b] = 'slot';
            }
          }
        }
        if (ev.machine === 'dryer') {
          const run = this.dryerLoad();
          const inside = [...run.items, ...run.bags.flat()];
          if (this.dryer.packed) {
            // Damp: it stays in the open dryer to be dried again, and needs a new shake (GDD 6.6, 7.8).
            for (const id of inside) {
              this.damp.add(id);
              this.shaken.delete(id);
            }
          } else {
            for (const id of inside) this.where[id] = 'done';
            for (const b of BAGS) {
              if (this.bagLoc[b] === 'dryer') {
                this.bagItems[b] = [];
                this.bagLoc[b] = 'slot';
              }
            }
          }
        }
        break;
      }
      case 'openBag':
        break;   // the bag popover; items then leave one by one (GDD 6.6)
      case 'bagToDryer': {
        if (this.bagLoc[ev.bag] !== 'washer' || this.washer.running || this.dryer.running) {
          throw new ReplayError(`bag ${ev.bag} cannot go to the dryer`);
        }
        this.bagLoc[ev.bag] = 'dryer';
        break;
      }
      case 'bagFromDryer': {
        if (this.bagLoc[ev.bag] !== 'dryer' || this.washer.running || this.dryer.running) {
          throw new ReplayError(`bag ${ev.bag} cannot leave the dryer`);
        }
        this.bagLoc[ev.bag] = 'washer';
        break;
      }
      case 'shake': {
        if (!this.isWet(ev.item)) throw new ReplayError(`${ev.item} is not wet`);
        this.shaken.add(ev.item);
        break;
      }
      case 'startDryer': {
        if (!this.level.flags.dryer) throw new ReplayError('this level has no dryer');
        if (this.dryer.running) throw new ReplayError('the dryer is running');
        const run = this.dryerLoad();
        const d = evaluateDryer(this.defs, run, this.cfg);
        if (d.illegal.length) throw new ReplayError(`illegal dryer run: ${d.illegal.join(', ')}`);
        if (ev.dryerCostMs !== d.dryerCostMs) throw new ReplayError('dryer cost mismatch');
        this.dryerRuns.push({ run, eval: d });
        for (const id of [...run.items, ...run.bags.flat()]) this.damp.delete(id);
        this.dryer.running = true;
        this.dryer.doneAt = ev.t + d.dryerCostMs;
        this.dryer.packed = d.damp;
        break;
      }
      case 'finish': {
        if (!this.canFinish()) {
          throw new ReplayError(this.dryer.running && this.dryer.packed
            ? 'finish while a packed run would come out damp'
            : 'finish with items left to wash or dry');
        }
        this.finishAt = this.checkWait(ev, this.lastFinish(ev.t));
        this.minNextT = this.finishAt;
        break;
      }
      case 'levelEnd': {
        if (ev.outcome === 'jam') {
          if (this.jamAt === null || ev.t !== this.jamAt) throw new ReplayError('jam levelEnd does not match a jammed wash');
        } else if (this.finishAt === null || ev.t !== this.finishAt) {
          throw new ReplayError('levelEnd must follow finish at exactly t + waitMs');
        }
        this.outcome = ev.outcome;
        this.endT = ev.t;
        break;
      }
      case 'abandon':
        throw new ReplayError('an abandoned run has no score to replay');
      case 'skipAnimation':
      case 'rulebook':
      case 'card':
      case 'pause':
      case 'resume':
        break;
    }
  }

  /** Washes, dryer runs and the rack, scored together (GDD 8), with one outcome per item (GDD 13.1). */
  result(): WinterResult {
    if (!this.outcome) throw new ReplayError('run has no levelEnd event');
    const jam = this.outcome === 'jam';
    const pairs = (vs: Violation[]) => vs.map((v): [RuleId, Severity] => [v.rule, v.severity]);
    const violations = [
      ...this.washes.flatMap((w) => pairs(w.eval.violations)),
      ...this.dryerRuns.flatMap((d) => pairs(d.eval.violations)),
      ...pairs(this.rackViolations),
    ];
    const stars = starsFor(violations, jam, this.endT, this.level.par.seconds, this.washes.length, this.level.par.minLoads);

    const out: Record<InstanceId, ItemOutcome> = {};
    for (const [k, w] of this.washes.entries()) {
      const c = consequencesFor(this.defs, w.load, this.level.seed, k, this.cfg, { smallItemLoss: this.level.flags.smallItemLoss });
      for (const [id, o] of Object.entries(c)) out[id] = { ...o };
    }
    const bump = (id: InstanceId, texture: Texture) => {
      const o = out[id]!;
      if (TEXTURE_RANK[texture] > TEXTURE_RANK[o.texture ?? 'none']) o.texture = texture;
    };
    for (const d of this.dryerRuns) {
      for (const v of d.eval.violations) {
        const id = v.instanceIds[0]!;
        const o = out[id]!;
        if (v.rule === 'DRY_NO_TUMBLE') {
          if (SHAPE_RANK.shrunk > SHAPE_RANK[o.shape]) o.shape = 'shrunk';
          o.ruined = true;
        } else {
          bump(id, 'pilled');
        }
      }
    }
    for (const v of this.rackViolations) bump(v.instanceIds[0]!, 'creased');

    return {
      outcome: this.outcome,
      stars,
      completed: !jam && stars >= 1,
      totalTimeMs: this.endT,
      perLoad: this.washes.map((w) => w.eval),
      perDryerRun: this.dryerRuns.map((d) => d.eval),
      rackViolations: [...this.rackViolations],
      consequences: out,
    };
  }
}

export function winterReplay(defs: Record<string, ItemDef>, level: LevelDef, events: RunEvent[], cfg: Config): WinterResult {
  const sim = new WinterSim(defs, level, cfg);
  for (const ev of events) sim.apply(ev);
  return sim.result();
}
