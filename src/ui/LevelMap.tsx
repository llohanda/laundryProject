// Level select as one winding path (GDD 17): levels are numbered 1 to 18 from the bottom up,
// linked by a dotted trail that lights up as far as the player has unlocked. Level ids stay
// "tutorial-index" internally (routes, saves, content); only the shown number is continuous.
import { useLayoutEffect, useRef } from 'react';
import { content, t } from '../content';
import type { LevelDef } from '../engine';
import type { SaveData } from '../services/storage';
import { levelProgress } from './progressStore';
import { hrefFor } from './router';

const WIDTH = 360;
const STEP = 96;     // vertical distance between two levels
const SWING = 92;    // how far the path weaves left and right of centre
const TOP = 64;
const BOTTOM = 72;

type Point = { x: number; y: number };

function spots(count: number): { height: number; points: Point[] } {
  const height = TOP + (count - 1) * STEP + BOTTOM;
  const points = Array.from({ length: count }, (_, i) => ({
    x: Math.round(WIDTH / 2 + SWING * Math.sin((i * Math.PI) / 3)),
    y: height - BOTTOM - i * STEP,
  }));
  return { height, points };
}

/** One smooth cubic per pair of neighbours (Catmull-Rom), so each stretch can be coloured on its own. */
function segments(points: Point[]): string[] {
  return points.slice(0, -1).map((p1, i) => {
    const p0 = points[i - 1] ?? p1;
    const p2 = points[i + 1]!;
    const p3 = points[i + 2] ?? p2;
    const c1 = { x: p1.x + (p2.x - p0.x) / 6, y: p1.y + (p2.y - p0.y) / 6 };
    const c2 = { x: p2.x - (p3.x - p1.x) / 6, y: p2.y - (p3.y - p1.y) / 6 };
    return `M${p1.x} ${p1.y} C${c1.x} ${c1.y} ${c2.x} ${c2.y} ${p2.x} ${p2.y}`;
  });
}

function MiniStars({ n }: { n: number }) {
  return (
    <span className="map-stars" aria-hidden="true">
      {[1, 2, 3].map((k) => (
        <svg key={k} width="14" height="14" viewBox="0 0 24 24">
          <path d="M12 2.5 L14.9 8.6 L21.5 9.3 L16.5 13.8 L17.9 20.4 L12 17 L6.1 20.4 L7.5 13.8 L2.5 9.3 L9.1 8.6 Z"
            fill={n >= k ? '#FFD45C' : 'none'} stroke="currentColor" strokeWidth="2" strokeLinejoin="round" />
        </svg>
      ))}
    </span>
  );
}

function Lock() {
  return (
    <span className="map-lock" aria-hidden="true">
      <svg width="12" height="12" viewBox="0 0 24 24">
        <rect x="5" y="11" width="14" height="10" rx="2" fill="currentColor" />
        <path d="M8 11 V8 A4 4 0 0 1 16 8 V11" fill="none" stroke="currentColor" strokeWidth="3" />
      </svg>
    </span>
  );
}

export function LevelMap({ save, open }: { save: SaveData; open: Set<string> }) {
  const levels: LevelDef[] = content.levels;
  const { height, points } = spots(levels.length);
  const paths = segments(points);
  // The next level to beat pulses; with everything beaten, the view rests on the last level.
  const current = levels.findIndex((l) => open.has(l.id) && !levelProgress(save, l.id).completed);
  const focus = current >= 0 ? current : levels.length - 1;
  const scroller = useRef<HTMLDivElement>(null);

  useLayoutEffect(() => {
    const el = scroller.current;
    if (el) el.scrollTop = points[focus]!.y - el.clientHeight / 2;
    // Only on arrival; the player scrolls freely afterwards.
  }, []);

  // The winter stretch (levels 13 to 18): night sky with snow above the first winter level (GDD 17).
  const firstWinter = levels.findIndex((l) => l.tutorial >= 5);
  const snowTo = firstWinter >= 0 ? points[firstWinter]!.y + STEP / 2 : 0;

  return (
    <div className="map" ref={scroller}>
      <div className="map-canvas" style={{ height }}>
        {firstWinter >= 0 && (
          <svg className="map-snow" width={WIDTH} height={snowTo} style={{ top: 0, height: snowTo }} aria-hidden="true">
            <defs>
              <linearGradient id="winter-sky" x1="0" y1="0" x2="0" y2="1">
                <stop offset="0" stopColor="#0B1E33" />
                <stop offset="0.85" stopColor="#10294A" />
                <stop offset="1" stopColor="#10294A" stopOpacity="0" />
              </linearGradient>
            </defs>
            <rect width={WIDTH} height={snowTo} fill="url(#winter-sky)" />
            {Array.from({ length: 40 }, (_, k) => (
              <circle key={k} cx={(k * 97) % WIDTH} cy={(k * 61) % Math.max(1, snowTo - 40) + 10} r={1 + (k % 3) * 0.6}
                fill="#EAF2F8" opacity={0.5 + (k % 4) * 0.12} />
            ))}
            <circle cx={points[firstWinter]!.x > WIDTH / 2 ? 60 : WIDTH - 60} cy={points[firstWinter]!.y - 40} r="16" fill="#F3EFD8" />
            <circle cx={(points[firstWinter]!.x > WIDTH / 2 ? 60 : WIDTH - 60) + 7} cy={points[firstWinter]!.y - 45} r="14" fill="#0E2442" />
          </svg>
        )}
        <svg className="map-path" width={WIDTH} height={height} aria-hidden="true">
          {paths.map((d, i) => <path key={`road${i}`} d={d} className="road" />)}
          {paths.map((d, i) => (
            <path key={`trail${i}`} d={d} className={`trail${open.has(levels[i + 1]!.id) ? ' walked' : ''}`} />
          ))}
        </svg>
        <ol className="map-nodes">
          {levels.map((l, i) => {
            const n = i + 1;
            const best = levelProgress(save, l.id).bestStars;
            const { x, y } = points[i]!;
            return (
              <li key={l.id} style={{ left: x, top: y }}>
                {open.has(l.id)
                  ? (
                    <a className={`map-node${i === current ? ' current' : ''}${l.tutorial >= 5 ? ' winter' : ''}`} href={hrefFor({ name: 'level', id: l.id })}
                      aria-label={`${t('levelSelect.level', { n })}, ${t('payoff.stars', { n: best })}`}>
                      {n}
                    </a>
                  )
                  : (
                    <span className={`map-node locked${l.tutorial >= 5 ? ' winter' : ''}`} aria-disabled="true" aria-label={t('levelSelect.locked', { n })}>
                      {n}
                      <Lock />
                    </span>
                  )}
                {open.has(l.id) && i !== current && <MiniStars n={best} />}
              </li>
            );
          })}
        </ol>
      </div>
    </div>
  );
}
