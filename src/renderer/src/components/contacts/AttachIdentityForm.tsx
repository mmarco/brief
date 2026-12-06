/**
 * Attach identity… (add-contact-management): an address, number or handle
 * for this Contact. What Brief already holds for it is shown first; one held
 * by a named Contact asks whether to move it here or share it, and nothing is
 * attached until the user picks.
 */
import { brief } from '../../lib/brief.js';
import { useId, useState } from 'react';
import type { IdentityPlacement, IdentityPreview } from '../../../../shared/web/contactManagement.js';
import { Button } from '../ui/button.js';
import { FormField } from '../ui/form-field.js';
import { Segmented } from '../ui/segmented.js';
import { HOLDERS_CHANGED, previewOutcome } from './NewContactDialog.js';
import '../../styles/contact-management.css';

type Kind = 'email' | 'phone' | 'handle';

export function AttachIdentityForm({
  contactId,
  contactName,
  onDone,
  onCancel,
}: {
  contactId: string;
  contactName: string;
  onDone(): void;
  onCancel(): void;
}): JSX.Element {
  const id = useId();
  const [kind, setKind] = useState<Kind>('email');
  const [text, setText] = useState('');
  const [preview, setPreview] = useState<IdentityPreview | null>(null);
  const [placement, setPlacement] = useState<IdentityPlacement | null>(null);
  const [error, setError] = useState<string | null>(null);
  const check = async (): Promise<void> => {
    setError(null);
    const next = await brief().previewIdentity(kind, text);
    if (!next.identity) {
      setPreview(null);
      setError(
        next.error === 'invalid-phone'
          ? 'That is not a valid phone number.'
          : next.error === 'invalid-email'
            ? 'That is not a valid email address.'
            : 'Type an address, number or handle.',
      );
      return;
    }
    const outcome = previewOutcome({ preview: next, placement: null });
    setPreview(next);
    setPlacement(outcome.needsChoice ? null : 'move');
  };
  const already = preview?.holders.some((h) => h.id === contactId) ?? false;
  const attach = (): void => {
    if (!preview?.identity || !placement) return;
    brief()
      .attachIdentity(
        contactId,
        preview.identity.kind,
        preview.identity.value,
        placement,
        preview.holders.filter((h) => h.nameKnown).map((h) => h.id),
      )
      .then(onDone, (err: unknown) => {
        const message = err instanceof Error ? err.message : String(err);
        // Someone took it since the check: show who holds it now, and ask again.
        if (/holders-changed/.test(message)) {
          setError(HOLDERS_CHANGED);
          void check();
        } else setError(message);
      });
  };
  return (
    <form
      className="brief-cm-fieldset"
      data-testid="attach-identity"
      onSubmit={(e) => {
        e.preventDefault();
        if (preview && placement) attach();
        else void check();
      }}
    >
      <FormField
        className="brief-cm-field"
        controlId={`${id}-value`}
        label={`Attach to ${contactName}`}
        describedBy={error ? `${id}-error` : undefined}
      >
        {(attributes) => (
          <>
            <Segmented<Kind>
              label="Kind of identity"
              value={kind}
              onChange={(next) => {
                setKind(next);
                setPreview(null);
              }}
              options={[
                { value: 'email', label: 'Email' },
                { value: 'phone', label: 'Phone' },
                { value: 'handle', label: 'Handle' },
              ]}
            />
            <input
              {...attributes}
              value={text}
              onChange={(e) => {
                setText(e.target.value);
                setPreview(null);
              }}
              data-testid="attach-identity-value"
            />
          </>
        )}
      </FormField>
      {error ? (
        <p id={`${id}-error`} className="brief-cm-error" role="alert">
          {error}
        </p>
      ) : null}
      {preview?.identity ? (
        <div className="brief-cm-identity" style={{ borderBottom: 0 }}>
          <div className="brief-cm-identity__body">
            <span className="brief-cm-identity__value">{preview.identity.value}</span>
            <p className="brief-cm-identity__note">
              {already ? `${contactName} already holds it.` : previewOutcome({ preview, placement }).text}
            </p>
            {!already && previewOutcome({ preview, placement: null }).needsChoice ? (
              <Segmented<IdentityPlacement>
                label="Who it belongs to"
                value={placement ?? ('' as IdentityPlacement)}
                onChange={setPlacement}
                options={[
                  { value: 'move', label: `Move to ${contactName.split(/\s+/)[0]}` },
                  { value: 'share', label: 'Share with both' },
                ]}
              />
            ) : null}
          </div>
        </div>
      ) : null}
      <div className="brief-contact__detail-actions">
        {preview?.identity && !already ? (
          <Button type="submit" size="compact" disabled={!placement} data-testid="attach-identity-confirm">
            Attach
          </Button>
        ) : (
          <Button type="submit" size="compact" disabled={!text.trim()}>
            Check
          </Button>
        )}
        <Button variant="ghost" size="compact" onClick={onCancel}>
          Cancel
        </Button>
      </div>
    </form>
  );
}
