import { useId, useRef, useState } from 'react';
import { Button } from '../ui/button';
import { Dialog, DialogContent, DialogTitle } from '../ui/dialog';
import { FormField } from '../ui/form-field';
import { composerLinkAddress } from './linkAddress';
import './composerLinkDialog.css';

export function ComposerLinkDialog({
  initial,
  onCancel,
  onSave,
}: {
  initial: { label: string; address: string; editing: boolean };
  onCancel: () => void;
  onSave: (label: string, href: string) => void;
}) {
  const id = useId();
  const url = useRef<HTMLInputElement>(null);
  const [text, setText] = useState(initial.label);
  const [address, setAddress] = useState(initial.address);
  const href = composerLinkAddress(address);
  const label = text.trim() || href;
  const invalidText = /[\]\x60\r\n]/.test(text) || text.length > 2000;
  const valid = href && label && !invalidText;
  return (
    <Dialog
      open
      onOpenChange={(open) => {
        if (!open) onCancel();
      }}
    >
      <DialogContent
        className="composer-link-dialog"
        aria-describedby={undefined}
        onOpenAutoFocus={(event) => {
          event.preventDefault();
          url.current?.focus();
          url.current?.select();
        }}
        onCloseAutoFocus={(event) => event.preventDefault()}
      >
        <DialogTitle>{initial.editing ? 'Edit link' : 'Add link'}</DialogTitle>
        <form
          noValidate
          onSubmit={(event) => {
            event.preventDefault();
            event.stopPropagation();
            if (valid) onSave(label, href);
          }}
        >
          <FormField
            controlId={id + '-text'}
            label="Text"
            error={invalidText ? 'Use a single line without closing brackets or backticks.' : null}
          >
            {(attrs) => (
              <input {...attrs} value={text} placeholder="Text to display" onChange={(e) => setText(e.target.value)} />
            )}
          </FormField>
          <FormField
            controlId={id + '-link'}
            label="Link"
            error={address && !href ? 'Enter a valid http:// or https:// address.' : null}
          >
            {(attrs) => (
              <input
                {...attrs}
                ref={url}
                type="url"
                autoComplete="off"
                value={address}
                onChange={(e) => setAddress(e.target.value)}
              />
            )}
          </FormField>
          <div className="composer-link-dialog__actions">
            <Button type="button" variant="secondary" onClick={onCancel}>
              Cancel
            </Button>
            <Button type="submit" disabled={!valid}>
              Save
            </Button>
          </div>
        </form>
      </DialogContent>
    </Dialog>
  );
}
