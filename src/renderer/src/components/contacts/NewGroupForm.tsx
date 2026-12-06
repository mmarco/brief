/**
 * The one manual New group form (refresh-people-and-suggest-groups D1): Groups and priorities and People › Groups both
 * use it. Creating a Group is always the user's explicit action.
 */
import { useId, useState } from 'react';
import { brief } from '../../lib/brief.js';
import { Button } from '../ui/button.js';
import { Icon } from '../ui/Icon.js';
import { GROUP_NAME_MAX } from '../../../../shared/web/contactManagement.js';

export function NewGroupForm({
  run,
  className,
  autoFocus,
}: {
  /** Runs the create; the caller reloads its list and reports a refusal. */
  run(work: () => Promise<unknown>): void;
  className?: string | undefined;
  autoFocus?: boolean | undefined;
}): JSX.Element {
  const id = useId();
  const [naming, setNaming] = useState('');
  return (
    <form
      className={className ?? 'brief-people__actions'}
      onSubmit={(e) => {
        e.preventDefault();
        const name = naming.trim();
        if (name)
          run(async () => {
            await brief().createContactGroup(name);
            setNaming('');
          });
      }}
    >
      <label className="brief-visually-hidden" htmlFor={`${id}-new`}>
        New group name
      </label>
      <input
        id={`${id}-new`}
        value={naming}
        onChange={(e) => setNaming(e.target.value)}
        placeholder="New group name"
        maxLength={GROUP_NAME_MAX}
        autoFocus={autoFocus}
        data-testid="groups-new-name"
      />
      <Button type="submit" disabled={!naming.trim()} data-testid="groups-new">
        <Icon name="add" size={16} />
        New group
      </Button>
    </form>
  );
}
