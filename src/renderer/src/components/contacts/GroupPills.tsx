/** A Contact's groups as pills the user picks (add-contact-management), each with its level mark. */
import type { ContactGroupRef } from '../../../../shared/web/contactManagement.js';
import { LevelMark } from '../LevelMark.js';
import { Icon } from '../ui/Icon.js';

export function GroupPills({
  groups,
  except,
  onRemove,
}: {
  groups: readonly ContactGroupRef[];
  /** A group the surrounding section already names. */
  except?: string | undefined;
  onRemove?: ((group: ContactGroupRef) => void) | undefined;
}): JSX.Element | null {
  const shown = groups.filter((group) => group.id !== except);
  if (!shown.length) return null;
  return (
    <span className="brief-group-pills">
      {shown.map((group) => (
        <span key={group.id} className="brief-group-pill" data-testid="group-pill">
          <LevelMark level={group.level} />
          <span title={group.scopeName}>
            {group.name}
            {group.origin === 'imported' ? ' · Imported' : ''}
          </span>
          {onRemove && group.origin !== 'imported' ? (
            <button
              type="button"
              className="brief-group-pill__remove"
              aria-label={`Remove from ${group.name}`}
              onClick={() => onRemove(group)}
            >
              <Icon name="close" size={12} />
            </button>
          ) : null}
        </span>
      ))}
    </span>
  );
}
