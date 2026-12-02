// Winter level screen (GDD 6.6): the washer and the dryer side by side, the drying rack with its peg
// hanger, a lower floor, and the hamper. Machines run on the game clock in the background (GDD 9.4):
// tapping a busy one opens it and skips ahead; a finished wash opens by itself. Wet clothes leave the
// washer one by one (opening bags to take items out), and a wiggle while dragging shakes them out.
import { useCallback, useEffect, useRef, useState, type CSSProperties, type ReactNode } from 'react';
import { useStore } from 'zustand';
import { content, t } from '../content';
import { baseId, type InstanceId, type PlaceTo, type WinterBagId } from '../engine';
import { BagSprite, ItemSprite, spriteSize } from '../art/ItemSprite';
import { UiIcon } from '../art/UiIcons';
import { ui } from '../art/palette';
import { abandonedRecord, finishedRecord, type RunMeta } from '../services/runRecord';
import { analytics } from './analytics';
import { bagDots } from './Bag';
import { DEBUG, readParOverrides, withPar } from './debug';
import { allRuleIds } from './Modals';
import { WinterDebugPanel } from './DebugPanel';
import { useItemDrag, type DropInfo } from './drag';
import { Floor, floorPosFor } from './Floor';
import { Hamper } from './Hamper';
import { ItemButton, type DragBind } from './ItemButton';
import { CardModal, RulebookModal } from './Modals';
import { FillRing } from './Washer';
import { Payoff } from './Payoff';
import { progressStore } from './progressStore';
import { hrefFor } from './router';
import { Timer } from './Timer';
import {
  canStartDryer, canStartWasher, createWinterStore, dryerPreview, washerPreview, winterBagIds,
  type WinterState, type WinterStore,
} from './winterStore';

const CHIP = 28;
const PORT = 140;           // porthole diameter
const CHIP_HIT = 34;        // TODO(GDD-OPEN): porthole chips are 34 px so a full load fits the window (GDD 6.6)
const WINTER_FLOOR = 72;    // the floor is lower in winter (GDD 6.6)
const SPOT_W = 38;          // one rack spot
const SHAKE_MS = 400;

const asBag = (id: string): WinterBagId | null => (id === 'bag:1' ? 1 : id === 'bag:2' ? 2 : null);
/** Every machine time on screen (Start, skip, Finish) uses this one format, so the numbers agree. */
const seconds = (ms: number) => (Math.max(0, ms) / 1000).toFixed(1);

/** The game clock, re-read a few times a second; a finished wash opens on the same beat (GDD 4). */
function useClock(store: WinterStore): number {
  const [now, setNow] = useState(() => store.getState().timeMs());
  useEffect(() => {
    const id = setInterval(() => {
      store.getState().tick();
      setNow(store.getState().timeMs());
    }, 200);
    return () => clearInterval(id);
  }, [store]);
  return now;
}

/**
 * Where chips sit inside a round window of diameter `d`: centred rows of 2 and 3 that stay inside the
 * circle (a full winter wash is at most 8 chips).
 */
export function chipSpots(n: number, d: number): { left: number; top: number }[] {
  const rows = n <= 3 ? [n] : n <= 5 ? [2, n - 2] : n <= 7 ? [2, 3, n - 5] : [3, 3, n - 6];
  const top = d / 2 - (rows.length * CHIP_HIT) / 2;
  return rows.flatMap((k, r) => Array.from({ length: k }, (_, i) => ({
    left: Math.round(d / 2 + (i - (k - 1) / 2) * CHIP_HIT - CHIP_HIT / 2),
    top: Math.round(top + r * CHIP_HIT),
  })));
}

/** Lays chips out inside a porthole's drum (inner diameter `d`). */
function PortholeChips({ d, chips }: { d: number; chips: ((style: CSSProperties) => ReactNode)[] }) {
  const spots = chipSpots(chips.length, d);
  return <>{chips.map((chip, i) => chip({ position: 'absolute', left: spots[i]!.left, top: spots[i]!.top, width: CHIP_HIT, height: CHIP_HIT }))}</>;
}

