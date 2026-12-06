/**
 * New contact (add-contact-management, contact-management spec "The user can
 * create a Contact"): a name, who the person is to the user, groups, and any
 * addresses, numbers or handles. While the user adds an identity, the dialog
 * says what Brief already holds for it: nothing (it is attached), a Contact
 * with no known name (that Contact becomes this one), or a named Contact (the
 * user picks Move or Share, and nothing is created until they do).
 * Everything stays in Brief; no source is written.
 */
import { brief } from '../../lib/brief.js';
import { useId, useState } from 'react';
import type {
  ContactGroupsView,
  IdentityPlacement,
  IdentityPreview,
} from '../../../../shared/web/contactManagement.js';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '../ui/dialog.js';
import { Button } from '../ui/button.js';
import { FormField } from '../ui/form-field.js';
import { Segmented } from '../ui/segmented.js';
import { LevelMark } from '../LevelMark.js';
import { RelationshipInput } from './RelationshipInput.js';
import '../../styles/contact-management.css';

type Kind = 'email' | 'phone' | 'handle';
interface Entry {
  preview: IdentityPreview;
  placement: IdentityPlacement | null;
}

const KIND_LABEL: Record<Kind, string> = { email: 'Email', phone: 'Phone', handle: 'Handle' };
/** A choice made from a preview that a named Contact overtook (a card imported meanwhile). */
export const HOLDERS_CHANGED =
  'Someone else now holds an address or number you chose for. Check who holds it and choose again.';

const ERROR_TEXT: Record<NonNullable<IdentityPreview['error']>, string> = {
  'invalid-email': 'That is not a valid email address.',
  'invalid-phone': 'That is not a valid phone number. Add the country code, or add it as a handle.',
  empty: 'Type an address, number or handle.',
};

/** What the dialog says about an identity Brief already holds, and whether a choice is still owed. */
export function previewOutcome(entry: Entry): { text: string; needsChoice: boolean } {
  const { preview } = entry;
  const records = preview.records
    ? `${preview.records.toLocaleString()} ${preview.records === 1 ? 'item' : 'items'}`
    : 'no records yet';
  const named = preview.holders.filter((h) => h.nameKnown);
  if (!preview.holders.length)
    return { text: `Nobody holds it yet (${records}). It will belong to this Contact.`, needsChoice: false };
  if (!named.length)
    return {
      text: `Brief shows it as a person with no name (${records}). That person becomes this Contact.`,
      needsChoice: false,
    };
  return {
    text: `Already belongs to ${named.map((h) => h.name).join(' and ')} (${records}). Is it only this person's, or theirs together?`,
    needsChoice: true,
  };
}

