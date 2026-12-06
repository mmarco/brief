/**
 * A group's level as three 8px squares (add-contact-management, DESIGN.md
 * "Status Mark"): three filled for Forward, two for Usual, one for Quiet.
 * Ink, never a color; the level's name is its accessible label.
 */
import { LEVEL_LABEL, LEVEL_MARKS, type ContactLevel } from '../../../shared/web/contactManagement.js';
import '../styles/contact-management.css';

export function LevelMark({
  level,
  labelled = false,
}: {
  level: ContactLevel;
  labelled?: boolean | undefined;
}): JSX.Element {
  const filled = LEVEL_MARKS[level];
  return (
    <span className="brief-level" role="img" aria-label={`Level: ${LEVEL_LABEL[level]}`} data-level={level}>
      <span className="brief-level__marks" aria-hidden="true">
        {[1, 2, 3].map((n) => (
          <i key={n} className={n <= filled ? 'brief-level__square brief-level__square--on' : 'brief-level__square'} />
        ))}
      </span>
      {labelled ? (
        <span className="brief-level__label" aria-hidden="true">
          {LEVEL_LABEL[level]}
        </span>
      ) : null}
    </span>
  );
}
