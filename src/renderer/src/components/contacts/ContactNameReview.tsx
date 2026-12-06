import { useCallback, useEffect, useId, useRef, useState } from 'react';
import { brief } from '../../lib/brief';
import type { ContactAttention, AttentionLevel } from '../../../../shared/web/attention';
import { ATTENTION_LABELS, attentionSourceLabel } from '../../../../shared/web/attention';
import type {
  NameSuggestion,
  NameReviewResult,
  NameSuggestionEvidence,
} from '../../../../shared/web/contactRecognition';
import { CONTACT_NAME_MAX, type LevelSource } from '../../../../shared/web/contactManagement';
import { DESCRIPTOR_DISPLAY_NAMES } from '../../../../shared/web/sourceDescriptors';
import { Button, IconButton, InlineAction } from '../ui/button';
import { DrilldownLink } from '../NavigationLink';
import '../../styles/contact-name-review.css';

export type ReviewIdentity = Parameters<ReturnType<typeof brief>['contactNameReviewRevision']>[1];
/** Every source kind's own name (its descriptor's display name), so a new source is labelled without a hand-kept list. */
const labels: Record<string, string> = DESCRIPTOR_DISPLAY_NAMES;
const reviewIdentity = (value: NameSuggestion['identity']): value is ReviewIdentity =>
  value.kind === 'email' || value.kind === 'phone' || value.kind === 'handle';
/** The identity a Contact's name review starts from: its first stored email, phone or handle, else none. */
export function reviewIdentityOf(contact: {
  identifiers: ReadonlyArray<{ kind: string; value: string }>;
}): ReviewIdentity | null {
  const found = contact.identifiers.find((identity) => reviewIdentity(identity as NameSuggestion['identity']));
  return found ? ({ kind: found.kind, value: found.value } as ReviewIdentity) : null;
}
/** The attention a Contact follows once known (the contact read's `inheritedAttention`). */
export type InheritedAttention = { level: AttentionLevel; source: LevelSource };
/** "From Everyone else" read inside a sentence: "from Everyone else". */
const sourcePhrase = (source: LevelSource): string => attentionSourceLabel(source).replace(/^From /, 'from ');
/**
 * What approving a name does to attention, for the Contact details pane's Needs your attention section while the
 * name is not approved (align-contact-page-with-mocks D2): it keeps an explicit choice, else releases the Unknown
 * contacts default to the Known inheritance (REV-02).
 */
export function approvalAttentionLine(
  attention: ContactAttention | undefined,
  inherited: InheritedAttention | undefined,
  status: 'unknown' | 'known' | undefined = 'unknown',
): string | null {
  if (attention?.explicit) return `Approving a name keeps ${ATTENTION_LABELS[attention.level]}.`;
  // A known Contact without a name (a nameless card) is not under the Unknown default: approval releases nothing.
  if (status === 'known') return null;
  const then = inherited ?? { level: 'priorities' as const, source: { kind: 'everyone' as const } };
  return `Unknown contacts default to Never. Approving a name releases it: then ${ATTENTION_LABELS[then.level]}, ${sourcePhrase(then.source)}.`;
}
/** What approval leaves when the control is untouched: the explicit choice, else the Known inheritance (REV-02). */
function untouchedAttention(
  attention: ContactAttention | undefined,
  inherited: InheritedAttention | undefined,
): { level: AttentionLevel; provenance: string } {
  if (attention?.explicit) return { level: attention.level, provenance: attentionSourceLabel(attention.source) };
  const level = inherited?.level ?? 'priorities';
  return { level, provenance: inherited ? attentionSourceLabel(inherited.source) : 'Inherited' };
}

