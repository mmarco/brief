import { useId, useState } from 'react';
import { useNavigate } from 'react-router-dom';
import { Button } from '../ui/button.js';

/** Navigation carries a draft only. Ask owns the subsequent explicit submission. */
export function AskDraftComposer({ suggestions = [] }: { suggestions?: readonly string[] }): JSX.Element {
  const [draft, setDraft] = useState('');
  const id = useId();
  const navigate = useNavigate();
  return (
    <form
      className="brief-draft"
      onSubmit={(event) => {
        event.preventDefault();
        if (draft.trim()) navigate('/ask', { state: { draft: draft.trim() } });
      }}
    >
      <label htmlFor={id}>Ask about your records</label>
      <p className="muted">Review this draft in Ask, then submit it with the backend chosen in Settings.</p>
      {suggestions.length > 0 ? (
        <div className="brief-draft__suggestions">
          {suggestions.map((question) => (
            <Button key={question} type="button" variant="secondary" size="compact" onClick={() => setDraft(question)}>
              {question}
            </Button>
          ))}
        </div>
      ) : null}
      <textarea
        id={id}
        value={draft}
        onChange={(event) => setDraft(event.target.value)}
        rows={3}
        placeholder="Write a question…"
      />
      <Button type="submit" disabled={!draft.trim()}>
        Continue in Ask
      </Button>
    </form>
  );
}
