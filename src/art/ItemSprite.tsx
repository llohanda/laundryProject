// Code-generated SVG items (GDD 5.4, 18): one silhouette per garment kind on a 48 x 48 grid,
// flat fills, one clean outline for every item, so light and dark garments are the same size.
// Dirty items carry smears; worn socks carry smell lines.
// An ItemOutcome (GDD 13.6) draws the payoff look: tint, shape, ruined ring.
import { useId } from 'react';
import type { ItemDef, ItemOutcome } from '../engine';
import { itemColors, ui } from './palette';

/** Sprite size class by dry bulk (GDD 6.2). */
export function spriteSize(bulk: number): 44 | 56 | 72 {
  if (bulk <= 6) return 44;
  if (bulk <= 20) return 56;
  return 72;
}

export type Kind =
  | 'tee' | 'shirt' | 'hoodie' | 'trousers' | 'jeans' | 'jacket' | 'puffer'
  | 'sock' | 'undies' | 'towel' | 'curtain' | 'duvet' | 'sheet' | 'rag'
  // v0.4 winter items (GDD 18)
  | 'sweater' | 'blouse' | 'beanie' | 'leggings' | 'fleece' | 'tights';

const PREFIX: [string, Kind][] = [
  ['tee_', 'tee'], ['shirt_', 'shirt'], ['hoodie_', 'hoodie'], ['trousers_', 'trousers'], ['jeans_', 'jeans'],
  ['jacket_', 'jacket'], ['puffer_', 'puffer'], ['sock_', 'sock'], ['undies_', 'undies'], ['towel_', 'towel'],
  ['curtain_', 'curtain'], ['duvet_', 'duvet'], ['sheet_', 'sheet'], ['rag_', 'rag'],
  ['sport_tee_', 'tee'], ['flannel_', 'shirt'], ['sweater_', 'sweater'], ['blouse_', 'blouse'], ['beanie_', 'beanie'],
  ['leggings_', 'leggings'], ['fleece_', 'fleece'], ['tights_', 'tights'],
];

export function kindOf(id: string): Kind {
  const hit = PREFIX.find(([p]) => id.startsWith(p));
  if (!hit) throw new Error(`no silhouette for item ${id}`);
  return hit[1];
}

/** Outline of each kind; the outline is also the clip path for stripes, tints and marks. */
const BODY: Record<Kind, string> = {
  tee: 'M16 7 Q24 12 32 7 L43 13 L38 21 L33 18 L33 42 L15 42 L15 18 L10 21 L5 13 Z',
  shirt: 'M17 6 L24 10 L31 6 L43 12 L40 27 L34 25 L34 43 L14 43 L14 25 L8 27 L5 12 Z',
  hoodie: 'M15 10 Q24 1 33 10 L43 16 L41 35 L35 33 L35 44 L13 44 L13 33 L7 35 L5 16 Z',
  trousers: 'M13 4 L35 4 L38 44 L28 44 L24 17 L20 44 L10 44 Z',
  jeans: 'M13 4 L35 4 L38 44 L28 44 L24 17 L20 44 L10 44 Z',
  jacket: 'M16 5 L24 9 L32 5 L43 12 L42 37 L35 36 L35 45 L13 45 L13 36 L6 37 L5 12 Z',
  puffer: 'M14 6 Q24 2 34 6 L45 14 L44 35 L37 34 Q39 40 36 45 L12 45 Q9 40 11 34 L4 35 L3 14 Z',
  sock: 'M16 4 L28 4 L28 26 L38 32 Q43 40 34 43 L21 43 Q13 42 16 34 Z',
  undies: 'M7 14 L41 14 L39 24 Q30 27 27 37 L21 37 Q18 27 9 24 Z',
  towel: 'M6 12 Q24 10 42 12 L42 38 Q24 40 6 38 Z',
  curtain: 'M8 9 L40 9 Q43 26 42 44 L6 44 Q5 26 8 9 Z',
  duvet: 'M5 10 Q24 4 43 10 Q47 24 43 38 Q24 44 5 38 Q1 24 5 10 Z',
  sheet: 'M6 15 L10 15 L10 6 L32 6 L32 15 L42 15 L42 41 L6 41 Z',
  rag: 'M8 10 L14 8 L20 11 L27 8 L34 10 L40 8 L39 16 L41 23 L38 30 L40 38 L33 39 L27 37 L20 40 L13 38 L7 39 L9 31 L6 24 L9 17 Z',
  sweater: 'M16 8 Q24 12 32 8 L43 15 L41 36 L35 34 L35 44 L13 44 L13 34 L7 36 L5 15 Z',
  blouse: 'M17 8 Q24 13 31 8 L42 14 L39 26 L34 24 Q36 34 34 43 L14 43 Q12 34 14 24 L9 26 L6 14 Z',
  beanie: 'M10 30 Q10 11 24 10 Q38 11 38 30 L40 30 L40 38 L8 38 L8 30 Z',
  leggings: 'M15 4 L33 4 L34 44 L27 44 L24 16 L21 44 L14 44 Z',
  fleece: 'M15 6 L24 9 L33 6 L44 13 L42 38 L36 37 L36 45 L12 45 L12 37 L6 38 L4 13 Z',
  tights: 'M14 4 L34 4 L33 14 L30 40 Q30 44 26 44 L25 18 L23 18 L22 44 Q18 44 18 40 L15 14 Z',
};

