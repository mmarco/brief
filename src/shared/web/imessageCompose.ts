import type { ImessageDraftPreparation, ImessageSendSnapshot } from './imessageSend';

const SHA256 = /^[a-f0-9]{64}$/;
const ADDRESS = /^\+[1-9]\d{1,14}$/;
const EMAIL = /^[^\s@]+@[^\s@]+\.[^\s@]+$/;

export function validateImessagePreparation(preparation: ImessageDraftPreparation): void {
  if (preparation.version !== 1 || !Number.isSafeInteger(preparation.draftRevision) || preparation.draftRevision < 1)
    throw new Error('imessage-preparation-version');
  if (preparation.service !== 'imessage' && preparation.service !== 'sms') throw new Error('imessage-service-required');
  const target = preparation.target;
  if (target.kind === 'conversation') {
    if (
      !target.guid ||
      target.guid.length > 512 ||
      /[\u0000-\u001f\u007f]/.test(target.guid) ||
      (target.rowId !== null && (!Number.isSafeInteger(target.rowId) || target.rowId < 1))
    )
      throw new Error('imessage-conversation-invalid');
  } else if (target.kind === 'direct') {
    if (
      !preparation.directApproved ||
      !(ADDRESS.test(target.address) || (preparation.service === 'imessage' && EMAIL.test(target.address)))
    )
      throw new Error('imessage-destination-unapproved');
  } else throw new Error('imessage-target-invalid');
}

export function validateImessageSnapshot(snapshot: ImessageSendSnapshot): void {
  validateImessagePreparation({
    version: 1,
    draftRevision: snapshot.revision,
    target: snapshot.target,
    service: snapshot.service,
    directApproved: true,
  });
  if (snapshot.target.kind === 'conversation') {
    const { isGroup, members } = snapshot.target;
    if (
      typeof isGroup !== 'boolean' ||
      !Array.isArray(members) ||
      members.length < 1 ||
      members.length > 256 ||
      (!isGroup && members.length !== 1) ||
      members.some(
        (member) =>
          !member ||
          !member.handle ||
          member.handle.length > 512 ||
          !member.value ||
          member.value.length > 512 ||
          !['email', 'phone', 'handle'].includes(member.kind),
      )
    )
      throw new Error('imessage-conversation-members-unavailable');
  }
  if (
    !snapshot.accountId ||
    !snapshot.draftId ||
    !snapshot.storeIdentity ||
    !Number.isSafeInteger(snapshot.accountGeneration) ||
    snapshot.accountGeneration < 0 ||
    !Array.isArray(snapshot.files) ||
    snapshot.files.length > 20 ||
    (!snapshot.body && snapshot.files.length === 0)
  )
    throw new Error('imessage-snapshot-invalid');
  if (
    snapshot.files.some(
      (file) =>
        !file.id ||
        !file.filename ||
        !Number.isSafeInteger(file.bytes) ||
        file.bytes < 0 ||
        file.bytes > 100 * 1024 * 1024 ||
        !SHA256.test(file.sha256),
    )
  )
    throw new Error('imessage-file-invalid');
}
