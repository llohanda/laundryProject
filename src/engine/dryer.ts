// Dryer, rack and the winter par schedule (GDD 6.6, 7.8, 9.5 to 9.7). Port of `dryer_eval`, `rack_spots`,
// `winter_schedule` and `winter_par_seconds` in tools/verify_gdd.py. Integer arithmetic only.
import { defOf, evaluateLoad } from './evaluate';
import type { Config, DryerEval, DryerZone, DryTime, IllegalCode, ItemDef, LevelDef, LoadInput, Violation } from './types';

const DRY_RANK: Record<DryTime, number> = { quick: 0, normal: 1, slow: 2 };

/** good up to a third, heavy to two thirds, packed to full, 'over' beyond (GDD 6.6). */
export function dryerZoneOf(wetBulkTenths: number, cfg: Config): DryerZone | 'over' {
  if (wetBulkTenths > cfg.dryerWetBulkTenths) return 'over';
  if (wetBulkTenths > cfg.dryerHeavyTenths) return 'packed';
  if (wetBulkTenths > cfg.dryerGoodTenths) return 'heavy';
  return 'good';
}

/** base[slowest] + 5 ms per tenth up to a third + 40 ms per tenth above it (GDD 9.5). */
export function dryerCostMs(wetBulkTenths: number, slowest: DryTime, cfg: Config): number {
  return cfg.dryerBaseMs[slowest]
    + cfg.dryerMsPerTenth * Math.min(wetBulkTenths, cfg.dryerGoodTenths)
    + cfg.dryerExtraMsPerTenth * Math.max(0, wetBulkTenths - cfg.dryerGoodTenths);
}

export function slowestOf(defs: ItemDef[]): DryTime {
  return defs.reduce<DryTime>((s, d) => (DRY_RANK[d.dryTime] > DRY_RANK[s] ? d.dryTime : s), 'quick');
}

/** Everything in the dryer at its Start: loose items and closed bags (GDD 7.8). */
export function evaluateDryer(defs: Record<string, ItemDef>, run: LoadInput, cfg: Config): DryerEval {
  const loose = run.items.map((id) => ({ id, def: defOf(defs, id) }));
  const bags = run.bags.map((bag) => bag.map((id) => ({ id, def: defOf(defs, id) })));
  const contents = [...loose, ...bags.flat()];
  const illegal = new Set<IllegalCode>();
  if (bags.length > cfg.maxBagsPerLoad) illegal.add('BAG_COUNT');
  if (contents.length === 0) illegal.add('EMPTY_LOAD');

  let wetBulkTenths = cfg.bagBulk * cfg.swellTenths.low * bags.length;
  for (const { def } of contents) wetBulkTenths += def.bulk * cfg.swellTenths[def.swell];
  let zone = dryerZoneOf(wetBulkTenths, cfg);
  if (zone === 'over') {
    illegal.add('DRYER_CAPACITY');
    zone = 'packed';
  }
  const slowest = slowestOf(contents.map((x) => x.def));

  const violations: Violation[] = [];
  for (const x of contents) {
    if (x.def.tumble === 'no') violations.push({ rule: 'DRY_NO_TUMBLE', severity: 'fatal', instanceIds: [x.id] });
  }
  for (const x of loose) {
    if (x.def.small) violations.push({ rule: 'DRY_SMALL_LOOSE', severity: 'major', instanceIds: [x.id] });
  }
  return {
    wetBulkTenths,
    zone,
    slowest,
    dryerCostMs: dryerCostMs(wetBulkTenths, slowest, cfg),
    damp: zone === 'packed',
    violations,
    illegal: [...illegal].sort(),
  };
}

/** 0 = the peg hanger (small items), 2 = large (dry bulk over 20), else 1 (GDD 6.6). */
export function rackSpotsFor(def: ItemDef, cfg: Config): 0 | 1 | 2 {
  if (def.small) return 0;
  return def.bulk > cfg.rackLargeBulk ? 2 : 1;
}

/** Like GDD 9.3 with 4 per item (every item is moved twice) and the schedule makespan (GDD 9.7). */
export function winterParSeconds(makespanMs: number, multiplierTenths: number, itemCount: number): number {
  return Math.floor((makespanMs + 100 * multiplierTenths * (4 * itemCount + 10) + 500) / 1000);
}

export interface WinterSchedule {
  makespanMs: number;
  peakSpots: number;
  peakClips: number;
}

/** The par plan with zero decision time (GDD 9.7). */
export function winterSchedule(defs: Record<string, ItemDef>, level: LevelDef, cfg: Config): WinterSchedule {
  let washerFree = 0;
  let dryerFree = 0;
  const hung: { at: number; until: number; spots: number; clips: number }[] = [];
  for (const wash of level.par.solution) {
    const washDone = washerFree + evaluateLoad(defs, wash, cfg).cycleCostMs;
    for (const id of wash.rack ?? []) {
      const def = defOf(defs, id);
      const spots = rackSpotsFor(def, cfg);
      hung.push({ at: washDone, until: washDone + cfg.rackDryMs[def.dryTime], spots, clips: spots === 0 ? 1 : 0 });
    }
    let unload = washDone;
    if (wash.dryer) {
      unload = Math.max(washDone, dryerFree);
      dryerFree = unload + evaluateDryer(defs, wash.dryer, cfg).dryerCostMs;
    }
    washerFree = unload;
  }
  let peakSpots = 0;
  let peakClips = 0;
  for (const t of new Set(hung.map((h) => h.at))) {
    const live = hung.filter((h) => h.at <= t);   // rack items stay until the level ends
    peakSpots = Math.max(peakSpots, live.reduce((n, h) => n + h.spots, 0));
    peakClips = Math.max(peakClips, live.reduce((n, h) => n + h.clips, 0));
  }
  const rackEnd = hung.reduce((m, h) => Math.max(m, h.until), 0);
  return { makespanMs: Math.max(dryerFree, rackEnd, washerFree), peakSpots, peakClips };
}