/** Seams, collars, pockets and folds, drawn thin over the fill. */
const DETAIL: Record<Kind, string> = {
  tee: 'M19 9 Q24 14 29 9',
  shirt: 'M17 6 L21 13 L24 10 L27 13 L31 6 M24 10 L24 43',
  hoodie: 'M19 11 Q24 17 29 11 M17 33 L31 33 L33 41 L15 41 Z',
  trousers: 'M13 9 L35 9 M24 9 L24 17',
  jeans: 'M13 9 L35 9 M24 9 L24 17 M15 9 Q17 15 21 13 M33 9 Q31 15 27 13',
  jacket: 'M24 9 L24 45 M16 5 L20 14 L24 9 L28 14 L32 5 M15 30 L21 30 M27 30 L33 30',
  puffer: 'M4 20 Q24 17 44 20 M4 27 Q24 24 44 27 M11 34 Q24 31 37 34 M12 40 Q24 38 36 40 M24 5 L24 45',
  sock: 'M16 11 L28 11',
  undies: 'M7 18 L41 18',
  towel: 'M6 30 Q24 32 42 30 M6 34 Q24 36 42 34',
  curtain: 'M14 9 Q12 26 13 44 M21 9 Q19 26 20 44 M28 9 Q30 26 29 44 M35 9 Q37 26 36 44',
  duvet: 'M3 24 Q24 21 45 24 M24 7 Q22 24 24 41',
  sheet: 'M6 23 L42 23 M6 32 L42 32 M10 15 L32 15',
  rag: 'M12 14 L16 18 M30 13 L33 17 M14 32 L18 29 M31 33 L35 30',
  sweater: 'M18 9 Q24 14 30 9 M13 40 L35 40 M7 32 L13 31 M41 32 L35 31',
  blouse: 'M19 9 Q24 18 29 9 M16 30 Q24 32 32 30',
  beanie: 'M8 33 L40 33 M16 31 L16 38 M24 31 L24 38 M32 31 L32 38 M21 9 a3 3 0 1 0 6 0 a3 3 0 1 0 -6 0',
  leggings: 'M15 8 L33 8',
  fleece: 'M24 9 L24 45 M20 6 L24 12 L28 6 M13 37 L35 37',
  tights: 'M14 8 L34 8',
};