/** A thin arc around a running machine's door, emptying as it runs. */
function Countdown({ size, left }: { size: number; left: number }) {
  const r = size / 2 - 3;
  const c = 2 * Math.PI * r;
  return (
    <svg className="countdown" width={size} height={size} aria-hidden="true">
      <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke="#F2A81D" strokeWidth="4"
        strokeDasharray={`${Math.max(0, Math.min(1, left)) * c} ${c}`} transform={`rotate(-90 ${size / 2} ${size / 2})`} />
    </svg>
  );
}

/**
 * The Start button of a running machine becomes its skip button, in the same spot (levels 10+): it shows the
 * seconds left and opens the machine, adding exactly the remaining time to the clock (the same as tapping it).
 */
function SkipStart({ remainingMs, label, className = '', onSkip }: { remainingMs: number; label: string; className?: string; onSkip(): void }) {
  return (
    <button type="button" className={`start skip ${className}`} aria-label={t(label, { s: seconds(remainingMs) })}
      onClick={(ev) => { ev.stopPropagation(); onSkip(); }}>
      <svg width="18" height="18" viewBox="0 0 14 14" aria-hidden="true">
        <path d="M1 2 L7 7 L1 12 Z M7 2 L13 7 L7 12 Z" fill="currentColor" />
      </svg>
      <span className="cost">{seconds(remainingMs)}s</span>
    </button>
  );
}

/** The dryer ring (GDD 6.6): wet bulk against the drum, ticks at one and two thirds. */
function DryerRing({ size, wetBulkTenths, zone }: { size: number; wetBulkTenths: number; zone: string }) {
  const cap = content.config.dryerWetBulkTenths;
  const r = size / 2 - 5;
  const c = 2 * Math.PI * r;
  const color = zone === 'good' ? ui.ringGood : zone === 'heavy' ? ui.ringTight : ui.ringOver;
  const tick = (f: number) => {
    const a = -Math.PI / 2 + f * 2 * Math.PI;
    const p = (rr: number) => `${size / 2 + rr * Math.cos(a)} ${size / 2 + rr * Math.sin(a)}`;
    return `M${p(r - 6)} L${p(r + 6)}`;
  };
  return (
    <svg className={`fill-ring dryer-ring zone-${zone}`} width={size} height={size} aria-hidden="true">
      <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={ui.ringTrack} strokeWidth="7" />
      <circle cx={size / 2} cy={size / 2} r={r} fill="none" stroke={color} strokeWidth="7" className="fill-arc"
        strokeDasharray={`${Math.min(1, wetBulkTenths / cap) * c} ${c}`} transform={`rotate(-90 ${size / 2} ${size / 2})`} />
      <path d={`${tick(1 / 3)} ${tick(2 / 3)}`} stroke={ui.bg} strokeWidth="2.5" strokeLinecap="round" />
    </svg>
  );
}

function WetChip({ id, s, liftedId, bind, onTap, style }: {
  id: InstanceId; s: WinterState; liftedId: string | null; bind: DragBind; onTap(id: InstanceId): void; style?: CSSProperties;
}) {
  const def = content.itemsById[baseId(id)]!;
  const hit = 44;
  return (
    <button
      type="button"
      className={`item wet${s.selected === id ? ' selected' : ''}${liftedId === id ? ' lifted' : ''}${s.sim.shaken.has(id) ? ' shaken' : ''}`}
      aria-label={t('level.wet', { name: def.name })}
      aria-pressed={s.selected === id}
      style={{ width: hit, height: hit, ...style }}
      {...bind(id, spriteSize(def.bulk))}
      onClick={(e) => {
        e.stopPropagation();
        onTap(id);
      }}
    >
      <ItemSprite def={def} size={CHIP} wet />
    </button>
  );
}

