import { Fragment, useCallback, useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { Party, partyText, type PartyRow, type PartyValue } from './DetailParts';

type Group = { term: string; values: Array<string | PartyValue>; receiver: boolean };

const RECEIVER_ROLES = new Set(['To', 'Cc', 'Bcc']);

/** Keep each source's order and roles; only repeated receiver labels share a row. */
function groupRows(rows: PartyRow[]): Group[] {
  const groups: Group[] = [];
  const receiverGroups = new Map<string, Group>();
  for (const [term, value] of rows) {
    if (!RECEIVER_ROLES.has(term)) {
      groups.push({ term, values: [value], receiver: false });
      continue;
    }
    let group = receiverGroups.get(term);
    if (!group) {
      group = { term, values: [], receiver: true };
      groups.push(group);
      receiverGroups.set(term, group);
    }
    group.values.push(value);
  }
  return groups;
}

function ReceiverValue({ term, values }: { term: string; values: Array<string | PartyValue> }): JSX.Element {
  const id = useId();
  const valueRef = useRef<HTMLSpanElement>(null);
  const [expanded, setExpanded] = useState(false);
  const [overflows, setOverflows] = useState(false);
  // What the clamp measures: the names shown, so a rename re-measures.
  const text = values.map(partyText).join(', ');

  const measure = useCallback(() => {
    const value = valueRef.current;
    if (!value) return;
    // Measure the two-line shape even while the user is viewing the full list.
    const wasClamped = value.classList.contains('content-inspector__receiver-value--clamped');
    if (!wasClamped) value.classList.add('content-inspector__receiver-value--clamped');
    const clipped = value.scrollHeight > value.clientHeight + 1;
    if (!wasClamped) value.classList.remove('content-inspector__receiver-value--clamped');
    setOverflows(clipped);
    if (!clipped) setExpanded(false);
  }, []);

  useLayoutEffect(measure, [measure, text, expanded]);
  useEffect(() => {
    const parent = valueRef.current?.parentElement;
    const observer = parent && typeof ResizeObserver !== 'undefined' ? new ResizeObserver(measure) : null;
    if (parent) observer?.observe(parent);
    window.addEventListener('resize', measure);
    return () => {
      observer?.disconnect();
      window.removeEventListener('resize', measure);
    };
  }, [measure]);

  return (
    <dd className="content-inspector__receiver">
      {/* A Contact link clipped by the clamp must never take focus unseen: focusing one opens the list. */}
      <span
        id={id}
        ref={valueRef}
        className={`content-inspector__receiver-value${expanded ? '' : ' content-inspector__receiver-value--clamped'}`}
        onFocus={overflows && !expanded ? () => setExpanded(true) : undefined}
      >
        {values.map((value, i) => (
          <Fragment key={i}>
            {i ? ', ' : null}
            <Party value={value} />
          </Fragment>
        ))}
      </span>
      {overflows ? (
        <button
          type="button"
          className="content-inspector__receiver-toggle"
          aria-controls={id}
          aria-expanded={expanded}
          aria-label={`${expanded ? 'Show less' : 'Show more'} ${term} recipients`}
          onClick={() => setExpanded((value) => !value)}
        >
          {expanded ? 'Show less' : 'Show more'}
        </button>
      ) : null}
    </dd>
  );
}

/** Source mail/message receivers; other participant kinds keep the generic Parties layout. */
export function ReceiverParties({ rows }: { rows: PartyRow[] }): JSX.Element | null {
  if (!rows.length) return null;
  return (
    <dl className="content-inspector__participants">
      {groupRows(rows).map((group, index) => (
        <div key={`${group.term}-${index}`}>
          <dt>{group.term}</dt>
          {group.receiver ? (
            <ReceiverValue term={group.term} values={group.values} />
          ) : (
            <dd>{group.values[0] === undefined ? null : <Party value={group.values[0]} />}</dd>
          )}
        </div>
      ))}
    </dl>
  );
}
