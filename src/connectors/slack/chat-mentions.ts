/** Native Slack mrkdwn only: never decode entities before recognizing tokens. */
export function slackBroadcastMask(text: string): number {
  let mask = 0,
    code = 0;
  // Slack code spans/blocks are opaque, as are complete native links and labels.
  for (let i = 0; i < text.length;) {
    if (text[i] === '`') {
      let end = i;
      while (text[end] === '`') end++;
      const width = end - i;
      if (!code) code = width;
      else if (width === code) code = 0;
      i = end;
      continue;
    }
    if (code) {
      i++;
      continue;
    }
    if (text[i] === '<' && text[i - 1] !== '\\') {
      const end = text.indexOf('>', i + 1);
      if (end < 0) break;
      const token = text.slice(i + 1, end);
      if (token === '!channel') mask |= 1;
      if (token === '!here') mask |= 2;
      if (token === '!everyone') mask |= 4;
      i = end + 1;
    } else i++;
  }
  return mask;
}