function BagButton({ s, bag, size, liftedId, shaking, bind, onTap, style }: {
  s: WinterState; bag: WinterBagId; size: number; liftedId: string | null; shaking: string | null;
  bind: DragBind; onTap(bag: WinterBagId): void; style?: CSSProperties;
}) {
  const items = s.sim.bagItems[bag];
  const dots = bagDots(items);
  const hit = Math.max(44, size);
  const loc = s.sim.bagLoc[bag];
  return (
    <button
      type="button"
      className={`item bag${loc === 'washer' || loc === 'dryer' ? ' wet' : ''}${liftedId === `bag:${bag}` ? ' lifted' : ''}${shaking === `bag:${bag}` ? ' shake' : ''}`}
      aria-label={t('level.bag', { n: bag, k: dots.length })}
      data-drop={loc === 'slot' || loc === 'drum' ? `bag:${bag}` : undefined}
      style={{ width: hit, height: hit, ...style }}
      {...bind(`bag:${bag}`, size)}
      onClick={(e) => {
        e.stopPropagation();
        onTap(bag);
      }}
    >
      <BagSprite size={size} filled={dots.length} slots={content.config.bagBulkCap / 2} contents={dots} />
    </button>
  );
}

/** The bag popover (GDD 6.6): take wet items out one at a time; what stays inside stays bagged. */
function WinterBagPopover({ s, bag, liftedId, bind, onPick, onClose }: {
  s: WinterState; bag: WinterBagId; liftedId: string | null; bind: DragBind;
  onPick(id: InstanceId): void; onClose(): void;
}) {
  const loc = s.sim.bagLoc[bag];
  const wet = loc === 'washer' || loc === 'dryer';
  // Bags themselves move only by dragging (into the drum or dryer, or back to their slot).
  return (
    <div className="popover-backdrop" onClick={onClose}>
      <div className="bag-popover" role="dialog" aria-label={t('level.bagContents', { n: bag })} onClick={(e) => e.stopPropagation()}>
        <div className="bag-popover-items">
          {s.sim.bagItems[bag].map((id) => {
            const def = content.itemsById[baseId(id)]!;
            return (
              <button key={id} type="button" className={`item${liftedId === id ? ' lifted' : ''}`} aria-label={wet ? t('level.wet', { name: def.name }) : def.name}
                style={{ width: 44, height: 44 }} {...bind(id, spriteSize(def.bulk))} onClick={() => onPick(id)}>
                <ItemSprite def={def} size={spriteSize(def.bulk)} wet={wet} />
              </button>
            );
          })}
          {s.sim.bagItems[bag].length === 0 && <BagSprite size={44} filled={0} slots={6} />}
        </div>
        <div className="bag-popover-actions">
          <button type="button" className="icon-button round" aria-label={t('level.close')} onClick={onClose}>
            <svg width="24" height="24" viewBox="0 0 24 24" aria-hidden="true">
              <path d="M6 6 L18 18 M18 6 L6 18" stroke="currentColor" strokeWidth="2.5" strokeLinecap="round" />
            </svg>
          </button>
        </div>
      </div>
    </div>
  );
}

interface MachineProps {
  s: WinterState;
  now: number;
  liftedId: string | null;
  shaking: string | null;
  bind: DragBind;
  onTapItem(id: InstanceId): void;
  onTapBag(bag: WinterBagId): void;
}

