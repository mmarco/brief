import { expect, it } from 'vitest';
import { mapWhatsappSendEnvelope } from './source-mapper';

const own = '14155552699@s.whatsapp.net';
const peer = '14155552671@s.whatsapp.net';

it('maps an acknowledgement-bound Go text envelope through the normal WhatsApp source mapper', () => {
  const payload = mapWhatsappSendEnvelope(
    {
      kind: 'text',
      accountJid: own,
      nativeId: 'native-1',
      chatJid: peer,
      senderJid: own,
      serverTimestamp: '2026-10-16T20:00:00.123456789Z',
      wireMessage: { conversation: 'Hello' },
      file: null,
    },
    { ownJid: own, ownLid: null, region: 'US', members: [], reactions: [], chatName: null, name: () => null },
  );
  expect(payload).toMatchObject({
    messageId: 'native-1',
    body: 'Hello',
    direction: 'outgoing',
    chatKey: peer,
    timestamp: Date.UTC(2026, 9, 16, 20, 0, 0),
  });
});

it('preserves protojson quoted text and native document fields from an acknowledgement', () => {
  const ctx = { ownJid: own, ownLid: null, region: 'US', members: [], reactions: [], chatName: null, name: () => null };
  const quoted = mapWhatsappSendEnvelope(
    {
      kind: 'text',
      accountJid: own,
      nativeId: 'native-quote',
      chatJid: peer,
      senderJid: own,
      serverTimestamp: '2026-10-16T20:00:00.123456789Z',
      wireMessage: {
        extendedTextMessage: {
          text: 'reply',
          contextInfo: { stanzaId: 'held-exact', participant: peer, remoteJid: peer },
        },
      },
      file: null,
    },
    ctx,
  );
  expect(quoted).toMatchObject({ body: 'reply', quotedMessageId: 'held-exact' });

  const document = mapWhatsappSendEnvelope(
    {
      kind: 'document',
      accountJid: own,
      nativeId: 'native-file',
      chatJid: peer,
      senderJid: own,
      serverTimestamp: '2026-10-16T20:00:01.123456789Z',
      wireMessage: {
        documentMessage: {
          url: 'https://media.example/owned',
          directPath: '/v/t',
          mediaKey: 'AQID',
          fileEncSha256: 'AQID',
          fileSha256: 'AQID',
          fileLength: '24',
          mimetype: 'text/plain',
          fileName: 'outbound.txt',
          title: 'outbound.txt',
        },
      },
      file: { name: 'outbound.txt', mime: 'text/plain', sha256: 'a'.repeat(64), size: 24 },
    },
    ctx,
  );
  expect(document).toMatchObject({
    messageId: 'native-file',
    body: '',
    attachments: [
      { mediaType: 'document', filename: 'outbound.txt', mimeType: 'text/plain', size: 24, downloadable: true },
    ],
  });
});
