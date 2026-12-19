/**
 * The fixture iCloud Mail service (add-browser-session-sources D10, tasks 10.2 and 10.4): `mailws2` on the app's
 * fixture host, in the form of the real answers (2026-12-06). It keeps IMAP state: each folder has a UID validity and
 * a mod-sequence, each change takes the next mod-sequence, and a removal is a `* VANISHED` event. `message/get` without
 * `dontMarkAsRead: true` marks the message read, as IMAP's FETCH would, so a test sees any read-state change. All
 * values are invented.
 *
 * The fault hooks of the item resilience suite (make-source-imports-resilient 11.1): `setMessageFault` for 1 message,
 * `refuseFolder` for the list of 1 folder, `breakList` for a list answer of another form, and `heal`.
 */
import type { FixtureReply, FixtureRoute } from '../../../../shared/node/browser-session/testing/fixturePageServer';

export interface FixtureMail {
  uid: number;
  folder: string;
  subject: string;
  from: string;
  to: string[];
  receivedAt: number;
  html?: string;
  text?: string;
  seen?: boolean;
  flagged?: boolean;
  attachment?: { name: string; type: string; bytes: Buffer };
  /** More files, as a draft save with several file parts stores them. */
  files?: Array<{ name: string; type: string; bytes: Buffer }>;
  messageId?: string;
  inReplyTo?: string;
  threadId?: string;
}

interface Folder {
  id: string;
  name: string;
  uidValidity: number;
  nextUid: number;
}

export interface MailWebFixture {
  route: FixtureRoute;
  add(mail: Omit<FixtureMail, 'uid'> & { uid?: number }): FixtureMail;
  remove(folder: string, uid: number): void;
  setSeen(folder: string, uid: number, seen: boolean): void;
  message(folder: string, uid: number): FixtureMail | undefined;
  messages(folder: string): FixtureMail[];
  unseen(): number;
  calls(): string[];
  /** Every raw message download, with the message's read state at that time. */
  downloads(): Array<{ folder: string; uid: number; seen: boolean }>;
  /** Every write call, by its method. */
  writes(): string[];
  /** A send reaches Sent Messages (true, the default), or never shows there. */
  deliverSends(on: boolean): void;
  /** The next `geqs/query` of messages answers a form that is not the real one. */
  breakList(): void;
  /** The next draft save is stored, and its answer says that the session needs a sign-in (401). */
  signOutAfterNextSave(): void;
  /**
   * Gives 1 message a fault until `heal` or a call with null (make-source-imports-resilient 11.1). `thread-refused`:
   * `thread/get` of its thread answers 404. `thread-server-error`: `thread/get` of its thread answers 500. `no-subject`:
   * its thread entry has no `subject`. `long-file-name`: its thread entry has a file part whose `fileName` is longer
   * than the limit. `not-in-thread`: `thread/get` of its thread leaves it out, as the real service did for 3 of 5
   * sampled messages (2026-12-09); `message/get` still gives it. `missing`: `thread/get` leaves it out and
   * `message/get` of it answers 404.
   */
  setMessageFault(folder: string, uid: number, fault: MailMessageFault | null): void;
  /** The message list of the folder answers 403 until `heal` or a call with false. */
  refuseFolder(folder: string, on?: boolean): void;
  /** Ends every message fault and every refused folder. */
  heal(): void;
}

/** A fault of 1 message (`setMessageFault`). */
export type MailMessageFault =
  'thread-refused' | 'thread-server-error' | 'no-subject' | 'long-file-name' | 'not-in-thread' | 'missing';

const FLAG = { seen: 32, flagged: 4, attachment: 1 << 19 };