function WasherUnit({ s, now, liftedId, shaking, bind, onTapItem, onTapBag, onTap, onStart, onSkip }: MachineProps & {
  onTap(): void; onStart(): void; onSkip(): void;
}) {
  const { sim } = s;
  const running = sim.washer.running;
  const e = washerPreview(s);
  const startable = canStartWasher(s);
  const last = sim.washes.at(-1);
  const left = running && last ? (sim.washer.doneAt - now) / last.eval.cycleCostMs : 0;
  const bagsHere = winterBagIds(s.level).filter((b) => sim.bagLoc[b] === 'drum' || sim.bagLoc[b] === 'washer');
  // The load ring (GDD 6.5) wraps the window while loading; while running, the countdown takes its place.
  const ring = s.level.flags.showFillRing;
  return (
    <div className="winter-machine washer-unit">
      <div className="control-strip">
        {running
          ? <SkipStart remainingMs={sim.washer.doneAt - now} label="level.skipWasher" onSkip={onSkip} />
          : (
            <button type="button" className="start" disabled={!startable}
              aria-label={startable && e ? t('level.startTakes', { s: seconds(e.cycleCostMs) }) : t('level.start')}
              onClick={(ev) => { ev.stopPropagation(); onStart(); }}>
              <UiIcon name="play" size={18} />
              {startable && e && <span className="cost">{seconds(e.cycleCostMs)}s</span>}
            </button>
          )}
      </div>
      <div className="porthole" style={{ width: PORT, height: PORT }}>
        {ring && !running && (
          <FillRing size={PORT} weight={e?.weight ?? 0} dryBulk={e?.dryBulk ?? 0}
            wetBulkTenths={DEBUG ? e?.wetBulkTenths ?? 0 : undefined} />
        )}
        {running && <Countdown size={PORT} left={left} />}
        <div className={`drum${e?.zone === 'overfull' && !running ? ' overfull' : ''}`} data-drop="drum" onClick={onTap}
          role="button" aria-label={running ? t('level.openWasher') : t('level.drum')} style={{ inset: ring ? 11 : 6 }}>
          <div className={`porthole-chips${running ? ' tumbling' : ''}`}>
            <PortholeChips d={PORT - (ring ? 34 : 24)} chips={running
              ? [
                ...last!.load.items.map((id) => (style: CSSProperties) => (
                  <span key={id} className="chip" style={style} aria-hidden="true"><ItemSprite def={content.itemsById[baseId(id)]!} size={CHIP} /></span>
                )),
                ...last!.load.bags.map((_, k) => (style: CSSProperties) => (
                  <span key={`bag${k}`} className="chip" style={style} aria-hidden="true"><span className="chip-bag" /></span>
                )),
              ]
              : [
                ...Object.keys(sim.where).filter((id) => sim.where[id] === 'drum').map((id) => (style: CSSProperties) => (
                  <ItemButton key={id} id={id} def={content.itemsById[baseId(id)]!} size={CHIP} selected={s.selected === id}
                    lifted={liftedId === id} bind={bind} onTap={onTapItem} style={style} />
                )),
                ...Object.keys(sim.where).filter((id) => sim.where[id] === 'washer').map((id) => (style: CSSProperties) => (
                  <WetChip key={id} id={id} s={s} liftedId={liftedId} bind={bind} onTap={onTapItem} style={style} />
                )),
                ...bagsHere.map((b) => (style: CSSProperties) => (
                  <BagButton key={b} s={s} bag={b} size={CHIP + 2} liftedId={liftedId} shaking={shaking} bind={bind} onTap={onTapBag} style={style} />
                )),
              ]} />
          </div>
        </div>
      </div>
    </div>
  );
}

function DryerUnit({ s, now, liftedId, shaking, bind, onTapItem, onTapBag, onTap, onStart, onSkip }: MachineProps & {
  onTap(): void; onStart(): void; onSkip(): void;
}) {
  const { sim } = s;
  const running = sim.dryer.running;
  const d = dryerPreview(s);
  const startable = canStartDryer(s);
  const last = sim.dryerRuns.at(-1);
  const left = running && last ? (sim.dryer.doneAt - now) / last.eval.dryerCostMs : 0;
  const loose = Object.keys(sim.where).filter((id) => sim.where[id] === 'dryer');
  const bagsIn = winterBagIds(s.level).filter((b) => sim.bagLoc[b] === 'dryer');
  return (
    <div className="winter-machine dryer-unit" aria-label={t('level.dryer')}>
      <div className="control-strip">
        {running
          ? <SkipStart remainingMs={sim.dryer.doneAt - now} label="level.skipDryer" className="dryer-start" onSkip={onSkip} />
          : (
            <button type="button" className="start dryer-start" disabled={!startable}
              aria-label={startable && d ? t('level.startDryer', { s: seconds(d.dryerCostMs) }) : t('level.dryer')}
              onClick={(ev) => { ev.stopPropagation(); onStart(); }}>
              <UiIcon name="play" size={18} />
              {startable && d && <span className="cost">{seconds(d.dryerCostMs)}s</span>}
            </button>
          )}
      </div>
      <div className="porthole" style={{ width: PORT, height: PORT }}>
        {!running && <DryerRing size={PORT} wetBulkTenths={d?.wetBulkTenths ?? 0} zone={d?.zone ?? 'good'} />}
        {running && <Countdown size={PORT} left={left} />}
        <div className={`drum dryer-drum${d?.zone === 'packed' && !running ? ' packed' : ''}`} data-drop="dryer" onClick={onTap}
          role="button" aria-label={running ? t('level.openDryer') : t('level.dryer')} style={{ inset: 11 }}>
          <div className={`porthole-chips${running ? ' tumbling' : ''}`}>
            <PortholeChips d={PORT - 34} chips={[
              ...loose.map((id) => (style: CSSProperties) => (running
                ? <span key={id} className="chip" style={style} aria-hidden="true"><ItemSprite def={content.itemsById[baseId(id)]!} size={CHIP - 4} /></span>
                : <WetChip key={id} id={id} s={s} liftedId={liftedId} bind={bind} onTap={onTapItem} style={style} />)),
              ...bagsIn.map((b) => (style: CSSProperties) => (running
                ? <span key={b} className="chip" style={style} aria-hidden="true"><span className="chip-bag" /></span>
                : <BagButton key={b} s={s} bag={b} size={CHIP} liftedId={liftedId} shaking={shaking} bind={bind} onTap={onTapBag} style={style} />)),
            ]} />
          </div>
        </div>
      </div>
    </div>
  );
}

