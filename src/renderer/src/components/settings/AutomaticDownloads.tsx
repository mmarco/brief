import { useState } from 'react';
import {
  AUTOMATIC_DOWNLOAD_SOURCES,
  AUTOMATIC_DOWNLOAD_LIMITS,
  type AutomaticDownloadLimit,
  type AutomaticDownloadOverrides,
  type AutomaticDownloadSource,
} from '../../../../shared/web/messageAttachmentSize';
import { SourceLogo } from '../ui/SourceLogo';
import { Button } from '../ui/button';

const LABELS: Record<AutomaticDownloadSource, string> = {
  gmail: 'Gmail',
  'outlook-mail': 'Outlook Mail',
  'apple-mail': 'iCloud Mail',
  slack: 'Slack',
  whatsapp: 'WhatsApp',
  imessage: 'Messages',
  teams: 'Teams',
};
const NOTES: Partial<Record<AutomaticDownloadSource, string>> = {
  'apple-mail': 'Only after the email is read',
  imessage: 'Only attachments available on this device',
  teams: 'Brief can show file names only. Downloads are unavailable.',
};

export function AutomaticDownloads({
  overrides,
  onSave,
}: {
  overrides: AutomaticDownloadOverrides;
  onSave: (next: AutomaticDownloadOverrides) => Promise<AutomaticDownloadOverrides>;
}): JSX.Element {
  const [values, setValues] = useState<AutomaticDownloadOverrides>(overrides);
  const [failed, setFailed] = useState<AutomaticDownloadOverrides | null>(null);
  const [busy, setBusy] = useState(false);
  async function save(next: AutomaticDownloadOverrides) {
    setValues(next);
    setBusy(true);
    setFailed(null);
    try {
      setValues(await onSave(next));
    } catch {
      setValues(overrides);
      setFailed(next);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="settings-automatic-downloads">
      <p className="settings-note">
        Choose a size limit per file. Each setting applies to all accounts for that source on this device.
      </p>
      <div className="settings-automatic-downloads__rows">
        {AUTOMATIC_DOWNLOAD_SOURCES.map((source) => (
          <DownloadLimitRow key={source} source={source} values={values} busy={busy} save={save} />
        ))}
      </div>
      <p className="settings-note">
        Files at or above the limit and files with unknown sizes need a manual download. Changing a limit keeps existing
        copies. Google Drive files stay online.
      </p>
      {failed && (
        <p role="alert" className="settings-failure">
          Could not save automatic downloads.{' '}
          <Button type="button" size="compact" variant="secondary" onClick={() => void save(failed)}>
            Retry
          </Button>
        </p>
      )}
      <Button type="button" size="compact" variant="secondary" disabled={busy} onClick={() => void save({})}>
        Reset to defaults
      </Button>
    </div>
  );
}
function DownloadLimitRow({
  source,
  values,
  busy,
  save,
}: {
  source: AutomaticDownloadSource;
  values: AutomaticDownloadOverrides;
  busy: boolean;
  save: (next: AutomaticDownloadOverrides) => Promise<void>;
}) {
  return (
    <div className="settings-permission settings-window">
      <SourceLogo source={source} size={20} />
      <div className="settings-app__main">
        <span className="settings-app__name">{LABELS[source]}</span>
        {NOTES[source] && <small className="settings-note">{NOTES[source]}</small>}
      </div>
      <select
        aria-label={`${LABELS[source]} automatic downloads`}
        disabled={busy || source === 'teams'}
        value={source === 'teams' ? 25 : (values[source] ?? 25)}
        onChange={(event) => {
          const limit =
            event.target.value === 'manual' ? 'manual' : (Number(event.target.value) as AutomaticDownloadLimit);
          const next = { ...values, [source]: limit };
          if (limit === 25) delete next[source];
          void save(next);
        }}
      >
        {source === 'teams' ? (
          <option value={25}>Not available</option>
        ) : (
          AUTOMATIC_DOWNLOAD_LIMITS.map((limit) => (
            <option key={limit} value={limit}>
              {limit === 'manual' ? 'Manual only' : `Under ${limit} MB`}
            </option>
          ))
        )}
      </select>
    </div>
  );
}
