/**
 * Status Mark (docs/DESIGN.md): an 8px square and a Small label, wherever a
 * source, account or job reports its state. Filled Ink is connected, half
 * filled is working, hollow Muted is off, filled Error is failed, and a
 * missing macOS permission is Rubric text that names it. Never a tinted pill,
 * never green, never an abbreviation.
 */
import './ui/ui.css';

export type StatusMarkKind = 'on' | 'busy' | 'off' | 'err' | 'need';

export function StatusMark({
  kind,
  children,
  testId,
}: {
  kind: StatusMarkKind;
  children: React.ReactNode;
  testId?: string | undefined;
}): JSX.Element {
  return (
    <span className={`brief-status-mark brief-status-mark--${kind}`} data-status={kind} data-testid={testId}>
      <i className="brief-status-mark__square" aria-hidden="true" />
      <span className="brief-status-mark__label">{children}</span>
    </span>
  );
}
