import type { AppleSourceCardDetail } from '../../../../shared/web/appleSourceCards';
import type { GoogleSourceCardDetail } from '../../../../shared/web/googleSourceCards';
import { SourceCardReader } from './SourceCardReader';
import { formatRecordDate } from '../../lib/listDate';

export function AppleCardDetail({
  selected,
  contactId,
}: {
  selected: AppleSourceCardDetail;
  contactId: string | null;
}): JSX.Element {
  return (
    <SourceCardReader
      source="apple-contacts"
      recordId={selected.id}
      title={selected.displayName}
      accountLabel={null}
      contactId={contactId}
      importFields={[{ label: 'Apple card ID', value: selected.nativeKey }]}
    >
      {selected.card.fields.jobTitle || selected.card.fields.organization ? (
        <p>{[selected.card.fields.jobTitle, selected.card.fields.organization].filter(Boolean).join(' · ')}</p>
      ) : null}
      {selected.card.identifiers.length > 0 ? (
        <section className="source-card-reader__section">
          <h3>Contact details</h3>
          <dl className="source-card-reader__fields">
            {selected.card.identifiers.map((value, i) => (
              <div key={i}>
                <dt>
                  {value.label ?? value.kind} ({value.kind})
                </dt>
                <dd>{value.value}</dd>
              </div>
            ))}
          </dl>
        </section>
      ) : null}
      {selected.card.fields.organization || selected.card.fields.jobTitle ? (
        <section className="source-card-reader__section">
          <h3>Organization</h3>
          <dl className="source-card-reader__fields">
            {selected.card.fields.organization ? (
              <div>
                <dt>Organization</dt>
                <dd>{selected.card.fields.organization}</dd>
              </div>
            ) : null}
            {selected.card.fields.jobTitle ? (
              <div>
                <dt>Job</dt>
                <dd>{selected.card.fields.jobTitle}</dd>
              </div>
            ) : null}
          </dl>
        </section>
      ) : null}
      {selected.card.fields.postalAddresses.length > 0 ? (
        <section className="source-card-reader__section">
          <h3>Addresses</h3>
          <dl className="source-card-reader__fields">
            {selected.card.fields.postalAddresses.map((address, i) => (
              <div key={i}>
                <dt>Address</dt>
                <dd>{address}</dd>
              </div>
            ))}
          </dl>
        </section>
      ) : null}
      {selected.card.fields.birthday || selected.card.fields.urls.length > 0 ? (
        <section className="source-card-reader__section">
          <h3>Other details</h3>
          <dl className="source-card-reader__fields">
            {selected.card.fields.birthday ? (
              <div>
                <dt>Birthday</dt>
                <dd>{selected.card.fields.birthday}</dd>
              </div>
            ) : null}
            {selected.card.fields.urls.map((url, i) => (
              <div key={i}>
                <dt>URL</dt>
                <dd>{url}</dd>
              </div>
            ))}
          </dl>
        </section>
      ) : null}
    </SourceCardReader>
  );
}

const labels: Record<string, string> = {
  names: 'Names',
  nicknames: 'Nicknames',
  emailAddresses: 'Email addresses',
  phoneNumbers: 'Phone numbers',
  addresses: 'Addresses',
  organizations: 'Organizations',
  birthdays: 'Birthdays',
  events: 'Events',
  biographies: 'Biographies',
  urls: 'Websites',
  relations: 'Relations',
  memberships: 'Memberships',
  userDefined: 'Custom fields',
  externalIds: 'External IDs',
};
function fieldText(value: Record<string, unknown>): string {
  // Plain text in React; never render a provider-supplied HTML string or auto-open a link.
  return (
    Object.entries(value)
      .filter(([, v]) => v !== null)
      .map(([k, v]) => `${k}: ${typeof v === 'object' ? JSON.stringify(v) : String(v)}`)
      .join(' · ') || 'Stored field'
  );
}

export function GoogleCardDetail({
  selected,
  contactId,
  accountLabel,
}: {
  selected: GoogleSourceCardDetail;
  contactId: string | null;
  accountLabel: string | null;
}): JSX.Element {
  return (
    <SourceCardReader
      source="google-contacts"
      recordId={selected.id}
      title={selected.displayName}
      accountLabel={accountLabel}
      contactId={contactId}
      importFields={[
        { label: 'Google card ID', value: selected.nativeKey },
        ...(selected.modifiedAt !== null
          ? [{ label: 'Last changed at Google', value: formatRecordDate(selected.modifiedAt, false) }]
          : []),
        ...Object.entries(selected.card.metadata).map(([label, value]) => ({
          label,
          value: typeof value === 'string' ? value : JSON.stringify(value),
        })),
      ]}
    >
      {Object.entries(selected.card.fields).map(([field, values]) =>
        values?.length ? (
          <section className="source-card-reader__section" key={field}>
            <h3>{labels[field] ?? field}</h3>
            <ul>
              {values.map((value, i) => (
                <li key={i}>{fieldText(value)}</li>
              ))}
            </ul>
          </section>
        ) : null,
      )}
      {selected.card.identifiers.length > 0 ? (
        <section className="source-card-reader__section">
          <h3>Identifiers</h3>
          <dl className="source-card-reader__fields">
            {selected.card.identifiers.map((item, i) => (
              <div key={i}>
                <dt>
                  {item.label ?? item.kind} ({item.kind})
                </dt>
                <dd>{item.value}</dd>
              </div>
            ))}
          </dl>
        </section>
      ) : null}
    </SourceCardReader>
  );
}
