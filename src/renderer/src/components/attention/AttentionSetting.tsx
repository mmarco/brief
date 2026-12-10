import { useEffect, useRef, useState, type ReactNode } from 'react';
import { ATTENTION_LEVELS, ATTENTION_LABELS, type AttentionLevel } from '../../../../shared/web/attention';
import { Segmented } from '../ui/segmented';
import { InlineAction } from '../ui/button';
import '../../styles/attention.css';

/** Committed value stays visible during writes; failure never looks like a saved choice. */
export function AttentionSetting({
  label,
  heading,
  value,
  provenance,
  onSave,
  onReset,
  explicit = false,
  disabled = false,
  after,
  fullWidth = false,
}: {
  label: string;
  /** Place the reset action beside a visible heading when the setting has its own section. */
  heading?: string;
  value: AttentionLevel;
  provenance?: string;
  explicit?: boolean;
  disabled?: boolean;
  onSave(level: AttentionLevel): Promise<unknown>;
  onReset?: () => Promise<unknown>;
  /** Follows the provenance on its line (the Contact page's " · Attention rules"). */
  after?: ReactNode | undefined;
  /**
   * The sender card's layout (docs/DESIGN.md "Prioritized rows"): sentence-case labels in three equal segments across the
   * full width. Off everywhere else, so the Contact pane and Attention rules keep the Segmented look.
   */
  fullWidth?: boolean | undefined;
}): JSX.Element {
  const [pending, setPending] = useState(false),
    [error, setError] = useState(''),
    alive = useRef(true);
  useEffect(() => {
    alive.current = true;
    return () => {
      alive.current = false;
    };
  }, []);
  const save = (work: () => Promise<unknown>): void => {
    if (pending || disabled) return;
    setPending(true);
    setError('');
    void work()
      .catch((e: unknown) => {
        if (alive.current) setError(e instanceof Error ? e.message : 'Could not save the rule.');
      })
      .finally(() => {
        if (alive.current) setPending(false);
      });
  };
  const showMeta = Boolean(provenance || (onReset && !heading));
  const reset =
    explicit && onReset ? (
      <InlineAction disabled={pending || disabled} onClick={() => save(onReset)}>
        Reset
      </InlineAction>
    ) : null;
  return (
    <div className={`brief-attention-setting${fullWidth ? ' brief-attention-setting--full' : ''}`} aria-busy={pending}>
      {heading ? (
        <div className="brief-attention-setting__heading">
          <h3>{heading}</h3>
          {reset}
        </div>
      ) : null}
      <Segmented
        label={label}
        value={value}
        activateSelected
        options={ATTENTION_LEVELS.map((level) => ({
          value: level,
          label: ATTENTION_LABELS[level],
          disabled: pending || disabled,
        }))}
        onChange={(level) => save(() => onSave(level))}
      />
      {showMeta ? (
        <div className="brief-attention-setting__meta">
          <span>
            {pending ? 'Saving…' : provenance}
            {after}
          </span>
          {heading ? null : reset}
        </div>
      ) : null}
      {pending && !showMeta ? (
        <span role="status" className="brief-cm-meta">
          Saving…
        </span>
      ) : null}
      {error ? (
        <p role="alert" className="brief-cm-error">
          Could not save this rule: {error}
        </p>
      ) : null}
    </div>
  );
}