/**
 * The rack (GDD 6.6): 8 spots in hanging order, clips for small items, and the basket for dryer output.
 * Everything hung stays on the rack until the level ends; a dry item just stops looking wet.
 */
function RackUnit({ s, now, onTap }: { s: WinterState; now: number; onTap(): void }) {
  const { sim } = s;
  const hanging = Object.entries(sim.hung)
    .sort((a, b) => a[1].at - b[1].at);
  let spot = 0;
  const onSpots = hanging.filter(([, h]) => h.spots > 0).map(([id, h]) => {
    const x = spot * SPOT_W;
    spot += h.spots;
    return { id, h, x };
  });
  const onPegs = hanging.filter(([, h]) => h.spots === 0);
  const basket = Object.keys(sim.where).filter((id) => sim.where[id] === 'done').length;
  const folded = !s.level.flags.rack;
  return (
    <section className={`rack${folded ? ' folded' : ''}`} data-drop="rack" onClick={onTap}
      aria-label={t('level.rack')} role="button">
      <svg className="rack-frame" width="312" height="94" viewBox="0 0 312 94" aria-hidden="true">
        <path d="M4 10 L308 10 M14 10 L4 92 M298 10 L308 92 M150 10 L140 92 M162 10 L172 92" stroke={'#93A1A1'} strokeWidth="3" strokeLinecap="round" fill="none" />
        {Array.from({ length: content.config.rackSpots }, (_, i) => (
          <circle key={i} cx={SPOT_W * i + SPOT_W / 2 + 4} cy="10" r="2.5" fill={'#93A1A1'} />
        ))}
      </svg>
      {onSpots.map(({ id, h, x }) => {
        const def = content.itemsById[baseId(id)]!;
        const dryness = Math.min(1, Math.max(0, (now - h.at) / (h.dryAt - h.at)));
        const size = h.spots === 2 ? 56 : 36;
        return (
          <span key={id} className="rack-item" style={{ left: x + 4, width: SPOT_W * h.spots }} title={def.name}>
            <span className="hanger" aria-hidden="true" />
            <ItemSprite def={def} size={size} wet={dryness < 1} />
            <span className="dry-bar" style={{ width: `${Math.round(dryness * 100)}%` }} />
          </span>
        );
      })}
      {/* Small items clip onto the rack's end and take no spot (GDD 6.6). */}
      <div className="peg-hanger" aria-label={t('level.pegs')}>
        <div className="pegs">
          {onPegs.map(([id, h]) => (
            <ItemSprite key={id} def={content.itemsById[baseId(id)]!} size={22} wet={h.dryAt > now} />
          ))}
        </div>
      </div>
      <div className="dry-basket" aria-label={t('level.basket', { n: basket })}>
        <svg width="34" height="26" viewBox="0 0 34 26" aria-hidden="true">
          <path d="M2 8 L32 8 L28 24 L6 24 Z" fill="#B98B5B" stroke={ui.outline} strokeWidth="1.5" />
          <path d="M8 8 Q17 0 26 8" fill="none" stroke={ui.outline} strokeWidth="1.5" />
        </svg>
        <span>{basket}</span>
      </div>
      <span className="rack-spots" aria-hidden="true">{sim.rackUse(now).spots}/{content.config.rackSpots}</span>
    </section>
  );
}

