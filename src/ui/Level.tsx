// Level screen (GDD 4, 6): top bar, washer, floor, hamper; drag or tap-to-assign;
// Start with the live cost; the skippable spin; then the payoff scene.
import { useCallback, useEffect, useRef, useState } from 'react';
import { useStore } from 'zustand';
import { content, t } from '../content';
import { baseId, type InstanceId } from '../engine';
import { BagSprite, ItemSprite, spriteSize } from '../art/ItemSprite';
import { UiIcon } from '../art/UiIcons';
import { BagPopover, bagDots } from './Bag';
import { useItemDrag, type DropInfo } from './drag';
import { Floor, floorPosFor } from './Floor';
import { Hamper } from './Hamper';
import { bagIds, createLevelStore, type BagId, type LevelStore, type Place } from './levelStore';
import { allRuleIds, CardModal, RulebookModal } from './Modals';
import { Payoff } from './Payoff';
import { abandonedRecord, finishedRecord, type RunMeta } from '../services/runRecord';
import { analytics } from './analytics';
import { DEBUG, readParOverrides, withPar } from './debug';
import { DebugPanel } from './DebugPanel';
import { progressStore } from './progressStore';
import { hrefFor } from './router';
import { Timer } from './Timer';
import { WinterPlay } from './WinterLevel';
import { Washer } from './Washer';

const SPIN_MS = 1500;
const SHAKE_MS = 400;

const prefersReducedMotion = () => window.matchMedia('(prefers-reduced-motion: reduce)').matches;

const asBag = (id: string): BagId | null => (id === 'bag:1' ? 1 : id === 'bag:2' ? 2 : null);

/** Retry restarts with the same seed and a fresh timer: a new store per attempt (GDD 4). */
export function LevelRoute({ id }: { id: string }) {
  const [attempt, setAttempt] = useState(0);
  const level = content.levels.find((l) => l.id === id);
  if (!level) return null;
  const onRetry = () => setAttempt((a) => a + 1);
  // Winter levels have the dryer and the rack (GDD 6.6).
  // Winter levels and the round-2 parallel-washer levels (4-1 to 4-3) share the background-washer screen.
  if (level.flags.dryer || level.flags.parallel) return <WinterPlay key={`${id}:${attempt}`} levelId={id} onRetry={onRetry} />;
  return <LevelPlay key={`${id}:${attempt}`} levelId={id} onRetry={onRetry} />;
}

