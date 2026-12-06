import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { Avatar } from '../../src/renderer/src/components/Avatar';
import { GroupPills } from '../../src/renderer/src/components/contacts/GroupPills';
import { ReaderAttachmentRow } from '../../src/renderer/src/components/content-detail/ReaderAttachmentRow';
import { EmojiPicker, type PickedEmoji } from '../../src/renderer/src/components/emoji/EmojiPicker';
import { RecordRowContent, recordRowClass } from '../../src/renderer/src/components/RecordRow';
import { Button, IconButton, InlineAction } from '../../src/renderer/src/components/ui/button';
import { FormField } from '../../src/renderer/src/components/ui/form-field';
import { Icon } from '../../src/renderer/src/components/ui/Icon';
import '../../src/renderer/src/styles/fonts.css';
import '../../src/renderer/src/styles/tokens.css';
import '../../src/renderer/src/styles.css';
import '../../src/renderer/src/styles/search.css';
import '../../src/renderer/src/styles/contact.css';
import '../../src/renderer/src/styles/reader.css';
import '../../src/renderer/src/styles/source-readers.css';
import './gallery.css';

const longLabel = 'Save a copy of the quarterly planning notes for the entire regional team';
const longFilename = 'quarterly-planning-notes-and-follow-up-actions-for-the-entire-regional-team-2026-11-01.pdf';
const noop = (): void => {};
/** Custom emoji with no saved image (a placeholder) and an alias, so the gallery requests no image. */
const galleryCustomEmoji = [
  { name: 'shipit', image: null, animated: false, aliasChar: null },
  { name: 'yay', image: null, animated: false, aliasChar: '🎉' },
  { name: 'regional-planning-team-celebration', image: null, animated: false, aliasChar: null },
];
const galleryAccount = '00000000-0000-4000-8000-0000000000aa';
const pickedText = (emoji: PickedEmoji | null): string =>
  emoji === null ? 'None' : 'char' in emoji ? emoji.char : `:${emoji.custom}:`;

