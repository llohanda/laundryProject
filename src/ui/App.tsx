import { useState } from 'react';
import { useStore } from 'zustand';
import { content, t } from '../content';
import { UiIcon } from '../art/UiIcons';
import { GameFrame } from './GameFrame';
import { LevelRoute } from './Level';
import { LevelMap } from './LevelMap';
import { DEBUG, debugUnlocked } from './debug';
import { progressStore, unlockedLevels } from './progressStore';
import { hrefFor, useRoute } from './router';
import type { SaveData } from '../services/storage';

/** Derived unlocks; debug mode also opens every level but the last (GDD 8, 17). */
function openLevels(save: SaveData): Set<string> {
  const open = unlockedLevels(content.levels, save);
  return DEBUG ? debugUnlocked(content.levels, open) : open;
}

/** Logo, Play, and on first launch the one-line consent note (GDD 16.3, 17). */
function Boot() {
  const consent = useStore(progressStore(), (p) => p.save.consent);
  const setConsent = useStore(progressStore(), (p) => p.setConsent);
  return (
    <main className="screen boot">
      <h1>{t('app.title')}</h1>
      <a className="button" href={hrefFor({ name: 'levels' })}>{t('boot.play')}</a>
      {consent === 'unset' && (
        <div className="consent" role="region" aria-label={t('settings.consent')}>
          <p>{t('consent.text')}</p>
          <div className="row">
            <button type="button" className="button small" onClick={() => setConsent('yes')}>{t('consent.ok')}</button>
            <button type="button" className="button small secondary" onClick={() => setConsent('no')}>{t('consent.no')}</button>
          </div>
        </div>
      )}
    </main>
  );
}

/** 12 levels on one winding path; locked ones dimmed, best stars shown, any unlocked level replayable (GDD 17). */
function LevelSelect() {
  const save = useStore(progressStore(), (p) => p.save);
  const open = openLevels(save);
  return (
    <main className="screen level-select">
      <div className="screen-head">
        <h1>{t('levelSelect.title')}</h1>
        <a className="icon-button dark" href={hrefFor({ name: 'settings' })} aria-label={t('settings.title')}>
          <UiIcon name="gear" />
        </a>
      </div>
      <LevelMap save={save} open={open} />
      <a className="back" href={hrefFor({ name: 'boot' })}>{t('nav.back')}</a>
    </main>
  );
}

/** Consent toggle, reset progress, version (GDD 16.3, 17). */
function Settings() {
  const reset = useStore(progressStore(), (p) => p.reset);
  const persisted = useStore(progressStore(), (p) => p.persisted);
  const consent = useStore(progressStore(), (p) => p.save.consent);
  const setConsent = useStore(progressStore(), (p) => p.setConsent);
  const [confirming, setConfirming] = useState(false);
  return (
    <main className="screen settings">
      <h1>{t('settings.title')}</h1>
      <label className="toggle">
        <input type="checkbox" checked={consent === 'yes'} onChange={(e) => setConsent(e.target.checked ? 'yes' : 'no')} />
        <span>{t('settings.consent')}</span>
      </label>
      {confirming
        ? (
          <div className="confirm">
            <p>{t('settings.resetConfirm')}</p>
            <div className="row">
              <button type="button" className="button" onClick={() => { reset(); setConfirming(false); }}>
                {t('settings.resetYes')}
              </button>
              <button type="button" className="button secondary" onClick={() => setConfirming(false)}>
                {t('settings.resetNo')}
              </button>
            </div>
          </div>
        )
        : <button type="button" className="button secondary" onClick={() => setConfirming(true)}>{t('settings.reset')}</button>}
      {!persisted && <p className="note">{t('settings.notSaved')}</p>}
      <p className="version">{t('settings.version', { v: __APP_VERSION__ })}</p>
      {DEBUG && <DebugInfo />}
      <a className="back" href={hrefFor({ name: 'levels' })}>{t('nav.back')}</a>
    </main>
  );
}

/** Debug only: who this browser is in the `runs` table, to filter your own runs out. */
function DebugInfo() {
  const save = useStore(progressStore(), (p) => p.save);
  return (
    <div className="debug-info">
      <p>Debug mode: runs are not uploaded.</p>
      <p>player_id <code>{save.playerId}</code></p>
      <p>consent {save.consent}</p>
    </div>
  );
}

/** A locked level's URL shows the level select instead (GDD 8). */
function LevelOrSelect({ id }: { id: string }) {
  const save = useStore(progressStore(), (p) => p.save);
  if (!openLevels(save).has(id)) return <LevelSelect />;
  return <LevelRoute key={id} id={id} />;
}

export function App() {
  const route = useRoute();
  return (
    <GameFrame>
      {route.name === 'boot' && <Boot />}
      {route.name === 'levels' && <LevelSelect />}
      {route.name === 'settings' && <Settings />}
      {route.name === 'level' && <LevelOrSelect key={route.id} id={route.id} />}
    </GameFrame>
  );
}
