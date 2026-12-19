import { createContext, useCallback, useContext, useEffect, useRef, useState, type ReactNode } from 'react';
import { ASK_BACKEND_LABELS, type AskBackendId } from '../../../../shared/web/askBackends';
import { includesFileAccount, type FileIndexStatus, type FileSourceKind } from '../../../../shared/web/fileIndex';
import { brief } from '../../lib/brief';
import { visionVersion } from '../../../../shared/web/providerSettings';
import { DropdownMenuCheckboxItem } from '../ui/dropdown-menu';
import './FileSearch.css';

const FileSettings = createContext<{
  status?: FileIndexStatus | undefined;
  refresh: () => Promise<void>;
  failed: boolean;
}>({ refresh: async () => {}, failed: false });
export function FileSettingsProvider({ children }: { children: ReactNode }) {
  const [status, setStatus] = useState<FileIndexStatus>();
  const [failed, setFailed] = useState(false);
  const serial = useRef(0);
  const refresh = useCallback(async () => {
    const id = ++serial.current;
    try {
      const next = await brief().fileIndexStatus();
      if (id === serial.current) {
        setStatus(next);
        setFailed(false);
      }
    } catch {
      if (id === serial.current) {
        setFailed(true);
        // Preserve the last snapshot while the reader is unavailable.
      }
    }
  }, []);
  useEffect(() => {
    void refresh();
    return () => {
      serial.current++;
    };
  }, [refresh]);
  return <FileSettings.Provider value={{ status, refresh, failed }}>{children}</FileSettings.Provider>;
}
export function useFileSettings() {
  return useContext(FileSettings);
}
export function providerName(id: string) {
  if (id === 'ollama') return 'Ollama';
  if (id === 'anthropic') return 'Anthropic (Claude)';
  return ASK_BACKEND_LABELS[id as AskBackendId] ?? id;
}
export function ActiveProvider({ vendor }: { vendor: AskBackendId }) {
  return (
    <div className="file-provider" data-testid="active-ai-provider">
      <span className="settings-note">Active AI provider</span>
      <strong>{providerName(vendor)}</strong>
    </div>
  );
}

export function AccountFileSearch({ source, accountId }: { source: FileSourceKind; accountId: string }) {
  const { status, refresh, failed } = useFileSettings();
  if (failed)
    return (
      <p className="settings-note" role="alert">
        File search settings are unavailable.
      </p>
    );
  if (!status?.policy) return null;
  return <AccountFileChoice source={source} accountId={accountId} status={status} onRefresh={refresh} />;
}
interface FileFormProps {
  status: FileIndexStatus;
  onRefresh: () => Promise<void>;
}
export function AccountFileChoice({
  source,
  accountId,
  status,
  onRefresh,
}: FileFormProps & { source: FileSourceKind; accountId: string }) {
  const [pending, setPending] = useState<boolean>();
  const [failed, setFailed] = useState(false);
  const { policy, vendor } = status;
  const enabled = !!policy && includesFileAccount(policy, source, accountId);
  async function save(checked: boolean) {
    setFailed(false);
    setPending(checked);
    try {
      await brief().configureFileIndex({ change: 'account', source, accountId, enabled: checked });
      await onRefresh();
    } catch {
      setFailed(true);
    } finally {
      setPending(undefined);
    }
  }
  return (
    <DropdownMenuCheckboxItem
      className="brief-ui-menu-item file-account"
      checked={pending ?? enabled}
      disabled={pending !== undefined}
      aria-label="Include images and PDFs in Search and Ask"
      onSelect={(event) => event.preventDefault()}
      onCheckedChange={(checked) => void save(checked)}
    >
      <span className="file-account__box" aria-hidden="true">
        {(pending ?? enabled) ? '✓' : ''}
      </span>
      <span>Include images and PDFs in Search and Ask</span>
      <span className="file-account__note" role="status">
        {pending !== undefined
          ? 'Saving…'
          : !enabled
            ? 'Files from this account are excluded.'
            : policy?.paused
              ? 'Indexing is paused. Existing matches remain available.'
              : !policy?.vendor || vendor === 'ollama'
                ? 'Brief processes these files on this device.'
                : providerName(vendor) + ' can receive images and PDF pages from this account.'}
      </span>
      {failed && (
        <span className="file-account__note" role="alert">
          Could not save this account’s file settings.
        </span>
      )}
    </DropdownMenuCheckboxItem>
  );
}

