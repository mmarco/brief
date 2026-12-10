/**
 * The import entry under an app row while its source imports
 * (show-import-progress D8, docs/DESIGN.md "Import entry"): the import's steps
 * as Status Marks, the reach ruler for a date-ordered walk, and Small facts.
 * Built from the view model in lib/settingsBrands.ts, which holds every word.
 */
import { StatusMark, type StatusMarkKind } from '../StatusMark';
import type { ImportEntryView, ImportStepView } from '../../lib/settingsBrands';

const MARK: Record<ImportStepView['state'], StatusMarkKind> = { done: 'on', now: 'busy', next: 'off', failed: 'err' };

/** Where `at` falls between `from` and `to`, in percent, clamped to the ruler. */
const percent = (at: number, from: number, to: number): number =>
  to > from ? Math.min(100, Math.max(0, ((at - from) / (to - from)) * 100)) : 0;

function Reach({ reach }: { reach: NonNullable<ImportEntryView['reach']> }): JSX.Element {
  const left = percent(reach.filled.from, reach.from, reach.to);
  const right = percent(reach.filled.to, reach.from, reach.to);
  // The label sits at the edge the walk is moving: the left edge going back, the right edge going forward.
  const edge = left > 0 ? left : right;
  return (
    <div className="settings-reach" role="img" aria-label={reach.label}>
      <div className="settings-reach__track">
        <span className="settings-reach__fill" style={{ left: `${left}%`, width: `${right - left}%` }} />
      </div>
      <p className="settings-reach__label" aria-hidden="true">
        <span style={{ left: `${edge}%`, transform: `translateX(-${edge}%)` }}>{reach.label}</span>
      </p>
    </div>
  );
}

export function ImportEntry({
  view,
  testId,
  stateNames,
}: {
  view: ImportEntryView;
  testId?: string | undefined;
  /**
   * The words of each step state for a screen reader. When given, each step says its state in visually hidden text,
   * and the current step has `aria-current="step"`. The look does not change.
   */
  stateNames?: Readonly<Record<ImportStepView['state'], string>> | undefined;
}): JSX.Element {
  return (
    <div className="settings-import" data-testid={testId}>
      <ol className="settings-import__steps">
        {view.steps.map((step) => (
          <li
            key={step.label}
            data-state={step.state}
            aria-current={stateNames && step.state === 'now' ? 'step' : undefined}
          >
            <StatusMark kind={MARK[step.state]}>{step.label}</StatusMark>
            {stateNames ? <span className="brief-visually-hidden">{`, ${stateNames[step.state]}`}</span> : null}
            {step.detail ? <span className="settings-import__detail">{step.detail}</span> : null}
          </li>
        ))}
      </ol>
      {view.reach ? <Reach reach={view.reach} /> : null}
      {view.facts.length ? <p className="settings-import__facts">{view.facts.join(' · ')}</p> : null}
    </div>
  );
}
