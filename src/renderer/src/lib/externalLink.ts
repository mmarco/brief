/**
 * The renderer's one https-only link rule: a link a reader offers to open leaves Brief only when it is https.
 * Main's external-link rule (`isAllowedExternalUrl`, src/main/externalUrls.ts) checks every link again.
 */
export const httpsLink = (link: string | null | undefined): string | null =>
  link && /^https:\/\//i.test(link) ? link : null;
