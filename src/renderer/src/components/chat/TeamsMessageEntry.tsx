/**
 * The Teams entry of the shared message toolbar (unify-teams-shared-surfaces D5): the parts of a Teams message that
 * only the Teams action owner can do. Each part shows only where CHAT_CAPABILITIES and the held grant allow it, and
 * each sends only on the user's explicit choice: own-message edit and delete, a reaction from the offered choices and
 * a file preview. A Teams message star is the shared Brief star of its record (unify-teams-shared-surfaces 5.10): the
 * shared toolbar shows it, Only in Brief.
 */
import { useEffect, useRef, useState, type ReactNode } from 'react';
import type { ChatMessage } from '../../../../shared/web/chat';
import type { TeamsDetail } from '../../../../shared/web/sourceInspection';
import { brief } from '../../lib/brief';
import { Button, IconButton } from '../ui/button';
import { Dialog, DialogContent, DialogDescription, DialogTitle } from '../ui/dialog';
import { DropdownMenuItem } from '../ui/dropdown-menu';
import { Icon } from '../ui/Icon';
import { Popover, PopoverContent, PopoverTrigger } from '../ui/popover';
import { submitTeamsMessageAction } from './TeamsMessageActions';
import { useTeamsChat, useTeamsGrant } from './teamsChat';

type Preview = { url: string; grantId: string } | null;

/** The trigger of the shared menu that holds a selected item: Radix names it in the menu's aria-labelledby. */
function menuTrigger(target: EventTarget | null): HTMLElement | null {
  const menu = target instanceof Element ? target.closest('[role="menu"]') : null;
  const id = menu?.getAttribute('aria-labelledby');
  return id ? document.getElementById(id) : null;
}

/** A saved Teams image, previewed through a main-owned media grant that is released when the preview closes. */
export function TeamsFilePreview({ name, open }: { name: string; open: () => Promise<Preview> }): JSX.Element {
  const [grant, show] = useState<Preview>(null);
  const [failed, fail] = useState(false);
  const [busy, setBusy] = useState(false);
  const sequence = useRef(0);
  useEffect(
    () => () => {
      sequence.current++;
      if (grant) void brief().releaseContentMedia(grant.grantId);
    },
    [grant],
  );
  return (
    <>
      <Button
        variant="ghost"
        size="compact"
        disabled={busy}
        onClick={async () => {
          const ticket = ++sequence.current;
          fail(false);
          setBusy(true);
          try {
            const loaded = await open();
            if (ticket === sequence.current) show(loaded);
            else if (loaded) void brief().releaseContentMedia(loaded.grantId);
          } catch {
            if (ticket === sequence.current) fail(true);
          } finally {
            if (ticket === sequence.current) setBusy(false);
          }
        }}
      >
        Preview {name}
      </Button>
      {failed && <span role="alert">File preview is unavailable.</span>}
      {grant && (
        <Dialog
          open
          onOpenChange={(value) => {
            if (!value) show(null);
          }}
        >
          <DialogContent>
            <DialogTitle>{name}</DialogTitle>
            <DialogDescription>Saved Teams image</DialogDescription>
            <img
              style={{ maxWidth: '100%', maxHeight: '70vh', objectFit: 'contain' }}
              src={grant.url}
              alt={name}
              onError={() => {
                show(null);
                fail(true);
              }}
            />
          </DialogContent>
        </Dialog>
      )}
    </>
  );
}

export interface TeamsMessageParts {
  react: ReactNode;
  menuItems: ReactNode;
  overlay: ReactNode;
  files: ReactNode;
}

