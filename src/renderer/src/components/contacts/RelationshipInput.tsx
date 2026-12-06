/**
 * Who a person is to the user (add-contact-management): a field with the
 * family, work and personal words to pick from, or the user's own word of up
 * to 40 characters. Always "to you".
 */
import { RELATIONSHIP_GROUPS, RELATIONSHIP_MAX, RELATIONSHIP_WORDS } from '../../../../shared/web/contactManagement.js';
import type { ReactNode } from 'react';
import '../../styles/contact-management.css';

/** The hint under the field, naming a few words of each kind. */
export const RELATIONSHIP_HINT =
  RELATIONSHIP_GROUPS.map(
    ({ group, label }) =>
      `${label}: ${RELATIONSHIP_WORDS.filter((w) => w.group === group)
        .slice(0, 5)
        .map((w) => w.label.toLowerCase())
        .join(', ')}…`,
  ).join(' · ') + ' · or your own word.';

export function RelationshipInput({
  id,
  label,
  value,
  onChange,
  onCommit,
  hint = RELATIONSHIP_HINT,
  action,
  labelAction,
}: {
  id: string;
  label: string;
  value: string;
  onChange(value: string): void;
  /** Called on Enter and on leaving the field, for a rail that saves as it goes. */
  onCommit?: (() => void) | undefined;
  /** The line under the field; the words to pick from by default. */
  hint?: string | undefined;
  /** A control beside the field. */
  action?: ReactNode;
  /** A control at the end of the label's row, such as Contact details' Clear (align-contact-page-with-mocks). */
  labelAction?: ReactNode | undefined;
}): JSX.Element {
  const field = (
    <input
      id={id}
      list={`${id}-words`}
      value={value}
      maxLength={RELATIONSHIP_MAX}
      autoComplete="off"
      data-testid="relationship-input"
      onChange={(e) => onChange(e.target.value)}
      onBlur={() => onCommit?.()}
      onKeyDown={(e) => {
        if (e.key === 'Enter' && onCommit) {
          e.preventDefault();
          onCommit();
        }
      }}
    />
  );
  return (
    <div className="brief-cm-field">
      {labelAction ? (
        <div className="brief-cm-field__label-row">
          <label htmlFor={id}>{label}</label>
          {labelAction}
        </div>
      ) : (
        <label htmlFor={id}>{label}</label>
      )}
      {action ? (
        <div className="brief-cm-field__row">
          {field}
          {action}
        </div>
      ) : (
        field
      )}
      <datalist id={`${id}-words`}>
        {RELATIONSHIP_WORDS.map((word) => (
          <option key={word.kind} value={word.label} />
        ))}
      </datalist>
      <p className="brief-cm-hint">{hint}</p>
    </div>
  );
}