/** An inline, revision-bound local decision. The parent owns navigation and the Contact. */
export function ContactNameReview({
  contactId,
  identifier,
  identity,
  attention,
  inherited,
  name: contactName,
  status = 'unnamed',
  focusRequest,
  focusOnMount = false,
  onChanged,
  onLink,
  onCancel,
}: {
  contactId: string;
  identifier: string;
  identity: ReviewIdentity;
  attention?: ContactAttention | undefined;
  inherited?: InheritedAttention | undefined;
  /** The Contact's current name: once it moves off the approved one, the approval no longer stands (BUG-009). */
  name?: string | undefined;
  /**
   * Where it sits in Contact details › Profile (align-contact-page-with-mocks D1): `unnamed`, the Contact has no
   * approved name and the form has nothing to cancel; `named`, it opened from the Suggested names disclosure.
   */
  status?: 'unnamed' | 'named' | undefined;
  /** Counts requests to put the cursor in the name field (the header's Edit); unset, the form focuses itself on load. */
  focusRequest?: number | undefined;
  /** Take the cursor once loaded, as when the link review it opened is cancelled. */
  focusOnMount?: boolean | undefined;
  onChanged(): void;
  onLink(identity: ReviewIdentity): void;
  /** Done after an approval, and the form's Cancel (named only); unset, neither closes anything. */
  onCancel?: (() => void) | undefined;
}): JSX.Element {
  const nameId = useId(),
    generation = useRef(0),
    alive = useRef(true),
    currentAttention = useRef(attention),
    currentInherited = useRef(inherited),
    input = useRef<HTMLInputElement>(null),
    resultHeading = useRef<HTMLHeadingElement>(null);
  const evidenceGeneration = useRef(0);
  const [evidence, setEvidence] = useState<{ id: string; rows: NameSuggestionEvidence[] } | null>(null);
  const [evidenceLoading, setEvidenceLoading] = useState<string | null>(null);
  const [evidenceError, setEvidenceError] = useState('');
  const [suggestions, setSuggestions] = useState<NameSuggestion[]>([]),
    [selected, setSelected] = useState<ReviewIdentity>(identity),
    [name, setName] = useState(''),
    [revision, setRevision] = useState(''),
    [loading, setLoading] = useState(true),
    [loadError, setLoadError] = useState(false),
    [saving, setSaving] = useState(false),
    [error, setError] = useState(''),
    [saved, setSaved] = useState<
      | (NameReviewResult & {
          name: string;
          attention: AttentionLevel;
          provenance: string;
          /** The `attention` prop held when the approval landed; a different one is newer (BUG-005, D3). */
          basis: ContactAttention | undefined;
        })
      | null
    >(null);
  const untouched = untouchedAttention(attention, inherited);
  // The result mirrors the Contact's current attention, as its attention panel does, once a newer one arrives (a Reset,
  // a choice, a Group change); until then the approval's own copy, so the pre-approval value never flashes.
  const shown = saved
    ? attention && attention !== saved.basis
      ? { level: attention.level, provenance: attentionSourceLabel(attention.source) }
      : { level: saved.attention, provenance: saved.provenance }
    : null;
  const { kind, value } = identity;
  const draftIdentity = useRef<ReviewIdentity>(identity);
  const load = useCallback(
    async (keepDraft = false): Promise<void> => {
      const ticket = ++generation.current;
      evidenceGeneration.current++;
      setEvidence(null);
      setEvidenceLoading(null);
      setEvidenceError('');
      setLoading(true);
      setLoadError(false);
      setError('');
      try {
        let rows: NameSuggestion[];
        try {
          rows = await brief().contactNameSuggestions(contactId);
        } catch {
          rows = [];
          if (ticket === generation.current) setLoadError(true);
        }
        const first = rows.find((row) => row.identity.kind === kind && row.identity.value === value) ?? rows[0];
        const nextIdentity = keepDraft
          ? draftIdentity.current
          : first && reviewIdentity(first.identity)
            ? first.identity
            : { kind, value };
        const nextRevision = await brief().contactNameReviewRevision(contactId, nextIdentity);
        if (ticket !== generation.current) return;
        setSuggestions(rows);
        setSelected(nextIdentity);
        draftIdentity.current = nextIdentity;
        setRevision(nextRevision);
        if (!keepDraft) setName(first?.name ?? '');
        setLoading(false);
      } catch {
        if (ticket === generation.current) {
          setLoadError(true);
          setLoading(false);
        }
      }
    },
    [contactId, kind, value],
  );
  useEffect(() => {
    currentAttention.current = attention;
    currentInherited.current = inherited;
  }, [attention, inherited]);
  // A choice saved in the pane's Needs your attention (D2) changes what this review's revision covers: re-read it,
  // keeping the typed name and chosen identity, so Approve is not refused as stale. The approval result is left alone.
  const attentionKey = attention ? `${attention.level}:${attention.explicit ? 1 : 0}` : '';
  const seenAttention = useRef(attentionKey);
  useEffect(() => {
    if (seenAttention.current === attentionKey) return;
    seenAttention.current = attentionKey;
    if (!saved && !saving) void load(true);
  }, [attentionKey]);
  useEffect(() => {
    alive.current = true;
    setSaving(false);
    setSaved(null);
    void load();
    return () => {
      alive.current = false;
      generation.current++;
    };
  }, [load]);
  useEffect(() => {
    if (saved) resultHeading.current?.focus();
  }, [saved]);
  // The result describes an approval that stands. When the Contact's name next changes to anything but the approved
  // name (Reset details, a later edit), it no longer does, so the result closes instead of saying "Name approved".
  const seenName = useRef(contactName);
  useEffect(() => {
    const previous = seenName.current;
    seenName.current = contactName;
    if (saved && contactName !== undefined && contactName !== previous && contactName.trim() !== saved.name)
      onCancel?.();
  }, [contactName, saved, onCancel]);
  // A request to focus waits for the form: Edit can open the pane while the suggestions still load.
  const focusWanted = useRef(focusRequest === undefined || focusOnMount);
  const seenFocus = useRef(focusRequest);
  if (focusRequest !== seenFocus.current) {
    seenFocus.current = focusRequest;
    focusWanted.current = true;
  }
  useEffect(() => {
    if (!loading && !saved && focusWanted.current) {
      input.current?.focus();
      if (focusRequest !== undefined) focusWanted.current = false;
    }
  }, [loading, loadError, saved, focusRequest]);
  const changeSuggestion = async (suggestion: NameSuggestion): Promise<void> => {
    if (!reviewIdentity(suggestion.identity) || saving) return;
    const ticket = ++generation.current;
    setLoading(true);
    setError('');
    try {
      const nextRevision = await brief().contactNameReviewRevision(contactId, suggestion.identity);
      if (ticket !== generation.current) return;
      setSelected(suggestion.identity);
      draftIdentity.current = suggestion.identity;
      setName(suggestion.name);
      setRevision(nextRevision);
      setLoading(false);
      input.current?.focus();
    } catch {
      if (ticket === generation.current) {
        setLoading(false);
        setLoadError(true);
      }
    }
  };
  const approve = async (): Promise<void> => {
    if (saving || loading || !revision || !name.trim() || name.trim().length > CONTACT_NAME_MAX) return;
    const ticket = generation.current;
    setSaving(true);
    setError('');
    try {
      const result = await brief().approveContactName({
        contactId,
        identity: selected,
        name: name.trim(),
        expectedRevision: revision,
      });
      if (ticket !== generation.current) return;
      setSaved({
        ...result,
        name: name.trim(),
        basis: currentAttention.current,
        attention: untouched.level,
        provenance: untouched.provenance,
      });
      onChanged();
    } catch (cause) {
      if (ticket === generation.current)
        setError(
          cause instanceof Error && /stale|changed/.test(cause.message)
            ? 'Review changed. Reload the contact and review your choices before approving.'
            : 'The name could not be saved. Your choices are still here.',
        );
    } finally {
      if (ticket === generation.current) setSaving(false);
    }
  };
  const dismiss = async (suggestion: NameSuggestion): Promise<void> => {
    if (saving || loading || !reviewIdentity(suggestion.identity)) return;
    const ticket = generation.current;
    setSaving(true);
    setError('');
    try {
      const current = await brief().contactNameReviewRevision(contactId, suggestion.identity);
      if (ticket !== generation.current) return;
      await brief().dismissContactNameSuggestion(contactId, suggestion.id, current);
      if (ticket !== generation.current) return;
      await load();
      onChanged();
    } catch {
      if (ticket === generation.current) setError('This suggestion could not be dismissed. Try again.');
    } finally {
      if (alive.current && (ticket === generation.current || ticket + 1 === generation.current)) setSaving(false);
    }
  };
  const undo = async (): Promise<void> => {
    if (!saved || saving) return;
    const ticket = generation.current;
    setSaving(true);
    setError('');
    try {
      await brief().undoContactNameReview(saved.receiptId);
      if (ticket !== generation.current) return;
      setSaved(null);
      onChanged();
      await load();
    } catch {
      if (ticket === generation.current)
        setError('This contact changed after approval. Your newer choices have been kept.');
    } finally {
      if (alive.current && (ticket === generation.current || ticket + 1 === generation.current)) setSaving(false);
    }
  };
  const showEvidence = async (suggestion: NameSuggestion): Promise<void> => {
    const ticket = ++evidenceGeneration.current;
    setEvidenceLoading(suggestion.id);
    setEvidenceError('');
    try {
      const rows = await brief().contactNameSuggestionEvidence(contactId, suggestion.id, 20);
      if (alive.current && ticket === evidenceGeneration.current) setEvidence({ id: suggestion.id, rows });
    } catch {
      if (alive.current && ticket === evidenceGeneration.current)
        setEvidenceError('Evidence could not be loaded. View evidence again to retry.');
    } finally {
      if (alive.current && ticket === evidenceGeneration.current) setEvidenceLoading(null);
    }
  };
  return (
    <section
      className="brief-name-review"
      aria-label="Review contact name"
      aria-busy={loading || saving}
      onKeyDown={(event) => {
        // Escape closes only what can be closed: a named Contact's review, or an approval result. An unnamed Contact's
        // review is the name field itself, so it stays (align-contact-page-with-mocks review finding).
        if (event.key === 'Escape' && !saving && onCancel && (status === 'named' || saved)) {
          event.stopPropagation();
          onCancel();
        }
      }}
    >
      {saved && shown ? (
        <>
          <h2 tabIndex={-1} ref={resultHeading}>
            Name approved
          </h2>
          <p className="brief-name-review__approved">{saved.name}</p>
          <p className="brief-cm-meta">Known contact · Name approved by you</p>
          <div className="brief-name-review__result">
            <h3>Needs your attention</h3>
            <p>
              <strong>{ATTENTION_LABELS[shown.level]}</strong> · {shown.provenance}
            </p>
            {shown.level === 'never' ? (
              <p className="brief-cm-meta">The approved name is saved. This contact stays muted.</p>
            ) : null}
          </div>
          <div className="brief-name-review__actions">
            <Button
              variant="secondary"
              disabled={saving}
              onClick={() => {
                setSaved(null);
                void load(true);
              }}
            >
              Edit name
            </Button>
            <Button variant="ghost" disabled={saving} onClick={() => void undo()}>
              Undo
            </Button>
            {onCancel ? (
              <Button variant="ghost" disabled={saving} onClick={onCancel}>
                Done
              </Button>
            ) : null}
          </div>
        </>
      ) : (
        <>
          <div className="brief-name-review__head">
            <span className="brief-name-review__label">Name in Brief</span>
            {status === 'unnamed' ? <span className="brief-cm-meta">Not approved yet</span> : null}
          </div>
          <p className="brief-cm-meta">{identifier}</p>
          <p>Names in messages, emails and invitations stay suggestions until you approve one.</p>
          {loading ? (
            <p role="status" className="brief-cm-meta">
              Loading name suggestions…
            </p>
          ) : (
            <>
              {loadError ? (
                <div role="alert">
                  <p>Suggestions could not be loaded. Enter a name or link an existing contact.</p>
                  <Button variant="secondary" disabled={saving} onClick={() => void load(true)}>
                    Retry
                  </Button>
                </div>
              ) : null}
              {suggestions.length ? (
                <div className="brief-name-review__suggestions" aria-label="Suggested names">
                  {suggestions.map((suggestion) => (
                    <div className="brief-name-review__suggestion-row" key={suggestion.id}>
                      <button
                        type="button"
                        className="brief-name-review__suggestion"
                        disabled={saving}
                        aria-pressed={
                          name === suggestion.name &&
                          selected.kind === suggestion.identity.kind &&
                          selected.value === suggestion.identity.value
                        }
                        onClick={() => void changeSuggestion(suggestion)}
                      >
                        <strong>{suggestion.name}</strong>
                        <span>
                          {[...new Set(suggestion.evidence.map((item) => labels[item.source] ?? item.source))].join(
                            ' · ',
                          ) || 'Source name'}
                        </span>
                      </button>
                      <InlineAction
                        type="button"
                        className="brief-name-review__evidence"
                        aria-label="View evidence"
                        disabled={saving || evidenceLoading === suggestion.id}
                        onClick={() => void showEvidence(suggestion)}
                      >
                        {evidenceLoading === suggestion.id ? 'Loading…' : 'Evidence'}
                      </InlineAction>
                      <IconButton
                        type="button"
                        label="Dismiss suggestion"
                        className="brief-name-review__dismiss"
                        disabled={saving}
                        onClick={() => void dismiss(suggestion)}
                      >
                        ×
                      </IconButton>
                      {evidence?.id === suggestion.id ? (
                        <ul aria-label="Name evidence" className="brief-cm-meta">
                          {evidence.rows.map((row) => (
                            <li key={`${row.recordId}:${row.revision}`}>
                              {labels[row.source] ?? row.source} · {row.accountLabel ?? 'Account'} ·{' '}
                              {new Date(row.observedAt).toLocaleDateString()} ·{' '}
                              <DrilldownLink to={'/content/' + encodeURIComponent(row.recordId)}>
                                Open record
                              </DrilldownLink>
                            </li>
                          ))}
                        </ul>
                      ) : null}
                    </div>
                  ))}
                </div>
              ) : (
                <p className="brief-cm-meta">
                  No name suggestion is available. Enter a name or link this identity to an existing contact.
                </p>
              )}
              {evidenceError ? <p role="alert">{evidenceError}</p> : null}
              <label htmlFor={nameId} className="brief-name-review__name-label">
                Contact name
              </label>
              <input
                id={nameId}
                ref={input}
                aria-label="Contact name"
                value={name}
                maxLength={CONTACT_NAME_MAX}
                disabled={saving}
                onChange={(event) => setName(event.target.value)}
                autoComplete="off"
              />
              <div className="brief-name-review__actions">
                <Button
                  disabled={saving || !revision || !name.trim() || name.trim().length > CONTACT_NAME_MAX}
                  onClick={() => {
                    if (error.startsWith('Review changed')) {
                      onChanged();
                      void load(true);
                    } else void approve();
                  }}
                >
                  {saving ? 'Saving…' : error ? 'Retry approval' : 'Approve name'}
                </Button>
                <InlineAction type="button" disabled={saving} onClick={() => onLink(selected)}>
                  Link to an existing contact…
                </InlineAction>
                {status === 'named' && onCancel ? (
                  <Button variant="ghost" disabled={saving} onClick={onCancel}>
                    Cancel
                  </Button>
                ) : null}
              </div>
              <p className="brief-cm-meta">Approving uses the Needs your attention choice below.</p>
            </>
          )}
        </>
      )}
      {error ? (
        <p role="alert" className="brief-cm-error">
          {error}
        </p>
      ) : null}
    </section>
  );
}
