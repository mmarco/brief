import type { Db } from '../../db/index';
import type { InspectionDetail } from '../../shared/web/sourceInspection';
import { verifiedSlackFile } from '../storage/slackFileStore';
import { inspectedAppleMailFile } from '../storage/appleMailFileStore';
import { verifiedGmailFile } from '../storage/gmailFileStore';
import { verifiedOutlookMailFile } from '../storage/outlookMailFileStore';
import { verifiedImessageFile } from '../storage/imessageFileStore';
import { verifiedWhatsappFile } from '../storage/whatsappFileStore';
import { assertNever } from '../../shared/web/assertNever';

export type FileSource = 'gmail' | 'apple-mail' | 'outlook-mail' | 'imessage' | 'whatsapp' | 'slack';
/** Verify only files exposed by an explicitly requested live detail. Each store owns its lifecycle checks. */
export async function verifyLiveDetailFiles(
  db: Db,
  detail: InspectionDetail,
  filesRoot: (source: FileSource) => string,
  attachmentId?: string,
): Promise<void> {
  const matches = (id: string) => attachmentId === undefined || id === attachmentId;
  switch (detail.source) {
    case 'gmail':
      for (const a of detail.attachments)
        if (matches(a.id) && a.state === 'downloaded') await verifiedGmailFile(db, filesRoot('gmail'), a.id);
      break;
    case 'apple-mail':
      for (const a of detail.attachments)
        if (matches(a.id) && a.state === 'downloaded') await inspectedAppleMailFile(db, filesRoot('apple-mail'), a.id);
      break;
    case 'outlook-mail':
      // A cloud link is never downloaded, so only file and attached-email copies are checked.
      for (const a of detail.attachments)
        if (matches(a.id) && a.state === 'downloaded')
          await verifiedOutlookMailFile(db, filesRoot('outlook-mail'), a.id);
      break;
    case 'imessage':
      for (const a of detail.attachments)
        if (matches(a.id) && a.state === 'copied') await verifiedImessageFile(db, filesRoot('imessage'), a.id);
      break;
    case 'whatsapp':
      for (const a of detail.attachments)
        if (matches(a.id) && a.state === 'downloaded') await verifiedWhatsappFile(db, filesRoot('whatsapp'), a.id);
      break;
    case 'slack':
      for (const a of detail.attachments)
        if (matches(a.id) && a.state === 'downloaded') await verifiedSlackFile(db, filesRoot('slack'), a.id);
      break;
    case 'apple-notes':
    case 'apple-calendar':
    case 'google-calendar':
    case 'google-drive':
    case 'obsidian':
    case 'teams':
      break;
    default:
      assertNever(detail);
  }
}