function LevelPlay({ levelId, onRetry }: { levelId: string; onRetry(): void }) {
  const progress = progressStore();
  const savedCards = useStore(progress, (p) => p.save.seenCards);
  // Debug mode opens every rulebook page, without marking anything as seen in the save.
  const seenCards = DEBUG ? allRuleIds() : savedCards;
  const [store] = useState<LevelStore>(() => {
    const base = content.levels.find((l) => l.id === levelId)!;
    const level = DEBUG ? withPar(base, readParOverrides()[levelId]) : base;
    const p = progress.getState();
    const card = level.tutorialCard && !p.save.seenCards.includes(level.tutorialCard) ? level.tutorialCard : null;
    // Each attempt (including Retry, which mounts a new LevelPlay) is its own run (GDD 15).
    const meta: RunMeta = {
      runId: crypto.randomUUID(),
      playerId: p.save.playerId,
      levelId,
      startedAt: new Date().toISOString(),
      gameVersion: __APP_VERSION__,
    };
    return createLevelStore({
      level,
      defs: content.itemsById,
      cfg: content.config,
      clock: () => performance.now(),
      card,
      onCardSeen: (cardId) => progress.getState().seeCard(cardId),
      onEnd: (payoff, events) => {
        progress.getState().recordRun(levelId, payoff);
        // Debug runs (Solve, par override) would skew the playtest data (GDD 17).
        if (!DEBUG) void analytics().queue(finishedRecord(meta, events, payoff));
      },
      onAbandon: (events, loads) => {
        progress.getState().recordAbandon(levelId);
        if (!DEBUG) void analytics().queue(abandonedRecord(meta, events, loads));
      },
    });
  });
  const s = useStore(store);
  const actions = store.getState();
  const [openBag, setOpenBag] = useState<BagId | null>(null);
  const [quickOpen, setQuickOpen] = useState(false);
  const [shaking, setShaking] = useState<string | null>(null);
  const shakeTimer = useRef<ReturnType<typeof setTimeout>>(undefined);

  // Backgrounding the app pauses the timer (GDD 9.1).
  useEffect(() => {
    const onVisibility = () => store.getState().setHidden(document.visibilityState === 'hidden');
    document.addEventListener('visibilitychange', onVisibility);
    return () => document.removeEventListener('visibilitychange', onVisibility);
  }, [store]);

  // Leaving mid-level (menu button, back, any route change) abandons the run (GDD 4).
  useEffect(() => {
    const onLeave = () => store.getState().abandon();
    window.addEventListener('hashchange', onLeave);
    return () => window.removeEventListener('hashchange', onLeave);
  }, [store]);

  // The spin: 1.5 s, tap to skip, skipped entirely with reduced motion (GDD 9.1).
  useEffect(() => {
    if (s.phase !== 'washing') return;
    if (prefersReducedMotion()) {
      store.getState().finishWash(false);
      return;
    }
    const id = setTimeout(() => store.getState().finishWash(false), SPIN_MS);
    return () => clearTimeout(id);
  }, [s.phase, s.loads.length, store]);

  useEffect(() => () => clearTimeout(shakeTimer.current), []);

  /** A refused move (full bag, item that is not small) shakes the target; no text (GDD 0.2 rule 7). */
  const refuse = useCallback((target: string) => {
    clearTimeout(shakeTimer.current);
    setShaking(target);
    shakeTimer.current = setTimeout(() => setShaking(null), SHAKE_MS);
  }, []);

  const onDrop = useCallback(({ id, to, local }: DropInfo) => {
    const st = store.getState();
    const bag = asBag(id);
    if (bag !== null) {
      // Dropping a bag on the drum puts it in; anywhere else returns it to its slot.
      if (to !== `bag:${bag}`) st.moveBag(bag, to === 'drum' ? 'drum' : 'slot');
      return;
    }
    if (to === 'dryer' || to === 'rack' || (to as string) === 'slots') return;   // winter-only targets, and the bag column takes only bags
    const def = content.itemsById[baseId(id)]!;
    if (!st.place(id, to, to === 'floor' ? floorPosFor(local, spriteSize(def.bulk)) : undefined)) refuse(to);
  }, [store, refuse]);
  const { drag, bind, consumeDragClick } = useItemDrag(onDrop, s.phase === 'playing');

  const onTapItem = (id: InstanceId) => {
    if (!consumeDragClick()) actions.toggleSelect(id);
  };
  const onTapBag = (bag: BagId) => {
    if (consumeDragClick()) return;
    if (s.selected) {
      if (!actions.placeSelected(`bag:${bag}`)) refuse(`bag:${bag}`);
    } else {
      actions.interact();
      setOpenBag(bag);
    }
  };
  const selectedSize = s.selected ? spriteSize(content.itemsById[baseId(s.selected)]!.bulk) : 44;

  if (s.phase === 'payoff' && s.payoff) {
    return <Payoff payoff={s.payoff} levelId={levelId} onRetry={onRetry} debugPar={DEBUG ? s.level.par.seconds : undefined} />;
  }

  const spinning = s.phase === 'washing' ? s.loads.at(-1)! : null;
  const placeButton = (to: Place, key: string, vars: Record<string, number> = {}) => (
    <button
      key={to}
      type="button"
      className="sr-only"
      disabled={!s.selected || s.where[s.selected] === to}
      onClick={() => {
        if (!actions.placeSelected(to)) refuse(to);
      }}
    >
      {t(key, vars)}
    </button>
  );

  return (
    <main className="level" onPointerDownCapture={actions.interact}>
      <header className="top-bar">
        <button
          type="button"
          className="icon-button"
          aria-label={t('level.rulebook')}
          disabled={s.phase !== 'playing' || s.paused || seenCards.length === 0}
          onClick={() => actions.setRulebook(true)}
        >
          <UiIcon name="book" />
        </button>
        <Timer read={s.timeMs} />
        <button
          type="button"
          className="icon-button"
          aria-label={t('level.menu')}
          aria-expanded={quickOpen}
          disabled={s.phase !== 'playing'}
          onClick={() => setQuickOpen((o) => !o)}
        >
          <UiIcon name="gear" />
        </button>
      </header>

      {quickOpen && (
        <div className="quick-backdrop" onClick={() => setQuickOpen(false)}>
          <div className="quick-panel" role="dialog" aria-label={t('level.menu')} onClick={(e) => e.stopPropagation()}>
            <button type="button" className="icon-button round" disabled={s.phase !== 'playing'}
              aria-label={t(s.paused ? 'level.resume' : 'level.pause')}
              onClick={() => {
                actions.setPaused(!s.paused);
                setQuickOpen(false);
              }}>
              <UiIcon name={s.paused ? 'play' : 'pause'} />
            </button>
            <button type="button" className="icon-button round" aria-label={t('level.restart')}
              onClick={() => {
                actions.abandon();
                onRetry();
              }}>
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

      <Washer
        s={s}
        spinning={spinning}
        liftedId={drag?.id ?? null}
        shaking={shaking}
        bind={bind}
        onTap={onTapItem}
        onTapDrum={() => actions.placeSelected('drum')}
        onTapBag={onTapBag}
        onStart={actions.start}
      />
      <Floor
        s={s}
        liftedId={drag?.id ?? null}
        bind={bind}
        onTap={onTapItem}
        onTapFloor={(point) => actions.placeSelected('floor', floorPosFor(point, selectedSize))}
      />
      <Hamper
        s={s}
        liftedId={drag?.id ?? null}
        bind={bind}
        onTap={onTapItem}
        onTapHamper={() => actions.placeSelected('hamper')}
      />

      <div className="sr-only-group">
        {placeButton('drum', 'level.toDrum')}
        {placeButton('floor', 'level.toFloor')}
        {placeButton('hamper', 'level.toHamper')}
        {bagIds(s.level).filter((b) => s.bags[b] !== 'used').map((b) => placeButton(`bag:${b}`, 'level.toBag', { n: b }))}
        {/* Bags move only by dragging on screen; these hidden buttons keep it possible without a pointer. */}
        {bagIds(s.level).filter((b) => s.bags[b] === 'slot' || s.bags[b] === 'drum').map((b) => (
          <button key={`move${b}`} type="button" className="sr-only"
            onClick={() => actions.moveBag(b, s.bags[b] === 'drum' ? 'slot' : 'drum')}>
            {t(s.bags[b] === 'drum' ? 'level.bagFromDrum' : 'level.bagToDrum')}
          </button>
        ))}
      </div>

      {drag && (() => {
        // A 28 px drum chip lifts out at its full sprite size.
        const bag = asBag(drag.id);
        const size = bag !== null ? 56 : spriteSize(content.itemsById[baseId(drag.id)]!.bulk);
        return (
          <div className="drag-ghost" style={{ left: drag.at.x - size / 2, top: drag.at.y - size / 2 }} aria-hidden="true">
            {bag !== null
              ? <BagSprite size={size} filled={bagDots(s.bagOrder[bag]).length} slots={content.config.bagBulkCap / 2} />
              : <ItemSprite def={content.itemsById[baseId(drag.id)]!} size={size} />}
          </div>
        );
      })()}

      {openBag !== null && s.phase === 'playing' && (
        <BagPopover
          s={s}
          bag={openBag}
          onTakeOut={(id) => actions.place(id, 'floor')}
          onClose={() => setOpenBag(null)}
        />
      )}

      {spinning && (
        <button type="button" className="wash-overlay" onClick={() => actions.finishWash(true)}>
          <span className="sr-only">{t('level.skip')}</span>
        </button>
      )}

      {s.phase === 'card' && s.card && <CardModal id={s.card} onDismiss={actions.dismissCard} />}
      {s.rulebookOpen && <RulebookModal seenCards={seenCards} onClose={() => actions.setRulebook(false)} />}
      {DEBUG && <DebugPanel store={store} s={s} basePar={content.levels.find((l) => l.id === levelId)!.par.seconds} />}
    </main>
  );
}
