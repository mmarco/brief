/**
 * One detail view per source. The switch is exhaustive: a source added to
 * `InspectionDetail` does not compile until it has a view here, so Contacts or
 * Calendar storage bring their own screen instead of fields on a shared one.
 */
import type { InspectionDetail } from '../../../../shared/web/sourceInspection';
import { AppleMailDetailView, GmailDetailView, OutlookMailDetailView, mailTransfersInFlight } from './MailDetail';
import { ImessageDetailView, messageTransfersInFlight } from './MessageDetail';
import { AppleNotesDetailView } from './NotesDetail';
import { GoogleCalendarDetailView } from './CalendarDetail';
import { AppleCalendarDetailView } from './AppleCalendarDetail';
import { WhatsappDetailView, whatsappTransfersInFlight } from './WhatsappDetail';
import { ObsidianDetailView } from './ObsidianDetail';
import { GoogleDriveDetailView } from './GoogleDriveDetail';
import { SlackDetailView, slackTransfersInFlight } from './SlackDetail';
import { TeamsDetailView } from './TeamsDetail';
import type { OnAttachment } from './DetailParts';

export type { AttachmentAction, OnAttachment } from './DetailParts';

export function SourceDetailView({
  detail,
  onAttachment,
  onOpenExternal,
  onOpenRecord = () => undefined,
  onReadChoice,
  mailActions,
  bodyMode,
  onReactionsChanged,
}: {
  detail: InspectionDetail;
  /** A live Slack or WhatsApp record: read it again after a change of its reaction requests. */
  onReactionsChanged?: (() => void) | undefined;
  onReadChoice?: import('./MailMessageActions').ReadChoice | undefined;
  mailActions?: boolean | undefined;
  /** A mail body's presentation (MailDetail): 'original' only in a full reader of a live record. */
  bodyMode?: 'original' | 'markdown' | undefined;
  onAttachment: OnAttachment;
  onOpenExternal: (uri: string) => void;
  /** Open another live record (an Obsidian note's resolved link, another message of a Slack thread). */
  onOpenRecord?: ((recordId: string) => void) | undefined;
}): JSX.Element {
  switch (detail.source) {
    case 'gmail':
      return (
        <GmailDetailView
          detail={detail}
          onAttachment={onAttachment}
          onOpenExternal={onOpenExternal}
          onReadChoice={onReadChoice}
          mailActions={mailActions}
          bodyMode={bodyMode}
        />
      );
    case 'apple-mail':
      return (
        <AppleMailDetailView
          detail={detail}
          onAttachment={onAttachment}
          onOpenExternal={onOpenExternal}
          onReadChoice={onReadChoice}
          mailActions={mailActions}
          bodyMode={bodyMode}
        />
      );
    case 'outlook-mail':
      return (
        <OutlookMailDetailView
          detail={detail}
          onAttachment={onAttachment}
          onOpenExternal={onOpenExternal}
          onReadChoice={onReadChoice}
          mailActions={mailActions}
          bodyMode={bodyMode}
        />
      );
    case 'imessage':
      return <ImessageDetailView detail={detail} onAttachment={onAttachment} />;
    case 'whatsapp':
      return <WhatsappDetailView detail={detail} onAttachment={onAttachment} onReactionsChanged={onReactionsChanged} />;
    case 'google-calendar':
      return <GoogleCalendarDetailView detail={detail} onOpenExternal={onOpenExternal} />;
    case 'google-drive':
      return <GoogleDriveDetailView detail={detail} />;
    case 'apple-calendar':
      return <AppleCalendarDetailView detail={detail} />;
    case 'apple-notes':
      return <AppleNotesDetailView detail={detail} onOpenExternal={onOpenExternal} />;
    case 'obsidian':
      return <ObsidianDetailView detail={detail} onOpenRecord={onOpenRecord} onAttachment={onAttachment} />;
    case 'slack':
      return (
        <SlackDetailView
          detail={detail}
          onAttachment={onAttachment}
          onOpenExternal={onOpenExternal}
          onOpenRecord={onOpenRecord}
          onReactionsChanged={onReactionsChanged}
        />
      );
    case 'teams':
      return <TeamsDetailView detail={detail} />;
    default: {
      const unhandled: never = detail;
      return unhandled;
    }
  }
}

/** Whether a local copy is still being made, so the page keeps refreshing the detail. */
export function transfersInFlight(detail: InspectionDetail): boolean {
  switch (detail.source) {
    case 'gmail':
    case 'apple-mail':
    case 'outlook-mail':
      return mailTransfersInFlight(detail.attachments);
    case 'imessage':
      return messageTransfersInFlight(detail.attachments);
    case 'whatsapp':
      return whatsappTransfersInFlight(detail.attachments);
    case 'slack':
      return slackTransfersInFlight(detail.attachments);
    case 'google-calendar':
      return false; // Attachment links only; nothing is copied.
    case 'google-drive':
      return false;
    case 'apple-notes':
    case 'obsidian': // Embedded media is read from the vault, never copied (D104).
    case 'apple-calendar':
    case 'teams':
      return false; // None stores a file.
    default: {
      const unhandled: never = detail;
      return unhandled;
    }
  }
}
