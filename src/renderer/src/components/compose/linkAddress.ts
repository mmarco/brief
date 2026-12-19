/** Keep the label and destination compatible with slackCompose.plainPayload. */
export function composerLinkAddress(input: string): string | null {
  const value = input.trim();
  if (!/^https?:\/\//i.test(value) || /[\s<>|\x60\\]/.test(value)) return null;
  try {
    const parsed = new URL(value);
    if (!parsed.hostname || parsed.username || parsed.password) return null;
    const address = value.replace(/^https?/i, (scheme) => scheme.toLowerCase()).replaceAll(')', '%29');
    return address.length <= 2000 ? address : null;
  } catch {
    return null;
  }
}
