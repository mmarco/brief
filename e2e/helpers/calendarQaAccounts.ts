/** Resolve the expected OAuth identities before launching the isolated live test. */
export function calendarQaAccounts(env: NodeJS.ProcessEnv): { first: string; second?: string } {
  const readAccount = (name: string): string => {
    const value = env[name]?.trim().toLowerCase();
    if (!value || !/^[^\s,@;<>]+@[^\s,@;<>]+\.[^\s,@;<>]+$/.test(value)) {
      throw new Error(`Set ${name} to one QA mailbox before running the live Calendar check.`);
    }
    return value;
  };
  const first = readAccount('BRIEF_GOOGLE_CALENDAR_QA_ACCOUNT');
  if (env.BRIEF_GOOGLE_SECOND_ACCOUNT_QA !== '1') return { first };
  const second = readAccount('BRIEF_GOOGLE_CALENDAR_QA_SECOND_ACCOUNT');
  if (first === second) throw new Error('The second Calendar QA account must be distinct.');
  return { first, second };
}
