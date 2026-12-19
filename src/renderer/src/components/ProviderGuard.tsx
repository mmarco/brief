import { useLayoutEffect, useState, useRef } from 'react';
import { registerSettingsGuard } from '../lib/settingsLeave';
import { Button } from './ui/button';
import { Dialog, DialogContent, DialogTitle, DialogDescription } from './ui/dialog';

export function DiscardPrompt({ keep, discard }: { keep: () => void; discard: () => void }) {
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) keep();
      }}
    >
      <DialogContent showClose={false}>
        <DialogTitle>Discard changes?</DialogTitle>
        <DialogDescription>Your edits to this provider have not been saved.</DialogDescription>
        <div className="provider-actions">
          <Button type="button" variant="secondary" onClick={keep}>
            Keep editing
          </Button>
          <Button type="button" onClick={discard}>
            Discard changes
          </Button>
        </div>
      </DialogContent>
    </Dialog>
  );
}

export function ProviderGuard({ dirty, busy, clear }: { dirty: boolean; busy: boolean; clear: () => void }) {
  const [prompt, setPrompt] = useState(false);
  const pending = useRef<((leave: boolean) => void) | null>(null);
  useLayoutEffect(() => {
    if (!dirty && !busy) return;
    const unregister = registerSettingsGuard(() => {
      if (busy || pending.current) return Promise.resolve(false);
      return new Promise<boolean>((resolve) => {
        pending.current = resolve;
        setPrompt(true);
      });
    });
    // A macOS window can close independently of app quit.
    function beforeClose(event: BeforeUnloadEvent) {
      event.preventDefault();
      event.returnValue = true;
      if (!busy && !pending.current) {
        pending.current = (discard) => {
          if (discard) setTimeout(() => window.close(), 0);
        };
        setPrompt(true);
      }
    }
    window.addEventListener('beforeunload', beforeClose);
    return () => {
      unregister();
      window.removeEventListener('beforeunload', beforeClose);
      pending.current?.(false);
      pending.current = null;
    };
  }, [busy, dirty]);
  if (!prompt) return null;
  function decide(leave: boolean) {
    const resolve = pending.current;
    pending.current = null;
    setPrompt(false);
    if (leave) clear();
    resolve?.(leave);
  }
  return <DiscardPrompt keep={() => decide(false)} discard={() => decide(true)} />;
}