export interface VisionDraft {
  enabled: boolean;
  model: string;
  expected: string;
}
type ChangeVision = (next: VisionDraft | null) => void;
export function ProviderVision({
  onDraft,
  vendor,
  disabled,
  keyRevision,
}: {
  vendor: AskBackendId;
  disabled: boolean;
  keyRevision: number;
  onDraft: ChangeVision;
}) {
  const { status, refresh, failed } = useFileSettings();
  useEffect(() => {
    void refresh();
  }, [vendor, keyRevision, refresh]);
  if (failed && !status) return <p role="alert">File analysis settings are unavailable.</p>;
  if (!status || status.vendor !== vendor) return <p className="settings-note">Checking vision settings…</p>;
  return <ProviderVisionForm key={vendor} vendor={vendor} status={status} disabled={disabled} onDraft={onDraft} />;
}
export function ProviderVisionForm({
  vendor,
  status,
  disabled,
  onDraft,
}: {
  status: FileIndexStatus;
  vendor: AskBackendId;
  disabled: boolean;
  onDraft: ChangeVision;
}) {
  const [policy] = useState(status.policy);
  const saved = policy?.vendor === vendor ? policy.model : policy?.models?.[vendor] || status.suggested;
  const standard = status.defaultModel ?? status.suggested;
  const [custom, setCustom] = useState(!standard || saved !== standard);
  const [model, setModel] = useState(saved === standard ? '' : saved);
  const [enabled, setEnabled] = useState(!!policy?.vendor);
  const provider = providerName(vendor);
  const selected = custom ? model.trim() : standard;
  function change(nextEnabled: boolean, nextCustom: boolean, nextModel: string) {
    setEnabled(nextEnabled);
    setCustom(nextCustom);
    setModel(nextModel);
    const id = nextEnabled ? (nextCustom ? nextModel.trim() : standard) : '';
    onDraft(
      nextEnabled === !!policy?.vendor && (!nextEnabled || id === saved)
        ? null
        : { enabled: nextEnabled, model: id, expected: visionVersion(policy) },
    );
  }
  return (
    <section className="settings-page__ai-group file-search" aria-label="Images and PDFs">
      <h3>Images and PDFs</h3>
      <fieldset disabled={disabled} className="file-vision">
        <label>
          <input
            type="checkbox"
            checked={enabled}
            onChange={(e) => {
              change(e.target.checked, custom, model);
            }}
          />
          Use {provider} for descriptions and text recognition
        </label>
        {enabled ? (
          <>
            {standard && (
              <label>
                Vision model
                <select
                  value={custom ? '' : standard}
                  onChange={(e) => {
                    change(enabled, !e.target.value, model);
                  }}
                >
                  <option value={standard}>{standard}</option>
                  <option value="">Custom model…</option>
                </select>
              </label>
            )}
            {custom && (
              <label>
                {standard ? 'Custom model ID' : 'Vision model'}
                <input
                  type="text"
                  value={model}
                  maxLength={200}
                  aria-invalid={!selected}
                  autoComplete="off"
                  onChange={(e) => {
                    change(enabled, custom, e.target.value);
                  }}
                />
              </label>
            )}
            <p className="settings-note">
              {vendor === 'ollama'
                ? 'Brief sends page images to Ollama on this device.'
                : 'Brief sends eligible images and PDF pages, including private content, to ' +
                  provider +
                  '. This includes existing and new files. Each request can cost money.'}
            </p>
            {!status.available && (
              <p role="status">Local indexing continues. Add your {provider} key to enable descriptions.</p>
            )}
          </>
        ) : (
          <p className="settings-note">
            Brief uses local PDF text and offline English OCR. This choice applies across providers.
          </p>
        )}
        <p className="settings-note">Search indexes files locally. Ask can share matching text with its provider.</p>
        {enabled && !selected && <p role="alert">Enter a vision model ID.</p>}
      </fieldset>
    </section>
  );
}
