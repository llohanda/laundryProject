// In-level debug panel (GDD 17), shown only with ?debug=1: Solve, par override, and the
// engine's live view of the drum (weights, wet bulk, violations) plus each washed load.
import { useState } from 'react';
import { content } from '../content';
import { evaluateLoad, type DryerEval, type LoadEval } from '../engine';
import { readParOverrides, solve, solveWinter, writeParOverride } from './debug';
import { drumLoad, type LevelState, type LevelStore } from './levelStore';
import { dryerPreview, washerPreview, type WinterState, type WinterStore } from './winterStore';

const secs = (ms: number) => `${(ms / 1000).toFixed(1)}s`;

function LoadLine({ label, e }: { label: string; e: LoadEval }) {
  return (
    <li>
      <b>{label}</b> W{e.weight} B{e.dryBulk} wet {e.wetBulkTenths / 10} {e.zone}
      {e.jam && <span className="bad"> JAM</span>} +{secs(e.cycleCostMs)}
      {e.illegal.length > 0 && <span className="bad"> illegal: {e.illegal.join(', ')}</span>}
      {e.violations.length === 0
        ? <span className="ok"> clean</span>
        : (
          <ul>
            {e.violations.map((v, i) => (
              <li key={i} className={v.severity}>{v.rule} ({v.severity}): {v.instanceIds.join(' ')}</li>
            ))}
          </ul>
        )}
    </li>
  );
}

export function DebugPanel({ store, s, basePar }: { store: LevelStore; s: LevelState; basePar: number }) {
  const [open, setOpen] = useState(false);
  const [par, setPar] = useState(() => String(readParOverrides()[s.level.id] ?? ''));
  const { itemsById: defs, config: cfg } = content;
  const opts = { smallItemLoss: s.level.flags.smallItemLoss };
  const current = drumLoad(s);
  const live = current.items.length + current.bags.length > 0 ? evaluateLoad(defs, current, cfg, opts) : null;

  if (!open) {
    return <button type="button" className="debug-toggle" onClick={() => setOpen(true)}>debug</button>;
  }
  const savePar = (value: string) => {
    setPar(value);
    const n = Number(value);
    writeParOverride(s.level.id, value.trim() && Number.isInteger(n) && n > 0 ? n : null);
  };
  return (
    <div className="debug-panel">
      <div className="debug-row">
        <b>{s.level.id}</b>
        <button type="button" disabled={s.loads.length > 0 || (s.phase !== 'playing' && s.phase !== 'card')}
          onClick={() => solve(store)}>Solve</button>
        <label>
          par <input type="number" min="1" inputMode="numeric" placeholder={String(basePar)} value={par}
            onChange={(e) => savePar(e.target.value)} />s
        </label>
        <button type="button" onClick={() => setOpen(false)}>close</button>
      </div>
      <p className="debug-note">
        par {s.level.par.seconds}s now{s.level.par.seconds !== basePar && ` (levels.json ${basePar}s)`}; a new par applies from the next attempt.
      </p>
      <ul className="debug-loads">
        {s.loads.map((load, i) => <LoadLine key={i} label={`load ${i + 1}`} e={evaluateLoad(defs, load, cfg, opts)} />)}
        {live ? <LoadLine label="drum" e={live} /> : <li><b>drum</b> empty</li>}
      </ul>
    </div>
  );
}

function DryerLine({ label, d }: { label: string; d: DryerEval }) {
  return (
    <li>
      <b>{label}</b> wet {d.wetBulkTenths / 10} {d.zone}{d.damp && <span className="bad"> DAMP</span>} {d.slowest} +{secs(d.dryerCostMs)}
      {d.illegal.length > 0 && <span className="bad"> illegal: {d.illegal.join(', ')}</span>}
      {d.violations.length === 0
        ? <span className="ok"> clean</span>
        : <ul>{d.violations.map((v, i) => <li key={i} className={v.severity}>{v.rule} ({v.severity}): {v.instanceIds.join(' ')}</li>)}</ul>}
    </li>
  );
}

/** Winter debug (GDD 17): Solve with the drying plan, par override, and the washer, dryer and rack as the engine sees them. */
export function WinterDebugPanel({ store, s, now, basePar }: { store: WinterStore; s: WinterState; now: number; basePar: number }) {
  const [open, setOpen] = useState(false);
  const [par, setPar] = useState(() => String(readParOverrides()[s.level.id] ?? ''));
  const { sim } = s;
  if (!open) {
    return <button type="button" className="debug-toggle" onClick={() => setOpen(true)}>debug</button>;
  }
  const savePar = (value: string) => {
    setPar(value);
    const n = Number(value);
    writeParOverride(s.level.id, value.trim() && Number.isInteger(n) && n > 0 ? n : null);
  };
  const w = washerPreview(s);
  const d = dryerPreview(s);
  const hanging = Object.entries(sim.hung).filter(([, h]) => h.dryAt > now);
  return (
    <div className="debug-panel">
      <div className="debug-row">
        <b>{s.level.id}</b>
        <button type="button" disabled={sim.washes.length > 0 || (s.phase !== 'playing' && s.phase !== 'card')}
          onClick={() => solveWinter(store)}>Solve</button>
        <label>
          par <input type="number" min="1" inputMode="numeric" placeholder={String(basePar)} value={par}
            onChange={(e) => savePar(e.target.value)} />s
        </label>
        <button type="button" onClick={() => setOpen(false)}>close</button>
      </div>
      <p className="debug-note">
        clock {secs(now)}; washer {sim.washer.running ? `running, done at ${secs(sim.washer.doneAt)}` : 'idle'};
        dryer {sim.dryer.running ? `running, done at ${secs(sim.dryer.doneAt)}${sim.dryer.packed ? ' (packed)' : ''}` : 'idle'};
        finish at {secs(sim.lastFinish(now))}; par {s.level.par.seconds}s
      </p>
      <ul className="debug-loads">
        {sim.washes.map((x, i) => <LoadLine key={`w${i}`} label={`wash ${i + 1}`} e={x.eval} />)}
        {w ? <LoadLine label="drum" e={w} /> : <li><b>drum</b> empty</li>}
        {sim.dryerRuns.map((x, i) => <DryerLine key={`d${i}`} label={`dry ${i + 1}`} d={x.eval} />)}
        {d ? <DryerLine label="dryer" d={d} /> : <li><b>dryer</b> empty</li>}
        <li><b>rack</b> {sim.rackUse(now).spots}/8 spots, {sim.rackUse(now).clips}/8 clips:{' '}
          {hanging.map(([id, h]) => `${id} ${secs(h.dryAt - now)}`).join(', ') || 'empty'}
          {sim.rackViolations.length > 0 && <span className="minor"> creased: {sim.rackViolations.map((v) => v.instanceIds[0]).join(' ')}</span>}
        </li>
      </ul>
    </div>
  );
}