export function WinterPlay({ levelId, onRetry }: { levelId: string; onRetry(): void }) {
  const progress = progressStore();
  const savedCards = useStore(progress, (p) => p.save.seenCards);
  // Debug mode opens every rulebook page, without marking anything as seen in the save.
  const seenCards = DEBUG ? allRuleIds() : savedCards;
  const [store] = useState<WinterStore>(() => {
    const base = content.levels.find((l) => l.id === levelId)!;
    const level = DEBUG ? withPar(base, readParOverrides()[levelId]) : base;
    const p = progress.getState();
    const card = level.tutorialCard && !p.save.seenCards.includes(level.tutorialCard) ? level.tutorialCard : null;
    const meta: RunMeta = {
      runId: crypto.randomUUID(),
      playerId: p.save.playerId,
      levelId,
      startedAt: new Date().toISOString(),
      gameVersion: __APP_VERSION__,
    };
    return createWinterStore({
      level,
      defs: content.itemsById,
      cfg: content.config,
      clock: () => performance.now(),
      card,
      onCardSeen: (cardId) => progress.getState().seeCard(cardId),
      onEnd: (payoff, events) => {
        progress.getState().recordRun(levelId, payoff);
        // Debug runs (Solve, par override) would skew the playtest data (GDD 17).
        if (!DEBUG) void analytics().queue(finishedRecord(meta, events, payoff, payoff.violations));
      },
      onAbandon: (events, loads) => {
        progress.getState().recordAbandon(levelId);
        if (!DEBUG) void analytics().queue(abandonedRecord(meta, events, loads));
      },
    });
  });
  const s = useStore(store);
  const actions = store.getState();
  const now = useClock(store);
  const [quickOpen, setQuickOpen] = useState(false);
  const [shaking, setShaking] = useState<string | null>(null);
  const shakeTimer = useRef<ReturnType<typeof setTimeout>>(undefined);

  useEffect(() => {
    const onVisibility = () => store.getState().setHidden(document.visibilityState === 'hidden');
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, [store]);

  // Leaving mid-level abandons the run (GDD 4).
  useEffect(() => {
    const onLeave = () => store.getState().abandon();
    window.addEventListener('hashchange', onLeave);
    return () => window.removeEventListener('hashchange', onLeave);
  }, [store]);

  useEffect(() => () => clearTimeout(shakeTimer.current), []);

  /** A refused move shakes the target; no text (GDD 0.2 rule 7). */
  const refuse = useCallback((target: string) => {
    clearTimeout(shakeTimer.current);
    setShaking(target);
    shakeTimer.current = setTimeout(() => setShaking(null), SHAKE_MS);
  }, []);

  const onDrop = useCallback(({ id, to, local }: DropInfo) => {
    const st = store.getState();
    const bag = asBag(id);
    if (bag !== null) {
      const loc = st.sim.bagLoc[bag];
      if (loc === 'slot' || loc === 'drum') {
        if (to !== `bag:${bag}`) st.moveBag(bag, to === 'drum' ? 'drum' : 'slot');
      } else if (loc === 'washer' && to === 'dryer') {
        if (!st.moveBag(bag, 'dryer')) refuse('dryer');
      } else if (loc === 'dryer' && to === 'drum') {
        st.moveBag(bag, 'washer');
      }
      return;
    }
    if ((to as string) === 'slots') return;   // the bag column only takes bags
    const def = content.itemsById[baseId(id)]!;
    const pos = to === 'floor' ? floorPosFor(local, spriteSize(def.bulk), store.getState().level.flags.dryer ? WINTER_FLOOR : undefined) : undefined;
    if (!st.place(id, to, pos)) refuse(to);
  }, [store, refuse]);
  const onShake = useCallback((id: InstanceId) => {
    store.getState().shake(id);
  }, [store]);
  const { drag, bind, consumeDragClick } = useItemDrag(onDrop, s.phase === 'playing', onShake);

  const onTapItem = (id: InstanceId) => {
    if (!consumeDragClick()) actions.toggleSelect(id);
  };
  const onTapBag = (bag: WinterBagId) => {
    if (consumeDragClick()) return;
    if (s.selected) {
      if (!actions.placeSelected(`bag:${bag}`)) refuse(`bag:${bag}`);
    } else {
      actions.setOpenBag(bag);
    }
  };
  const tapTarget = (to: PlaceTo, open?: 'washer' | 'dryer') => () => {
    if (s.selected) {
      if (!actions.placeSelected(to)) refuse(to);
    } else if (open) {
      actions.unload(open);
    }
  };

  if (s.phase === 'payoff' && s.payoff) {
    return <Payoff payoff={s.payoff} levelId={levelId} onRetry={onRetry} debugPar={DEBUG ? s.level.par.seconds : undefined} />;
  }

  const { sim } = s;
  // Parallel levels (4-1 to 4-3, round 2): the same washer and clock, with no dryer and no rack.
  const hasDryer = !!s.level.flags.dryer;
  const slotBags = winterBagIds(s.level).filter((b) => sim.bagLoc[b] === 'slot');
  const selectedWet = s.selected !== null && sim.isWet(s.selected);
  const placeButton = (to: PlaceTo, key: string, vars: Record<string, number> = {}) => (
    <button key={to} type="button" className="sr-only" disabled={!s.selected}
      onClick={() => { if (!actions.placeSelected(to)) refuse(to); }}>
      {t(key, vars)}
    </button>
  );

  return (
    <main className={`level ${hasDryer ? 'winter' : 'parallel'}`} onPointerDownCapture={actions.interact}>
      <header className="top-bar">
        <button type="button" className="icon-button" aria-label={t('level.rulebook')}
          disabled={s.phase !== 'playing' || s.paused || seenCards.length === 0} onClick={() => actions.setRulebook(true)}>
          <UiIcon name="book" />
        </button>
        <Timer read={s.timeMs} />
        <span className="row">
          <button type="button" className="icon-button" aria-label={t('level.menu')} aria-expanded={quickOpen}
            disabled={s.phase !== 'playing'} onClick={() => setQuickOpen((o) => !o)}>
            <UiIcon name="gear" />
          </button>
        </span>
      </header>

      {quickOpen && (
        <div className="quick-backdrop" onClick={() => setQuickOpen(false)}>
          <div className="quick-panel" role="dialog" aria-label={t('level.menu')} onClick={(e) => e.stopPropagation()}>
            <button type="button" className="icon-button round" disabled={s.phase !== 'playing'}
              aria-label={t(s.paused ? 'level.resume' : 'level.pause')}
              onClick={() => { actions.setPaused(!s.paused); setQuickOpen(false); }}>
              <UiIcon name={s.paused ? 'play' : 'pause'} />
            </button>
            <button type="button" className="icon-button round" aria-label={t('level.restart')}
              onClick={() => { actions.abandon(); onRetry(); }}>
              <UiIcon name="restart" />
            </button>
            <a className="icon-button round" href={hrefFor({ name: 'levels' })} aria-label={t('level.leave')}>
              <UiIcon name="exit" />
            </a>
          </div>
        </div>
      )}

      {s.paused && (
        <button type="button" className="pause-cover" aria-label={t('level.resume')} onClick={() => actions.setPaused(false)}>
          <UiIcon name="play" size={64} />
        </button>
      )}

      <section className="winter-machines">
        <WasherUnit s={s} now={now} liftedId={drag?.id ?? null} shaking={shaking} bind={bind} onTapItem={onTapItem} onTapBag={onTapBag}
          onTap={tapTarget('drum', 'washer')} onStart={() => actions.startWasher()} onSkip={() => actions.unload('washer')} />
        {hasDryer && <DryerUnit s={s} now={now} liftedId={drag?.id ?? null} shaking={shaking} bind={bind} onTapItem={onTapItem} onTapBag={onTapBag}
          onTap={tapTarget('dryer', 'dryer')} onStart={() => actions.startDryer()} onSkip={() => actions.unload('dryer')} />}
        {s.level.bags > 0 && (
          <div className="winter-bag-slots" data-drop="slots">
            {winterBagIds(s.level).map((b) => slotBags.includes(b)
              ? <BagButton key={b} s={s} bag={b} size={40} liftedId={drag?.id ?? null} shaking={shaking} bind={bind} onTap={onTapBag} />
              : <span key={b} className="bag-slot-empty small" aria-hidden="true" />)}
          </div>
        )}
      </section>
      {hasDryer && <RackUnit s={s} now={now} onTap={tapTarget('rack')} />}
      <Floor
        s={s}
        liftedId={drag?.id ?? null}
        bind={bind}
        onTap={onTapItem}
        onTapFloor={(point) => {
          if (!s.selected) return;
          const def = content.itemsById[baseId(s.selected)]!;
          if (!actions.placeSelected('floor', floorPosFor(point, spriteSize(def.bulk), hasDryer ? WINTER_FLOOR : undefined))) refuse('floor');
        }}
      />
      <Hamper s={{ hamperOrder: s.hamperOrder, selected: s.selected, where: sim.where }} liftedId={drag?.id ?? null}
        bind={bind} onTap={onTapItem} onTapHamper={() => { if (s.selected && !actions.placeSelected('hamper')) refuse('hamper'); }} />

      <div className="sr-only-group">
        {placeButton('drum', 'level.toDrum')}
        {hasDryer && placeButton('dryer', 'level.toDryer')}
        {s.level.flags.rack && placeButton('rack', 'level.toRack')}
        {placeButton('floor', 'level.toFloor')}
        {placeButton('hamper', 'level.toHamper')}
        {winterBagIds(s.level).map((b) => placeButton(`bag:${b}`, 'level.toBag', { n: b }))}
        {/* Bags move only by dragging on screen; these hidden buttons keep it possible without a pointer. */}
        {winterBagIds(s.level).filter((b) => sim.bagItems[b].length > 0).map((b) => {
          const loc = sim.bagLoc[b];
          const to = loc === 'slot' ? 'drum' : loc === 'drum' ? 'slot' : loc === 'washer' ? 'dryer' : 'washer';
          const key = loc === 'slot' ? 'level.bagToDrum' : loc === 'drum' ? 'level.bagFromDrum' : loc === 'washer' ? 'level.bagToDryer' : 'level.bagFromDryer';
          return (
            <button key={`move${b}`} type="button" className="sr-only"
              onClick={() => { if (!actions.moveBag(b, to)) refuse(to === 'dryer' ? 'dryer' : `bag:${b}`); }}>
              {t(key)}
            </button>
          );
        })}
        {/* TODO(GDD-OPEN): the hidden shake button for keyboard and screen readers (GDD 6.6, 22.10). */}
        <button type="button" className="sr-only" disabled={!selectedWet}
          onClick={() => s.selected && actions.shake(s.selected)}>{t('level.shakeOut')}</button>
      </div>

      {drag && (() => {
        const bag = asBag(drag.id);
        const size = bag !== null ? 52 : spriteSize(content.itemsById[baseId(drag.id)]!.bulk);
        const wet = bag === null && sim.isWet(drag.id);
        return (
          <div className={`drag-ghost${drag.shaking ? ' shaking' : ''}`} style={{ left: drag.at.x - size / 2, top: drag.at.y - size / 2 }} aria-hidden="true">
            {bag !== null
              ? <BagSprite size={size} filled={bagDots(sim.bagItems[bag]).length} slots={content.config.bagBulkCap / 2} />
              : <ItemSprite def={content.itemsById[baseId(drag.id)]!} size={size} wet={wet} />}
          </div>
        );
      })()}

      {s.openBag !== null && s.phase === 'playing' && (
        <WinterBagPopover s={s} bag={s.openBag} liftedId={drag?.id ?? null} bind={bind}
          onPick={(id) => { actions.setOpenBag(null); actions.toggleSelect(id); }}
          onClose={() => actions.setOpenBag(null)} />
      )}

      {s.phase === 'card' && s.card && <CardModal id={s.card} onDismiss={actions.dismissCard} />}
      {s.rulebookOpen && <RulebookModal seenCards={seenCards} onClose={() => actions.setRulebook(false)} />}
      {DEBUG && <WinterDebugPanel store={store} s={s} now={now} basePar={content.levels.find((l) => l.id === levelId)!.par.seconds} />}
    </main>
  );
}