/** Polyester and other quick-dry synthetics carry a soft sheen: a hint, never a label (GDD 5.4). */
const SHEEN = new Set(['sport_tee_white', 'sport_tee_black', 'fleece_navy', 'leggings_black']);

/** Worn items carry smears and smell lines (GDD 5.4). */
const WORN = new Set(['sock_worn_navy', 'undies_worn']);

/** The curtain hangs from rings, drawn above the outline. */
const CURTAIN_RINGS = [11, 18, 25, 32, 39];

const TINT_FILL: Partial<Record<ItemOutcome['tint'], string>> = {
  pink: ui.bleedPink,
  greyBlue: ui.dyeGreyBlue,
};

interface Props {
  def: ItemDef;
  size: number;
  outcome?: ItemOutcome;
  className?: string;
  /** Wet from the washer (winter levels): darker, with drips (GDD 18). */
  wet?: boolean;
}

/**
 * The standard care-label symbols (ISO 3758) in a 24 x 24 box, black on a white tag like a real label:
 * do not tumble dry is the tumble-dry square with its circle, crossed out corner to corner;
 * hand wash is the wash tub with its water line and a hand reaching in (GDD 5.4).
 */
export function CareSymbol({ kind }: { kind: 'noTumble' | 'handWash' }) {
  return (
    <g fill="none" stroke={ui.outline} strokeLinecap="round" strokeLinejoin="round">
      <rect x="0.75" y="0.75" width="22.5" height="22.5" rx="3" fill="#FFFFFF" strokeWidth="1.5" />
      {kind === 'noTumble'
        ? (
          <>
            <rect x="5" y="5" width="14" height="14" strokeWidth="1.8" />
            <circle cx="12" cy="12" r="5" strokeWidth="1.8" />
            <path d="M3.5 3.5 L20.5 20.5 M20.5 3.5 L3.5 20.5" strokeWidth="2" />
          </>
        )
        : (
          <>
            <path d="M3 11 L5.5 20 L18.5 20 L21 11" strokeWidth="1.8" />
            <path d="M3 11 q1.5 -1.5 3 0 t3 0 t3 0 t3 0 t3 0 t3 0" strokeWidth="1.5" />
            <path d="M9.5 3 L9.5 8 Q8.5 9 9 11 L10.5 15 L14 15 L15 11 Q15.5 9 14.5 8 L14.5 3" fill="#FFFFFF" strokeWidth="1.5" />
            <path d="M11.5 11 L11.5 14.5 M13 11 L13 14.5" strokeWidth="1" />
          </>
        )}
    </g>
  );
}

/** Care-label badges (GDD 5.4): the standard no-tumble-dry and hand-wash symbols, top right, inside the sprite. */
function CareLabels({ def }: { def: ItemDef }) {
  const tags: ('noTumble' | 'handWash')[] = [];
  if (def.tumble === 'no') tags.push('noTumble');
  if (def.handWash) tags.push('handWash');
  return (
    <g className="care-labels">
      {tags.map((tag, i) => (
        <g key={tag} transform={`translate(31 ${i * 17}) scale(${17 / 24})`}>
          <CareSymbol kind={tag} />
        </g>
      ))}
    </g>
  );
}