/** `from`: the account's iCloud Mail From address, which the mail preferences give. */
export function createMailWebFixture(o: { from?: string } = {}): MailWebFixture {
  const folders = new Map<string, Folder>();
  const mails: FixtureMail[] = [];
  const events: Array<{ folder: string; modseq: number; text: string }> = [];
  let modseq = 100;
  let broken = false;
  const calls: string[] = [];
  const downloads: Array<{ folder: string; uid: number; seen: boolean }> = [];
  const writes: string[] = [];
  let deliver = true;
  /** The file parts uploaded for the next draft save, by their guid. */
  const uploaded = new Map<string, { name: string; type: string; bytes: Buffer }>();
  const folder = (name: string): Folder => {
    let f = folders.get(name);
    if (!f) {
      f = { id: String(folders.size + 10), name, uidValidity: 1000 + folders.size, nextUid: 1 };
      folders.set(name, f);
    }
    return f;
  };
  for (const name of ['INBOX', 'Drafts', 'Sent Messages', 'Junk', 'Deleted Messages', 'Archive']) folder(name);
  let signOutAfterSave = false;
  const faults = new Map<string, MailMessageFault>();
  const refused = new Set<string>();
  const faultOf = (m: FixtureMail) => faults.get(`${m.folder}/${m.uid}`);
  const json = (body: unknown): FixtureReply => ({ type: 'application/json', body: JSON.stringify(body) });
  const flags = (m: FixtureMail) =>
    (m.seen ? FLAG.seen : 0) | (m.flagged ? FLAG.flagged : 0) | (m.attachment ? FLAG.attachment : 0);
  const parts = (m: FixtureMail) => [
    ...(m.text !== undefined
      ? [
          {
            jsonType: 'PartDescriptor',
            partId: '1.1',
            contentType: 'text/plain',
            params: 'charset=utf-8',
            encoding: 'quoted-printable',
            size: m.text.length,
            isAttach: false,
          },
        ]
      : []),
    ...(m.html !== undefined
      ? [
          {
            jsonType: 'PartDescriptor',
            partId: '1.2',
            contentType: 'text/html',
            params: 'charset=utf-8',
            encoding: 'quoted-printable',
            size: m.html.length,
            isAttach: false,
          },
        ]
      : []),
    ...(m.attachment
      ? [
          {
            jsonType: 'PartDescriptor',
            partId: '2',
            contentType: m.attachment.type,
            params: `name="${m.attachment.name}"`,
            encoding: 'base64',
            size: Math.ceil(m.attachment.bytes.length / 3) * 4,
            isAttach: true,
            disposition: 'ATTACHMENT',
            fileName: m.attachment.name,
          },
        ]
      : []),
  ];
  const header = (m: FixtureMail) =>
    [
      `From: ${m.from}`,
      `To: ${m.to.join(', ')}`,
      `Subject: ${m.subject}`,
      `Date: ${new Date(m.receivedAt).toUTCString()}`,
      `Message-ID: ${m.messageId ?? `<m${m.uid}.${m.folder.replace(/\W/g, '')}@fixture.example>`}`,
      ...(m.inReplyTo ? [`In-Reply-To: ${m.inReplyTo}`, `References: ${m.inReplyTo}`] : []),
      `Content-Type: ${m.attachment ? 'multipart/mixed' : m.html !== undefined && m.text !== undefined ? 'multipart/alternative' : m.html !== undefined ? 'text/html' : 'text/plain'}`,
    ].join('\r\n');
  const api: MailWebFixture = {
    add(input) {
      const f = folder(input.folder);
      const mail: FixtureMail = { ...input, uid: input.uid ?? f.nextUid };
      f.nextUid = Math.max(f.nextUid, mail.uid + 1);
      mails.push(mail);
      modseq++;
      return mail;
    },
    remove(name, uid) {
      const i = mails.findIndex((m) => m.folder === name && m.uid === uid);
      if (i >= 0) mails.splice(i, 1);
      events.push({ folder: name, modseq: ++modseq, text: `* VANISHED ${uid}` });
    },
    setSeen(name, uid, seen) {
      const m = mails.find((x) => x.folder === name && x.uid === uid);
      if (m) m.seen = seen;
      events.push({
        folder: name,
        modseq: ++modseq,
        text: `* ${uid} FETCH (UID ${uid} MODSEQ (${modseq}) FLAGS (${seen ? '\\Seen' : ''}))`,
      });
    },
    message: (name, uid) => mails.find((m) => m.folder === name && m.uid === uid),
    messages: (name) => mails.filter((m) => m.folder === name),
    unseen: () => mails.filter((m) => !m.seen).length,
    calls: () => [...calls],
    downloads: () => [...downloads],
    writes: () => [...writes],
    deliverSends: (on) => void (deliver = on),
    breakList: () => void (broken = true),
    signOutAfterNextSave: () => void (signOutAfterSave = true),
    setMessageFault(name, uid, fault) {
      if (fault === null) faults.delete(`${name}/${uid}`);
      else faults.set(`${name}/${uid}`, fault);
    },
    refuseFolder(name, on = true) {
      if (on) refused.add(name);
      else refused.delete(name);
    },
    heal() {
      faults.clear();
      refused.clear();
    },
    route(request) {
      if (request.provider !== 'apple' || request.app !== 'icloud') return undefined;
      const url = new URL(request.path, 'http://fixture.invalid');
      if (/^\/cc\/mail\/v1\/account\/\d+\/preference\/web\/all$/.test(url.pathname))
        return {
          type: 'application/json',
          body: JSON.stringify({ sharedPreference: { sendMailFromAddress: o.from ?? 'fixture-user@icloud.com' } }),
        };
      if (!url.pathname.startsWith('/mailws2/')) return undefined;
      calls.push(`${request.method} ${url.pathname}`);
      if (request.method === 'OPTIONS') return { status: 204, body: '' };
      if (url.pathname === '/mailws2/v1/message/part' && request.method === 'POST') {
        writes.push('message/part');
        const bytes = request.bytes ?? Buffer.from(request.body ?? '', 'latin1');
        const guid = `part-${uploaded.size + 1}`;
        const name = url.searchParams.get('X-name') ?? 'file';
        const type = url.searchParams.get('X-type') ?? 'application/octet-stream';
        uploaded.set(guid, { name, type, bytes });
        return json({
          uid: '0',
          messagePart: {
            guid,
            datatype: type,
            encoding: 'base64',
            name,
            url: `/mailws2/v1/message/part?guid=${guid}`,
            size: bytes.length,
          },
        });
      }
      const body = JSON.parse(request.body || '{}') as Record<string, any>; // eslint-disable-line @typescript-eslint/no-explicit-any -- a fixture's free-form request
      const session = {
        folder: body.sessionHeaders?.folder ?? null,
        modseq,
        threadmodseq: modseq,
        condstore: 1,
        qresync: 1,
        threadmode: 1,
      };
      const path = url.pathname.replace('/mailws2/v1', '');
      if (path === '/geqs/query' && body.domain === 'mailbox')
        return json({
          domainObjects: [...folders.values()].map((f) => ({
            identifier: f.id,
            name: f.name,
            uidValidity: f.uidValidity,
            messageCount: mails.filter((m) => m.folder === f.name).length,
            unseenCount: mails.filter((m) => m.folder === f.name && !m.seen).length,
            flags: 0,
          })),
        });
      if (path === '/geqs/query' && body.domain === 'email') {
        if (broken) {
          broken = false;
          return json({ objects: [] });
        }
        const f = [...folders.values()].find((x) => x.id === body.predicate?.value);
        if (f && refused.has(f.name)) return { status: 403, ...json({ errorCode: 'FORBIDDEN' }) };
        const and = (body.predicate?.and ?? []) as Array<{
          type: string;
          value: number;
          expression: { property: string };
        }>;
        const gt =
          and.find((c) => c.expression?.property === 'stateInternalDate' && c.type === 'gt')?.value ?? -Infinity;
        const lt =
          and.find((c) => c.expression?.property === 'stateInternalDate' && c.type === 'lt')?.value ?? Infinity;
        const uids = (
          and as unknown as Array<{ type: string; expression: { property: string }; value: number[] }>
        ).find((c) => c.type === 'in' && c.expression?.property === 'uid')?.value;
        const list = mails
          .filter((m) => m.folder === f?.name && m.receivedAt > gt && m.receivedAt < lt)
          .filter((m) => !uids || uids.includes(m.uid))
          .sort((a, b) => b.receivedAt - a.receivedAt)
          .slice(0, body.limit ?? 50);
        return json({
          domainObjects: list.map((m) => ({
            identifier: `id-${m.folder}-${m.uid}`,
            uid: m.uid,
            appleThrid: m.threadId ?? `thread-${m.uid}`,
            flags: flags(m),
            // In seconds, as the real service answers; its predicates compare milliseconds.
            stateInternalDate: Math.floor(m.receivedAt / 1000),
            rfc822Size: 1000,
            hasAttachment: !!m.attachment,
          })),
        });
      }
      if (path === '/thread/get') {
        // The real thread read gives no metadata in Drafts.
        const list = mails.filter(
          (m) =>
            m.folder === session.folder && m.folder !== 'Drafts' && (m.threadId ?? `thread-${m.uid}`) === body.threadId,
        );
        if (list.some((m) => faultOf(m) === 'thread-refused'))
          return { status: 404, ...json({ errorCode: 'NOT_FOUND' }) };
        if (list.some((m) => faultOf(m) === 'thread-server-error'))
          return { status: 500, ...json({ errorCode: 'INTERNAL_ERROR' }) };
        const longName = 'x'.repeat(2001);
        const given = list.filter((m) => faultOf(m) !== 'not-in-thread' && faultOf(m) !== 'missing');
        return json({
          messageMetadataList: given.map((m) => ({
            uid: String(m.uid),
            folder: m.folder,
            ...(faultOf(m) === 'no-subject' ? {} : { subject: m.subject }),
            messageId: m.messageId ?? `<m${m.uid}@fixture.example>`,
            from: [m.from],
            to: m.to,
            cc: [],
            bcc: [],
            date: m.receivedAt,
            sentDate: new Date(m.receivedAt).toUTCString(),
            size: 1000,
            modseq,
            flags: m.seen ? ['\\Seen'] : [],
            parts:
              faultOf(m) === 'long-file-name'
                ? [
                    ...parts(m),
                    {
                      jsonType: 'PartDescriptor',
                      partId: '3',
                      contentType: 'application/octet-stream',
                      encoding: 'base64',
                      size: 4,
                      isAttach: true,
                      disposition: 'ATTACHMENT',
                      fileName: longName,
                    },
                  ]
                : parts(m),
          })),
          sessionHeaders: session,
          events: [],
        });
      }
      if (path === '/message/get') {
        const m = mails.find((x) => x.folder === session.folder && String(x.uid) === String(body.uid));
        if (!m || faultOf(m) === 'missing') return { status: 404, ...json({ errorCode: 'NOT_FOUND' }) };
        // IMAP FETCH without PEEK marks the message read.
        if (body.dontMarkAsRead !== true) m.seen = true;
        const content = (id: string) =>
          id === '1'
            ? (m.text ?? m.html ?? '')
            : id === '1.1'
              ? (m.text ?? '')
              : id === '1.2'
                ? (m.html ?? '')
                : id === '2'
                  ? // The real service gives a binary part as text with each byte over 0x7f replaced.
                    (m.attachment?.bytes.toString('latin1').replace(/[\x80-\xff]/g, '\ufffd') ?? '')
                  : '';
        return json({
          guid: `uid:${m.folder}/${m.uid}`,
          longHeader: header(m),
          to: m.to,
          from: [m.from],
          cc: [],
          bcc: [],
          contentType: 'multipart/alternative',
          parts: (body.parts as string[]).map((id) => ({
            guid: `uid:${m.folder}/${m.uid}-${id}`,
            content: content(id),
          })),
          sessionHeaders: session,
          events: [],
        });
      }
      if (path === '/message/download' && request.method === 'GET') {
        const guid = /^uid:(.+)\/(\d+)$/.exec(url.searchParams.get('guid') ?? '');
        const m = guid ? mails.find((x) => x.folder === guid[1] && String(x.uid) === guid[2]) : undefined;
        if (!m) return { status: 404, body: '' };
        downloads.push({ folder: m.folder, uid: m.uid, seen: m.seen === true });
        const lines = [
          ...header(m)
            .split('\r\n')
            .filter((line) => !line.startsWith('Content-Type:')),
          'MIME-Version: 1.0',
          'Content-Type: multipart/mixed; boundary="b1"',
          '',
          '--b1',
          'Content-Type: multipart/alternative; boundary="b2"',
          '',
          '--b2',
          'Content-Type: text/plain; charset=utf-8',
          '',
          m.text ?? '',
          '--b2',
          'Content-Type: text/html; charset=utf-8',
          '',
          m.html ?? '',
          '--b2--',
          ...[...(m.attachment ? [m.attachment] : []), ...(m.files ?? [])].flatMap((file) => [
            '--b1',
            `Content-Type: ${file.type}; name="${file.name}"`,
            `Content-Disposition: attachment; filename="${file.name}"`,
            'Content-Transfer-Encoding: base64',
            '',
            file.bytes.toString('base64'),
          ]),
          '--b1--',
          '',
        ];
        return { type: 'message/rfc822', body: Buffer.from(lines.join('\r\n'), 'latin1') };
      }
      if (path === '/message/savedraft') {
        writes.push('savedraft');
        const replaced = typeof body.draftGuid === 'string' ? Number(String(body.draftGuid).split('/').pop()) : null;
        if (replaced !== null) api.remove('Drafts', replaced);
        const draft = api.add({
          folder: 'Drafts',
          subject: String(body.subject ?? ''),
          from: String(body.from ?? ''),
          to: Array.isArray(body.to) ? (body.to as string[]) : [],
          receivedAt: Date.now(),
          html: `<html><body>${String(body.htmlBody ?? '')}</body></html>`,
          text: String(body.textBody ?? ''),
          seen: true,
          messageId: `<draft-${Date.now()}-${mails.length}@fixture.example>`,
          ...(Array.isArray(body.headerInReplyTo) && body.headerInReplyTo[0]
            ? { inReplyTo: String(body.headerInReplyTo[0]) }
            : {}),
          files: ((body.attachments ?? []) as Array<{ guid: string }>).map((a) => {
            const file = uploaded.get(a.guid);
            if (!file) throw new Error('fixture: unknown file part');
            return file;
          }),
        });
        if (signOutAfterSave) {
          signOutAfterSave = false;
          return { status: 401, ...json({ errorCode: 'UNAUTHORIZED' }) };
        }
        return json({ uid: String(draft.uid), sessionHeaders: session, events: [] });
      }
      if (path === '/draft/send') {
        writes.push('draft/send');
        const uid = Number(
          String(body.messageGuid ?? '')
            .split('/')
            .pop(),
        );
        const draft = mails.find((m) => m.folder === 'Drafts' && m.uid === uid);
        if (!draft) return { status: 404, ...json({ errorCode: 'NOT_FOUND' }) };
        api.remove('Drafts', uid);
        if (deliver) {
          const { uid: _old, ...rest } = draft;
          api.add({ ...rest, folder: 'Sent Messages', receivedAt: Date.now(), seen: true });
        }
        return json({ sessionHeaders: session, events: [] });
      }
      if (path === '/thread/move') {
        writes.push('thread/move');
        const threads = new Set((body.threadIds ?? []) as string[]);
        const moved = mails.filter((m) => m.folder === session.folder && threads.has(m.threadId ?? `thread-${m.uid}`));
        for (const m of moved) {
          api.remove(m.folder, m.uid);
          const { uid: _old, ...rest } = m;
          api.add({ ...rest, folder: String(body.destFolder) });
        }
        return json({ sessionHeaders: session, events: [] });
      }
      if (path === '/thread/search') return json({ threadList: [], sessionHeaders: session, events: [] });
      if (path === '/event/list') {
        const since = Number(body.sessionHeaders?.modseq ?? 0);
        return json({
          sessionHeaders: session,
          events: events.filter((e) => e.folder === session.folder && e.modseq > since).map((e) => e.text),
        });
      }
      return { status: 404, body: '' };
    },
  };
  return api;
}