function ExampleSet({ theme, width }: { theme: 'light' | 'dark'; width: 'wide' | 'narrow' }): JSX.Element {
  const [activations, setActivations] = useState(0);
  const [picked, setPicked] = useState<PickedEmoji | null>(null);
  return (
    <section
      className={`brief-theme gallery-panel gallery-panel--${width}`}
      data-theme={theme}
      data-testid={`${theme}-${width}`}
    >
      <header className="gallery-head">
        <div>
          <p className="gallery-eyebrow">Brief component gallery · {width}</p>
          <h1>{theme === 'light' ? 'Light' : 'Dark'} components</h1>
        </div>
        <span role="status" data-testid={`${theme}-${width}-activation-count`}>
          Activations: {activations}
        </span>
      </header>

      <div className="gallery-grid">
        <section className="gallery-card" aria-label="Actions">
          <h2>Actions</h2>
          <div className="gallery-actions">
            <Button onClick={() => setActivations((count) => count + 1)}>Create contact</Button>
            <Button variant="secondary" onClick={noop}>
              Connect account
            </Button>
            <Button variant="ghost" size="compact" onClick={noop}>
              Open details
            </Button>
            <Button disabled onClick={noop}>
              Disabled
            </Button>
            <Button aria-busy="true" onClick={noop}>
              Saving…
            </Button>
            <Button disabled title="Not available until the file is ready" onClick={noop}>
              Unavailable
            </Button>
            <Button variant="secondary" onClick={noop}>
              {longLabel}
            </Button>
            <IconButton label="More actions" size="compact" onClick={noop}>
              <Icon name="more_horiz" />
            </IconButton>
            <InlineAction onClick={noop}>Edit identity</InlineAction>
          </div>
          <p className="gallery-hint">
            Use Tab and Enter on Create contact. Hover and focus use the shared action skin.
          </p>
        </section>

        <section className="gallery-card" aria-label="Fields">
          <h2>Fields</h2>
          <FormField
            controlId={`${theme}-${width}-name`}
            label="Contact name"
            required
            description="Use the name from the person's card."
          >
            {(attributes) => <input {...attributes} defaultValue="Maya Chen" />}
          </FormField>
          <FormField
            controlId={`${theme}-${width}-identity`}
            label="Email or phone"
            error="Enter an email address or a phone number."
          >
            {(attributes) => <input {...attributes} defaultValue="invalid identity" />}
          </FormField>
          <FormField controlId={`${theme}-${width}-note`} label="Note">
            {(attributes) => <textarea {...attributes} defaultValue="Ask about the November planning review." />}
          </FormField>
          <FormField controlId={`${theme}-${width}-select`} label="Native select">
            {(attributes) => (
              <select {...attributes} defaultValue="gmail">
                <option value="gmail">Gmail</option>
                <option value="slack">Slack</option>
              </select>
            )}
          </FormField>
        </section>

        <section className="gallery-card" aria-label="People">
          <h2>People</h2>
          <div className="gallery-person">
            <Avatar name="Maya Chen" uri={null} size="md" />
            <div>
              <strong>Maya Chen</strong>
              <span>Known contact · missing image fallback</span>
            </div>
            <GroupPills
              groups={[
                {
                  id: 'team',
                  name: 'Regional planning team with a long name',
                  rank: 1,
                  level: 'usual',
                  origin: 'local',
                },
                {
                  id: 'staff',
                  name: 'Staff',
                  rank: 2,
                  level: 'quiet',
                  origin: 'imported',
                  scopeName: 'Google Contacts',
                },
              ]}
              onRemove={noop}
            />
          </div>
          <div className="gallery-person">
            <Avatar name="unknown@example.test" nameKnown={false} uri={null} size="md" />
            <div>
              <strong>Unknown person</strong>
              <span>Identifier only · glyph fallback</span>
            </div>
          </div>
        </section>

        <section className="gallery-card" aria-label="Record rows">
          <h2>Record rows</h2>
          <div className={recordRowClass({ selected: true })}>
            <RecordRowContent
              source="gmail"
              label="Gmail"
              lead="Quarterly planning"
              excerpt="A long message preview about deliverables and handoffs"
              where="Inbox"
              people="Maya Chen"
              date="Nov 1"
            />
          </div>
          <div className={recordRowClass({ dense: true })}>
            <RecordRowContent
              source="slack"
              label="Slack"
              lead="Design review"
              excerpt="The component examples are ready"
              where="#design"
              date="Oct 30"
              dense
            />
          </div>
        </section>

        <section className="gallery-card" aria-label="Emoji picker">
          <h2>Emoji picker</h2>
          <div className="gallery-actions">
            <EmojiPicker
              trigger={
                <IconButton label="Emoji" size="compact">
                  <Icon name="add_reaction" />
                </IconButton>
              }
              recent={[{ char: '🙏' }, { custom: 'shipit', accountId: galleryAccount }]}
              onPick={setPicked}
            />
            <EmojiPicker
              trigger={
                <IconButton label="Emoji with custom emoji" size="compact">
                  <Icon name="add_reaction" />
                </IconButton>
              }
              custom={galleryCustomEmoji}
              accountId={galleryAccount}
              recent={[{ char: '🙏' }, { custom: 'shipit', accountId: galleryAccount }]}
              onPick={setPicked}
            />
            <span role="status" data-testid={`${theme}-${width}-emoji`}>
              Chosen: {pickedText(picked)}
            </span>
          </div>
          <p className="gallery-hint">
            The first picker has no custom section. The second lists one workspace&apos;s custom emoji.
          </p>
        </section>

        <section className="gallery-card gallery-card--attachments" aria-label="Reader attachments">
          <h2>Reader attachments</h2>
          <ul className="content-inspector__attachments gallery-files">
            <ReaderAttachmentRow
              attachmentId="mail-local-1"
              filename={longFilename}
              size={2048}
              mimeType="application/pdf"
              bytes={2048}
              state="downloaded"
              filenameAction={{
                disabled: true,
                onActivate: undefined,
                unavailableReason:
                  'PDF preview is preparing or unavailable here. Reveal remains available in the reader.',
              }}
              actions={[{ key: 'save', label: 'Save copy', onClick: noop }]}
            />
            <ReaderAttachmentRow
              attachmentId="whatsapp-remote-1"
              filename="field-photo.jpg"
              size={null}
              mimeType="image/jpeg"
              bytes={null}
              state="on-demand"
              filenameAction={{ onActivate: undefined, unavailableReason: 'Reconnect to download' }}
              feedback={<span>Reconnect to download</span>}
              actions={[{ key: 'retry', label: 'Retry', disabled: true, onClick: noop }]}
            />
            <ReaderAttachmentRow
              attachmentId="slack-downloading"
              filename="meeting-notes.txt"
              size={2048}
              mimeType="text/plain"
              bytes={1024}
              state="downloading"
              filenameAction={{ onActivate: undefined }}
              actions={[{ key: 'cancel', label: 'Cancel download', onClick: noop }]}
              progress="Downloading…"
            />
          </ul>
        </section>
      </div>
    </section>
  );
}

function Gallery(): JSX.Element {
  return (
    <main className="gallery">
      <ExampleSet theme="light" width="wide" />
      <ExampleSet theme="dark" width="wide" />
      <ExampleSet theme="light" width="narrow" />
      <ExampleSet theme="dark" width="narrow" />
    </main>
  );
}

// Radix portals (the emoji picker's popover) mount on the body, so the body carries the Manuscript roles as AppShell does.
document.body.classList.add('brief-theme');
document.body.dataset.theme = 'light';

const root = document.getElementById('root');
if (!root) throw new Error('Missing #root');
createRoot(root).render(
  <React.StrictMode>
    <Gallery />
  </React.StrictMode>,
);
