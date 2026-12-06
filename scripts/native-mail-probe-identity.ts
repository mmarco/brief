/** Required only by maintainer-operated native Mail probes. */
export function nativeMailProbeIdentity(env: NodeJS.ProcessEnv) {
  const nativeAccountId = env.BRIEF_APPLE_MAIL_QA_ACCOUNT_ID;
  const from = env.BRIEF_APPLE_MAIL_QA_FROM;
  if (
    !nativeAccountId ||
    nativeAccountId.trim() !== nativeAccountId ||
    !/^[a-f0-9]{8}(?:-[a-f0-9]{4}){3}-[a-f0-9]{12}$/i.test(nativeAccountId)
  ) {
    throw new Error('Set BRIEF_APPLE_MAIL_QA_ACCOUNT_ID to the authorized native account UUID.');
  }
  if (!from || from.trim() !== from || from.length > 254 || !/^[a-z0-9._%+-]+@[a-z0-9.-]+\.[a-z]{2,}$/.test(from)) {
    throw new Error('Set BRIEF_APPLE_MAIL_QA_FROM to the authorized sender mailbox.');
  }
  return { nativeAccountId, from };
}

export function matchesNativeProbeSender(
  participants: readonly { role: string; value: string }[],
  from: string,
): boolean {
  return participants.some((part) => part.role === 'sender' && part.value.toLowerCase() === from);
}