export function ItemSprite({ def, size, outcome, className, wet }: Props) {
  const kind = kindOf(def.id);
  const colors = itemColors[def.id] ?? { fill: '#CCCCCC' };
  const tintFill = outcome ? TINT_FILL[outcome.tint] : undefined;
  const fill = tintFill ?? colors.fill;
  const dark = def.tier === 'dark';
  const clip = `clip-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const lost = outcome?.shape === 'lost';
  const stretched = outcome?.shape === 'stretched';
  const shrunk = outcome?.shape === 'shrunk';
  const texture = outcome?.texture ?? 'none';

  // A lost small item (sock, underwear, beanie, tights) leaves only an empty peg (drawn by the
  // clothesline); a sock's partner stays on the line (GDD 11, 13.6).
  if (lost && def.small) {
    return <svg width={size} height={size} viewBox="0 0 48 48" aria-hidden="true" className="item-sprite" />;
  }
  const body = BODY[kind];
  const grubby = def.hygiene === 'dirty' || WORN.has(def.id);
  const classes = ['item-sprite', stretched && 'stretched', className].filter(Boolean).join(' ');

  return (
    <svg width={size} height={size} viewBox="0 0 48 48" aria-hidden="true" className={classes} style={{ overflow: 'visible' }}>
      <defs>
        <clipPath id={clip}><path d={body} /></clipPath>
      </defs>
      {outcome?.ruined && <circle className="ruined-ring" cx="24" cy="24" r="26" fill="none" stroke={ui.accent} strokeWidth="2.5" />}
      {/* A no-tumble item that went through the dryer comes out at about half size (GDD 11.1). */}
      <g transform={shrunk ? 'translate(12 14) scale(0.5)' : undefined}>
        {kind === 'curtain' && (
          <g fill="none" stroke={ui.outline} strokeWidth="1.5">
            {CURTAIN_RINGS.map((x) => <circle key={x} cx={x} cy="7" r="2.2" />)}
          </g>
        )}
        <path d={body} fill={fill} />
        <g clipPath={`url(#${clip})`}>
          {colors.stripe && !tintFill && (
            <g stroke={colors.stripe} strokeWidth="2.5">
              {[10, 17, 24, 31, 38].map((x) => <line key={x} x1={x} y1="0" x2={x} y2="48" />)}
            </g>
          )}
          {grubby && (
            // Dirty items read as dirty before washing (GDD 5.4).
            <g fill={ui.dirtMark} opacity="0.55">
              <ellipse cx="17" cy="30" rx="6" ry="3.5" transform="rotate(-20 17 30)" />
              <ellipse cx="31" cy="19" rx="4" ry="2.5" transform="rotate(15 31 19)" />
              <circle cx="28" cy="35" r="1.8" />
            </g>
          )}
          {outcome?.tint === 'smudged' && (
            <g fill={ui.smudgeGrey} opacity="0.6">
              <ellipse cx="18" cy="22" rx="10" ry="6" /><ellipse cx="31" cy="34" rx="9" ry="5" /><ellipse cx="33" cy="14" rx="5" ry="3" />
            </g>
          )}
          {outcome?.tint === 'stained' && (
            <g fill={ui.stain} opacity="0.85">
              <path d="M15 22 q3 -4 6 0 q2 4 -2 5 q-5 1 -4 -5 Z" />
              <circle cx="30" cy="32" r="3.2" /><circle cx="27" cy="17" r="2.4" /><circle cx="20" cy="36" r="1.8" />
            </g>
          )}
          {outcome?.tint === 'lint' && (
            <g fill="#FFFFFF">
              {[[16, 18], [28, 22], [21, 30], [32, 34], [18, 38], [26, 13], [35, 16], [12, 27]].map(([x, y]) => (
                <circle key={`${x}-${y}`} cx={x} cy={y} r="1.3" />
              ))}
            </g>
          )}
          {SHEEN.has(def.id) && (
            <path d="M8 40 L36 8 M14 44 L42 12" stroke="#FFFFFF" strokeOpacity={dark ? 0.22 : 0.6} strokeWidth="3" strokeLinecap="round" />
          )}
          {texture === 'creased' && (
            <path d="M9 18 l5 3 l5 -3 l5 3 l5 -3 l5 3 l5 -3 M11 30 l5 3 l5 -3 l5 3 l5 -3 l5 3" fill="none"
              stroke={dark ? '#FFFFFF' : ui.outline} strokeOpacity="0.7" strokeWidth="1.2" />
          )}
          {wet && (
            <path d={body} fill="#0B1E33" opacity="0.22" />
          )}
        </g>
        <path d={DETAIL[kind]} fill="none" stroke={dark ? '#FFFFFF' : ui.outline} strokeOpacity={dark ? 0.6 : 0.55} strokeWidth="1.2"
          strokeLinecap="round" strokeLinejoin="round" clipPath={`url(#${clip})`} />
        <path d={body} fill="none" stroke={ui.outline} strokeWidth="1.5" strokeLinejoin="round" />
        {texture === 'pilled' && (
          <g fill={ui.outline} opacity="0.75">
            {[[9, 14], [14, 9], [38, 12], [42, 20], [40, 34], [33, 42], [20, 43], [10, 36], [6, 25]].map(([x, y]) => (
              <circle key={`${x}-${y}`} cx={x} cy={y} r="1.4" />
            ))}
          </g>
        )}
        {texture === 'snagged' && (
          <path d="M30 40 q4 6 -2 7 q-5 0 -2 -5 M18 43 L18 47" fill="none" stroke={ui.outline} strokeWidth="1.3" strokeLinecap="round" />
        )}
        {wet && (
          <g fill="#5BA4CF" stroke={ui.outline} strokeWidth="0.6">
            <path d="M16 45 q2 3 0 4 q-2 -1 0 -4 Z" /><path d="M31 46 q2 3 0 4 q-2 -1 0 -4 Z" />
          </g>
        )}
        {WORN.has(def.id) && (
          <g fill="none" stroke={ui.outline} strokeWidth="1.3" strokeLinecap="round" opacity="0.7">
            <path d="M39 15 q-2 -3 0 -6 q2 -3 0 -6" /><path d="M44 17 q-2 -3 0 -6 q2 -3 0 -6" />
          </g>
        )}
      </g>
      <CareLabels def={def} />
    </svg>
  );
}

