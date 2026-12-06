import { Button } from '../ui/button';
import { brief } from '../../lib/brief.js';
import { useEffect, useRef, useState } from 'react';
import { useNavigationNavigate } from '../../lib/navigationHistoryContext.js';
import { conversationHref } from '../../../../shared/web/chat';
export function OpenConversation({ recordId }: { recordId: string }): JSX.Element {
  const navigate = useNavigationNavigate('drilldown'),
    generation = useRef(0),
    [pending, setPending] = useState(false),
    [error, setError] = useState('');
  useEffect(() => {
    generation.current++;
    setPending(false);
    setError('');
    return () => {
      generation.current++;
    };
  }, [recordId]);
  const open = async (): Promise<void> => {
    const current = generation.current;
    setPending(true);
    setError('');
    try {
      const target = await brief().chatRecordTarget(recordId);
      if (current !== generation.current) return;
      if (!target) {
        setError('Conversation unavailable.');
        return;
      }
      navigate(conversationHref(target.conversation, target.messageId, target.parentId ?? undefined));
    } catch {
      if (current === generation.current) setError('Could not open this conversation.');
    } finally {
      if (current === generation.current) setPending(false);
    }
  };
  return (
    <div className="chat-open-conversation">
      <Button variant="secondary" type="button" onClick={() => void open()} disabled={pending}>
        {pending ? 'Opening…' : 'Open conversation'}
      </Button>
      {error && <p role="status">{error}</p>}
    </div>
  );
}
