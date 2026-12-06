/** Only Google-owned HTTPS file links leave the Drive boundary. */
export function safeGoogleFileUrl(value: string | undefined, fileId: string): string {
  if (value) {
    try {
      const url = new URL(value);
      if (
        url.protocol === 'https:' &&
        !url.username &&
        !url.password &&
        [
          'drive.google.com',
          'docs.google.com',
          'sheets.google.com',
          'slides.google.com',
          'forms.google.com',
          'sites.google.com',
          'script.google.com',
        ].includes(url.hostname)
      )
        return url.toString();
    } catch {
      /* Fall back to file ID. */
    }
  }
  const fallback = new URL('https://drive.google.com/open');
  fallback.searchParams.set('id', fileId);
  return fallback.toString();
}
export function verifiedGoogleFileUrl(value: string | null): string | null {
  if (!value) return null;
  try {
    const url = new URL(value);
    return safeGoogleFileUrl(value, '') === url.toString() ? url.toString() : null;
  } catch {
    return null;
  }
}
