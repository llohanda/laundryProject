// Debug cheatsheet on the result screen (GDD 17), shown only with ?debug=1: the level's par solution
// wash by wash (with the winter drying plan), then every rule the run just broke.
// Debug text is developer-only and stays in English rather than strings.en.json.
import { content } from '../content';
import type { Violation } from '../engine';
import { ItemSprite } from '../art/ItemSprite';
import type { Payoff } from './levelStore';
import type { WinterPayoff } from './winterStore';

const SIZE = 22;

function Items({ ids }: { ids: readonly string[] }) {
  return (
    <span className="cheat-items">
      {ids.map((id, i) => {
        const def = content.itemsById[id]!;
        return <span key={`${id}${i}`} title={def.name}><ItemSprite def={def} size={SIZE} /></span>;
      })}
    </span>
  );
}

function Bags({ bags }: { bags: readonly (readonly string[])[] }) {
  return <>{bags.map((b, i) => <span key={i} className="cheat-bag">bag <Items ids={b} /></span>)}</>;
}

function Broken({ label, violations }: { label: string; violations: readonly Violation[] }) {
  return (
    <li>
      <b>{label}</b>{' '}
      {violations.length === 0
        ? <span className="ok">clean</span>
        : violations.map((v, i) => (
          <span key={i} className={v.severity}>{v.rule} ({v.severity}): {v.instanceIds.join(' ')}; </span>
        ))}
    </li>
  );
}

export function Cheatsheet({ levelId, payoff }: { levelId: string; payoff: Payoff }) {
  const level = content.levels.find((l) => l.id === levelId)!;
  const winter = (payoff as Partial<WinterPayoff>).winter;
  return (
    <section className="cheatsheet" aria-label="debug cheatsheet" onClick={(e) => e.stopPropagation()}>
      <h2>Cheatsheet: par {level.par.seconds}s, {level.par.solution.length} wash{level.par.solution.length > 1 ? 'es' : ''}</h2>
      <ol>
        {level.par.solution.map((wash, k) => (
          <li key={k}>
            <div><b>wash</b> <Items ids={wash.items} /> <Bags bags={wash.bags} /></div>
            {wash.dryer && (wash.dryer.items.length + wash.dryer.bags.length > 0) && (
              <div><b>dryer</b> <Items ids={wash.dryer.items} /> <Bags bags={wash.dryer.bags} /></div>
            )}
            {wash.rack && wash.rack.length > 0 && <div><b>rack</b> <Items ids={wash.rack} /></div>}
          </li>
        ))}
      </ol>
      <h2>This run</h2>
      <ul>
        {payoff.perLoad.map((e, i) => <Broken key={`w${i}`} label={`wash ${i + 1}`} violations={e.violations} />)}
        {winter?.perDryerRun.map((d, i) => (
          <Broken key={`d${i}`} label={`dry ${i + 1}${d.damp ? ' (damp)' : ''}`} violations={d.violations} />
        ))}
        {winter && level.flags.rack && <Broken label="rack" violations={winter.rackViolations} />}
      </ul>
    </section>
  );
}
