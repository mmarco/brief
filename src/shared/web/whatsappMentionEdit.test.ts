import { expect, it } from 'vitest';
import { editWhatsappMentions } from './whatsappCompose';

it('keeps a selected mention only while its exact displayed range survives edits', () => {
  const mention = { start: 3, end: 10, label: 'Élodie', jid: '123@s.whatsapp.net' };
  expect(editWhatsappMentions('Hi @Élodie', 'Hi! @Élodie', [mention])).toEqual([{ ...mention, start: 4, end: 11 }]);
  expect(editWhatsappMentions('Hi @Élodie', 'Hi @Élo', [mention])).toEqual([]);
  expect(editWhatsappMentions('Hi @Élodie', 'Hi @Élodie @Élodie', [mention])).toEqual([]);
});
