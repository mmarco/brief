import { describe, expect, it } from 'vitest';
import {
  validateWhatsappCreateGroupSnapshot,
  validateWhatsappSendAction,
  validateWhatsappSendResult,
} from './whatsappSend';

describe('WhatsApp send contract', () => {
  it('refuses the create-group action: Brief does not create WhatsApp groups (D18)', () => {
    expect(() =>
      validateWhatsappSendAction({ action: 'create-group', draftId: 'd', revision: 1, requestId: 'r' }),
    ).toThrow('invalid-whatsapp-send-action');
  });

  it('keeps group creation separate from first-message fields and rejects malformed group names', () => {
    const group = {
      kind: 'create-group',
      draftId: 'draft',
      revision: 2,
      accountId: 'wa:one',
      accountJid: '14155552699@s.whatsapp.net',
      accountGeneration: 1,
      storeBinding: 'epoch',
      name: 'Family',
      members: ['14155552671@s.whatsapp.net'],
    };
    expect(validateWhatsappCreateGroupSnapshot(group).kind).toBe('create-group');
    expect(() => validateWhatsappCreateGroupSnapshot({ ...group, text: 'first message' })).toThrow();
    expect(() => validateWhatsappCreateGroupSnapshot({ ...group, name: '\ud800' })).toThrow();
  });
  it('requires explicit duplicate-risk confirmation for uncertain repetition', () => {
    expect(() =>
      validateWhatsappSendAction({ action: 'repeat-uncertain', operationId: 'op', requestId: 'req', revision: 2 }),
    ).toThrow('invalid-whatsapp-send-action');
    expect(
      validateWhatsappSendAction({
        action: 'repeat-uncertain',
        operationId: 'op',
        requestId: 'req',
        revision: 2,
        acknowledgeDuplicateRisk: true,
      }),
    ).toMatchObject({ action: 'repeat-uncertain' });
  });

  it('rejects extra authority on read-only checks and private helper fields in results', () => {
    expect(() => validateWhatsappSendAction({ action: 'check', operationId: 'op', authorizationId: 'auth' })).toThrow(
      'invalid-whatsapp-send-action',
    );
    expect(() =>
      validateWhatsappSendResult({ state: 'sent', operationId: 'op', nativeMessageId: 'native', uploadKey: 'private' }),
    ).toThrow('invalid-whatsapp-send-result');
  });

  it('rejects private helper fields nested in accepted batches', () => {
    const batch = {
      id: 'batch',
      draftId: 'draft',
      revision: 1,
      accountId: 'wa:one',
      targetJid: '200@s.whatsapp.net',
      operations: [],
    };
    expect(validateWhatsappSendResult({ state: 'accepted', batch })).toMatchObject({ state: 'accepted' });
    expect(() =>
      validateWhatsappSendResult({ state: 'accepted', batch: { ...batch, nativeEnvelope: 'secret' } }),
    ).toThrow('invalid-whatsapp-send-result');
  });

  it('allows only bounded ID-and-presentation preview metadata and a preview-bound accept', () => {
    expect(validateWhatsappSendAction({ action: 'preview', draftId: 'draft', revision: 2 })).toEqual({
      action: 'preview',
      draftId: 'draft',
      revision: 2,
    });
    expect(
      validateWhatsappSendAction({
        action: 'accept',
        draftId: 'draft',
        revision: 2,
        requestId: 'send',
        previewId: 'p1',
      }),
    ).toMatchObject({ previewId: 'p1' });
    expect(
      validateWhatsappSendResult({
        state: 'preview',
        draftId: 'draft',
        revision: 2,
        previewId: 'p1',
        files: [{ id: 'file', presentation: 'document', documentFallback: true }],
      }),
    ).toMatchObject({ state: 'preview' });
    expect(() =>
      validateWhatsappSendResult({
        state: 'preview',
        draftId: 'draft',
        revision: 2,
        previewId: 'p1',
        files: [{ id: 'file', presentation: 'document', documentFallback: true, path: '/private' }],
      }),
    ).toThrow('invalid-whatsapp-send-result');
  });
});