/** The Teams parts of one held message; null for every other source. */
export function useTeamsMessageParts(message: ChatMessage, compact: boolean): TeamsMessageParts | null {
  const chat = useTeamsChat();
  const detail: TeamsDetail | null = message.detail?.source === 'teams' ? message.detail : null;
  const root = message.parentId;
  const grant = useTeamsGrant(chat, root, message.nativeId, detail && !message.deleted ? detail.teamsRevision : null);
  const [mode, setMode] = useState<'idle' | 'edit' | 'delete' | 'busy' | 'uncertain' | 'refused'>('idle');
  const [body, setBody] = useState(message.bodyMd ?? '');
  const [reacting, setReacting] = useState(false);
  const editor = useRef<HTMLTextAreaElement>(null);
  const cancel = useRef<HTMLButtonElement>(null);
  // The toolbar's menu button that opened Edit or Delete. Focus goes back to it when the change ends or is cancelled.
  const trigger = useRef<HTMLElement | null>(null);
  const previous = useRef(mode);
  useEffect(() => {
    const was = previous.current;
    previous.current = mode;
    if (mode === 'edit' || mode === 'delete') {
      // The shared menu gives focus back to its trigger as it closes, after this commit. Take focus after that.
      const timer = setTimeout(() => (mode === 'edit' ? editor : cancel).current?.focus(), 0);
      return () => clearTimeout(timer);
    }
    if (mode === 'idle' && was !== 'idle') trigger.current?.focus({ preventScroll: true });
  }, [mode]);
  if (!detail) return null;
  // Without the Teams context (the Ask thread pane) no Teams action is offered: edit, delete and reactions need the
  // Teams action owner. The shared Star stays: it writes a Brief star only.
  if (!chat)
    return {
      react: null,
      menuItems: null,
      overlay: null,
      files: detail.files.length ? (
        <div>
          {detail.files.map((file) => (
            <div className="teams-file" key={file.id}>
              {file.name}
            </div>
          ))}
        </div>
      ) : null,
    };
  const conversation = chat.conversation;
  // Main reports a change of this message that is in flight or uncertain. The row's own state is lost when the
  // virtualized history remounts it, so this held fact shows the uncertain state too.
  const uncertain = mode === 'uncertain' || (mode !== 'busy' && !!grant?.pending);
  // The Teams fences need the channel's team, and a reply's root in a channel.
  // A change that is in flight or uncertain offers no second change: an uncertain change is never retried from here.
  const native =
    !!conversation &&
    mode !== 'busy' &&
    !uncertain &&
    (conversation.kind === 'channel' ? !!conversation.teamId : root === null);
  const edit = native && !!grant?.edit && !detail.files.length;
  const remove = native && !!grant?.delete;
  const reactions = native && conversation.kind !== 'channel' ? (grant?.reactions ?? null) : null;
  const noun = root ? 'reply' : conversation?.kind === 'channel' ? 'post' : 'message';
  const run = async (
    action: { kind: 'edit'; body: string } | { kind: 'delete' } | { kind: 'reaction'; emoji: string | null },
  ): Promise<void> => {
    if (!conversation) return;
    setMode('busy');
    try {
      const result = await submitTeamsMessageAction(
        chat.accountKey,
        conversation,
        { id: message.nativeId, revision: detail.teamsRevision },
        root,
        action,
      );
      if (result === 'confirmed') setMode('idle');
      else setMode(result);
    } catch {
      setMode('uncertain');
    }
    // Read the held grants again: main now reports a pending change, or the new revision.
    chat.refresh();
  };
  const size = compact ? 'small' : 'default';
  return {
    react: reactions ? (
      <Popover open={reacting} onOpenChange={setReacting}>
        <PopoverTrigger asChild>
          <IconButton variant="ghost" size={size} type="button" label="React" title="React">
            <Icon name="add_reaction" size={16} />
          </IconButton>
        </PopoverTrigger>
        <PopoverContent className="teams-reaction-picker" aria-label="Choose a reaction">
          {reactions.choices.map((emoji) => {
            const current = reactions.current === emoji;
            return (
              <Button
                size="compact"
                variant="ghost"
                key={emoji}
                aria-pressed={current}
                aria-label={(current ? 'Remove ' : 'React with ') + emoji}
                onClick={() => {
                  setReacting(false);
                  void run({ kind: 'reaction', emoji: current ? null : emoji });
                }}
              >
                {emoji}
              </Button>
            );
          })}
        </PopoverContent>
      </Popover>
    ) : null,
    menuItems: (
      <>
        {edit && (
          <DropdownMenuItem
            onSelect={(event) => {
              trigger.current = menuTrigger(event.target);
              setMode('edit');
            }}
          >
            <Icon name="edit" size={18} />
            Edit {noun}
          </DropdownMenuItem>
        )}
        {remove && (
          <DropdownMenuItem
            className="teams-delete-action"
            onSelect={(event) => {
              trigger.current = menuTrigger(event.target);
              setMode('delete');
            }}
          >
            <Icon name="delete" size={18} />
            Delete {noun}
          </DropdownMenuItem>
        )}
      </>
    ),
    overlay:
      mode === 'busy' ? (
        <p className="chat-message-actions__feedback" role="status">
          Checking with Teams…
        </p>
      ) : uncertain ? (
        <p className="chat-message-actions__feedback" role="alert">
          Couldn’t confirm the change. Check Teams before trying again.
        </p>
      ) : mode === 'refused' ? (
        <p className="chat-message-actions__feedback" role="alert">
          Teams refused the change.
        </p>
      ) : mode === 'edit' ? (
        <div className="teams-message-editor">
          <textarea
            ref={editor}
            aria-label={'Edit ' + noun}
            value={body}
            onChange={(e) => setBody(e.currentTarget.value)}
          />
          <div className="teams-message-editor__actions">
            <Button
              size="compact"
              variant="ghost"
              onClick={() => {
                setBody(message.bodyMd ?? '');
                setMode('idle');
              }}
            >
              Cancel
            </Button>
            <Button
              size="compact"
              disabled={!edit || !body.trim() || body === message.bodyMd}
              onClick={() => void run({ kind: 'edit', body })}
            >
              <Icon name="check" size={16} /> Save changes
            </Button>
          </div>
        </div>
      ) : mode === 'delete' ? (
        <Dialog
          open
          onOpenChange={(open) => {
            if (!open) setMode('idle');
          }}
        >
          <DialogContent
            className="teams-delete-dialog"
            onOpenAutoFocus={(event) => {
              event.preventDefault();
              cancel.current?.focus();
            }}
            onCloseAutoFocus={(event) => {
              event.preventDefault();
              trigger.current?.focus({ preventScroll: true });
            }}
          >
            <DialogTitle>Delete this {noun}?</DialogTitle>
            <DialogDescription>
              This removes your {noun} from {conversation?.name ?? 'this conversation'} in Microsoft Teams.
              {conversation?.kind === 'channel'
                ? ' The channel will stay in place.'
                : ' You cannot undo this in Brief.'}
            </DialogDescription>
            <div className="teams-delete-preview">
              <p>{message.bodyMd}</p>
              {detail.files.map((file) => (
                <p key={file.id}>{file.name}</p>
              ))}
            </div>
            <div className="teams-delete-buttons">
              <Button ref={cancel} size="compact" variant="ghost" onClick={() => setMode('idle')}>
                Cancel
              </Button>
              <Button size="compact" disabled={!remove} onClick={() => void run({ kind: 'delete' })}>
                <Icon name="delete" size={16} /> Delete {noun}
              </Button>
            </div>
          </DialogContent>
        </Dialog>
      ) : null,
    files: detail.files.length ? (
      <div>
        {detail.files.map((file) => (
          <div className="teams-file" key={file.id}>
            {conversation && grant?.previewFiles.includes(file.id) ? (
              <TeamsFilePreview
                name={file.name}
                open={() => brief().previewTeamsFile(chat.accountKey, conversation.id, message.nativeId, file.id)}
              />
            ) : (
              file.name
            )}
          </div>
        ))}
      </div>
    ) : null,
  };
}