export function NewContactDialog({
  open,
  groups,
  onOpenChange,
  onCreated,
}: {
  open: boolean;
  groups: ContactGroupsView | null;
  onOpenChange(open: boolean): void;
  onCreated(contactId: string): void;
}): JSX.Element {
  const id = useId();
  const [name, setName] = useState('');
  const [relationship, setRelationship] = useState('');
  const [groupIds, setGroupIds] = useState<string[]>([]);
  const [kind, setKind] = useState<Kind>('email');
  const [typed, setTyped] = useState('');
  const [entries, setEntries] = useState<Entry[]>([]);
  const [typedError, setTypedError] = useState<string | null>(null);
  const [error, setError] = useState<string | null>(null);
  const [busy, setBusy] = useState(false);

  const add = async (): Promise<void> => {
    setTypedError(null);
    const preview = await brief().previewIdentity(kind, typed);
    if (!preview.identity) {
      setTypedError(ERROR_TEXT[preview.error ?? 'empty']);
      return;
    }
    const key = `${preview.identity.kind} ${preview.identity.value}`;
    if (entries.some((e) => `${e.preview.identity!.kind} ${e.preview.identity!.value}` === key)) {
      setTyped('');
      return;
    }
    const entry: Entry = { preview, placement: null };
    setEntries([...entries, { ...entry, placement: previewOutcome(entry).needsChoice ? null : 'move' }]);
    setTyped('');
  };
  const owed = entries.some((e) => e.placement === null);
  const create = async (): Promise<void> => {
    setBusy(true);
    setError(null);
    try {
      const { contactId } = await brief().createContact({
        name,
        relationship: relationship.trim() ? relationship : null,
        groupIds,
        identities: entries.map((e) => ({
          kind: e.preview.identity!.kind,
          value: e.preview.identity!.value,
          placement: e.placement ?? 'move',
          knownHolders: e.preview.holders.filter((h) => h.nameKnown).map((h) => h.id),
        })),
      });
      onCreated(contactId);
    } catch (err) {
      setError(createError(err));
      // Show who holds each identity now, and ask again where a named Contact appeared.
      if (/holders-changed/.test(err instanceof Error ? err.message : String(err))) {
        const fresh = await Promise.all(
          entries.map(async (e) => ({
            ...e,
            preview: await brief().previewIdentity(e.preview.identity!.kind, e.preview.identity!.value),
          })),
        );
        setEntries(
          fresh.map((e) =>
            previewOutcome({ preview: e.preview, placement: null }).needsChoice ? { ...e, placement: null } : e,
          ),
        );
      }
    } finally {
      setBusy(false);
    }
  };

  return (
    <Dialog open={open} onOpenChange={onOpenChange}>
      <DialogContent className="brief-cm-dialog" data-testid="new-contact-dialog">
        <div className="brief-cm-dialog__body">
          <div>
            <DialogTitle className="brief-cm-dialog__title">New contact</DialogTitle>
            <DialogDescription className="brief-cm-dialog__lede">
              For someone Brief has not put together, or whom you want to name yourself. Kept in Brief only: Apple and
              Google Contacts are not changed.
            </DialogDescription>
          </div>
          <div className="brief-cm-row">
            <FormField className="brief-cm-field" controlId={`${id}-name`} label="Name" required>
              {(attributes) => (
                <input
                  {...attributes}
                  value={name}
                  onChange={(e) => setName(e.target.value)}
                  autoComplete="off"
                  data-testid="new-contact-name"
                />
              )}
            </FormField>
            <RelationshipInput
              id={`${id}-relationship`}
              label={`${name.trim().split(/\s+/)[0] || 'They'} ${name.trim() ? 'is' : 'are'} your`}
              value={relationship}
              onChange={setRelationship}
            />
          </div>
          {groups?.groups.length ? (
            <fieldset className="brief-cm-fieldset">
              <legend className="brief-cm-legend">Groups</legend>
              <div className="brief-cm-checks">
                {groups.groups
                  .filter((group) => group.origin !== 'imported')
                  .map((group) => (
                    <label key={group.id} className="brief-cm-check">
                      <input
                        type="checkbox"
                        checked={groupIds.includes(group.id)}
                        onChange={(e) =>
                          setGroupIds(
                            e.target.checked ? [...groupIds, group.id] : groupIds.filter((g) => g !== group.id),
                          )
                        }
                      />
                      <span>{group.name}</span>
                      <LevelMark level={group.level} />
                    </label>
                  ))}
              </div>
            </fieldset>
          ) : null}
          <div className="brief-cm-field">
            <FormField
              controlId={`${id}-identity`}
              label="Identities"
              description={typedError ? undefined : 'Brief checks each one against what it already holds.'}
              error={typedError}
            >
              {(attributes) => (
                <div className="brief-cm-row" style={{ alignItems: 'center' }}>
                  <Segmented<Kind>
                    label="Kind of identity"
                    value={kind}
                    onChange={setKind}
                    options={(['email', 'phone', 'handle'] as const).map((value) => ({
                      value,
                      label: KIND_LABEL[value],
                    }))}
                  />
                  <input
                    {...attributes}
                    value={typed}
                    onChange={(e) => setTyped(e.target.value)}
                    data-testid="new-contact-identity"
                    onKeyDown={(e) => {
                      if (e.key === 'Enter') {
                        e.preventDefault();
                        void add();
                      }
                    }}
                    placeholder={
                      kind === 'email'
                        ? 'name@example.com'
                        : kind === 'phone'
                          ? '+1 415 555 0100'
                          : 'A handle as the source shows it'
                    }
                  />
                  <Button variant="secondary" size="compact" onClick={() => void add()} disabled={!typed.trim()}>
                    Add
                  </Button>
                </div>
              )}
            </FormField>
            {entries.length ? (
              <div className="brief-cm-identities" data-testid="new-contact-identities">
                {entries.map((entry, index) => {
                  const outcome = previewOutcome(entry);
                  const holders = entry.preview.holders
                    .filter((h) => h.nameKnown)
                    .map((h) => h.name)
                    .join(' and ');
                  return (
                    <div
                      key={`${entry.preview.identity!.kind}:${entry.preview.identity!.value}`}
                      className="brief-cm-identity"
                    >
                      <div className="brief-cm-identity__body">
                        <span className="brief-cm-meta">
                          {KIND_LABEL[entry.preview.identity!.kind]}
                          {entry.preview.sources.length ? ` · ${entry.preview.sources.join(', ')}` : ''}
                        </span>
                        <span className="brief-cm-identity__value">{entry.preview.identity!.value}</span>
                        <p className="brief-cm-identity__note">{outcome.text}</p>
                        {outcome.needsChoice ? (
                          <Segmented<IdentityPlacement>
                            label={`Who ${entry.preview.identity!.value} belongs to`}
                            value={entry.placement ?? ('' as IdentityPlacement)}
                            onChange={(placement) =>
                              setEntries(entries.map((e, i) => (i === index ? { ...e, placement } : e)))
                            }
                            options={[
                              { value: 'move', label: `Move to ${name.trim().split(/\s+/)[0] || 'this Contact'}` },
                              { value: 'share', label: 'Share with both' },
                            ]}
                          />
                        ) : null}
                        {entry.placement === 'share' ? (
                          <p className="brief-cm-hint">
                            Shared: its records show on both pages, marked as from a shared address. {holders} keeps it
                            too.
                          </p>
                        ) : null}
                      </div>
                      <Button
                        variant="ghost"
                        size="compact"
                        onClick={() => setEntries(entries.filter((_, i) => i !== index))}
                      >
                        Remove
                      </Button>
                    </div>
                  );
                })}
              </div>
            ) : null}
          </div>
          {error ? (
            <p className="brief-cm-error" role="alert">
              {error}
            </p>
          ) : null}
          <div className="brief-cm-dialog__footer">
            <Button variant="secondary" onClick={() => onOpenChange(false)}>
              Cancel
            </Button>
            <Button
              onClick={() => void create()}
              disabled={busy || !name.trim() || owed}
              data-testid="new-contact-create"
            >
              Create contact
            </Button>
          </div>
        </div>
      </DialogContent>
    </Dialog>
  );
}

/** A refusal from main in the user's words. */
export function createError(err: unknown): string {
  const message = err instanceof Error ? err.message : String(err);
  if (/name-required/.test(message)) return 'Give the Contact a name.';
  if (/name-too-long/.test(message)) return 'That name is too long.';
  if (/relationship-too-long/.test(message)) return 'Keep the relationship to 40 characters.';
  if (/invalid-phone/.test(message)) return ERROR_TEXT['invalid-phone'];
  if (/invalid-email/.test(message)) return ERROR_TEXT['invalid-email'];
  if (/holders-changed/.test(message)) return HOLDERS_CHANGED;
  return `Could not create the Contact: ${message}`;
}