/** A mesh laundry bag (GDD 5.3, 6.4). Dots show capacity: one filled dot per item inside. */
export function BagSprite({ size, filled, slots, contents = [] }: {
  size: number; filled: number; slots: number; contents?: string[];
}) {
  const clip = `bag-${useId().replace(/[^a-zA-Z0-9_-]/g, '')}`;
  const body = 'M11 14 Q24 10 37 14 L40 40 Q24 46 8 40 Z';
  const dotXs = [16, 24, 32];
  return (
    <svg width={size} height={size} viewBox="0 0 48 48" aria-hidden="true" className="item-sprite">
      <defs><clipPath id={clip}><path d={body} /></clipPath></defs>
      <path d={body} fill={ui.bagFill} />
      <g clipPath={`url(#${clip})`} stroke={ui.outline} strokeOpacity="0.3" strokeWidth="0.8">
        {[-8, 0, 8, 16, 24, 32, 40, 48].map((x) => <line key={`a${x}`} x1={x} y1="10" x2={x + 20} y2="48" />)}
        {[-8, 0, 8, 16, 24, 32, 40, 48].map((x) => <line key={`b${x}`} x1={x + 20} y1="10" x2={x} y2="48" />)}
      </g>
      {Array.from({ length: slots }, (_, i) => {
        const x = dotXs[i % 3]!;
        const y = 24 + Math.floor(i / 3) * 9;
        const color = contents[i];
        return i < filled
          ? <circle key={i} cx={x} cy={y} r="3.4" fill={color ?? ui.outline} stroke={ui.outline} strokeWidth="1" />
          : <circle key={i} cx={x} cy={y} r="3" fill="none" stroke={ui.outline} strokeOpacity="0.35" strokeWidth="1" />;
      })}
      <path d={body} fill="none" stroke={ui.outline} strokeWidth="1.8" strokeLinejoin="round" />
      <path d="M11 14 Q24 5 37 14" fill="none" stroke={ui.outline} strokeWidth="1.5" />
      <circle cx="24" cy="9" r="1.8" fill={ui.accent} stroke={ui.outline} strokeWidth="1" />
    </svg>
  );
}
