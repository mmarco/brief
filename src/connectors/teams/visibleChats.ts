/** Return candidate IDs only. Never use list hints to authorize writes or advance a checkpoint. */
export function visibleChats(rows: { type: string | null; value: string | null }[]) {
  const ids = new Set<string>();
  let unsupported = 0;
  for (const { type, value } of rows) {
    if (type !== 'chat' && type !== 'muted-chat') continue;
    const matches = value?.match(/19:[a-zA-Z0-9_+=.-]{1,1800}@(?:thread\.v2|unq\.gbl\.spaces)|48:notes/g);
    if (!value || matches?.length !== 1 || !matches[0] || !value.endsWith(matches[0])) {
      unsupported++;
      continue;
    }
    ids.add(matches[0]);
  }
  return { ids: [...ids], unsupported };
}
