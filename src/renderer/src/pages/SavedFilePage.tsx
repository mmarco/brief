import { useCallback, useEffect, useState } from 'react';
import { useParams } from 'react-router-dom';
import type { SavedFileCitation } from '../../../shared/web/types';
import { fileLink } from '../../../shared/web/fileIndex';
import { brief } from '../lib/brief';
import { DrilldownLink as Link } from '../components/NavigationLink';
import { useSourceDataChanged } from '../lib/useSourceDataChanged';

/** A saved file excerpt stays tied to the cited page when its live revision changes. */
export function SavedFilePage(): JSX.Element {
  const { chatId, fileItemId } = useParams<{ chatId: string; fileItemId: string }>();
  const [state, setState] = useState<{ item: SavedFileCitation | null; loading: boolean }>({
    item: null,
    loading: true,
  });
  const [version, setVersion] = useState(0);
  useSourceDataChanged(
    useCallback(() => {
      setState({ item: null, loading: true });
      setVersion((n) => n + 1);
    }, []),
  );
  useEffect(() => {
    let current = true;
    if (!chatId || !fileItemId) {
      setState({ item: null, loading: false });
      return;
    }
    setState({ item: null, loading: true });
    void brief()
      .getChat(chatId)
      .then((chat) => {
        if (current) setState({ item: chat?.files?.find((file) => file.id === fileItemId) ?? null, loading: false });
      })
      .catch(() => {
        if (current) setState({ item: null, loading: false });
      });
    return () => {
      current = false;
    };
  }, [chatId, fileItemId, version]);
  const item = state.item;
  let evidence: { nativeText?: string; ocr?: string; description?: string; snippet?: string } = {};
  if (item) {
    try {
      evidence = JSON.parse(item.sentText) as typeof evidence;
    } catch {
      evidence = {};
    }
  }
  return (
    <main className="brief-ask" style={{ padding: 24 }}>
      <Link to={chatId ? `/ask/${encodeURIComponent(chatId)}` : '/ask'}>Back to Assistant</Link>
      {state.loading ? (
        <p>Loading saved evidence…</p>
      ) : item ? (
        <article>
          <h1>{item.title}</h1>
          <p>
            Page {item.page} · {item.live ? 'Live revision available' : 'Saved excerpt; live revision unavailable'}
          </p>
          <p>{item.status}</p>
          {evidence.nativeText && (
            <section>
              <h2>Text</h2>
              <pre style={{ whiteSpace: 'pre-wrap' }}>{evidence.nativeText}</pre>
            </section>
          )}
          {evidence.ocr && (
            <section>
              <h2>OCR</h2>
              <pre style={{ whiteSpace: 'pre-wrap' }}>{evidence.ocr}</pre>
            </section>
          )}
          {evidence.description && (
            <section>
              <h2>Visual description</h2>
              <pre style={{ whiteSpace: 'pre-wrap' }}>{evidence.description}</pre>
            </section>
          )}
          {!evidence.nativeText && !evidence.ocr && !evidence.description && (
            <pre style={{ whiteSpace: 'pre-wrap' }}>{evidence.snippet ?? item.snippet}</pre>
          )}
          {item.live && (
            <Link to={fileLink({ id: item.fileId, revision: item.revision, page: item.page })}>
              Open page in Knowledge
            </Link>
          )}
        </article>
      ) : (
        <p>Saved file evidence unavailable</p>
      )}
    </main>
  );
}
