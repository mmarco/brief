import { useState } from 'react';
import { isDescriptorSource, SOURCE_DESCRIPTORS, type SourceKind } from '../../../../shared/web/sourceDescriptors.js';
import './source-logo.css';

type LogoId = (typeof SOURCE_DESCRIPTORS)[SourceKind]['logoId'];
// Vite needs static asset URLs to bundle them; the per-kind logo choice is in the descriptor.
const LOGO_URLS = {
  'gmail.webp': new URL('../../assets/source-logos/gmail.webp', import.meta.url).href,
  'apple-mail.svg': new URL('../../assets/source-logos/apple-mail.svg', import.meta.url).href,
  'imessage.webp': new URL('../../assets/source-logos/imessage.webp', import.meta.url).href,
  'apple-notes.svg': new URL('../../assets/source-logos/apple-notes.svg', import.meta.url).href,
  'apple-calendar.svg': new URL('../../assets/source-logos/apple-calendar.svg', import.meta.url).href,
  'apple-contacts.svg': new URL('../../assets/source-logos/apple-contacts.svg', import.meta.url).href,
  'google-calendar.webp': new URL('../../assets/source-logos/google-calendar.webp', import.meta.url).href,
  'google-contacts.svg': new URL('../../assets/source-logos/google-contacts.svg', import.meta.url).href,
  'google-drive.svg': new URL('../../assets/source-logos/google-drive.svg', import.meta.url).href,
  'whatsapp.svg': new URL('../../assets/source-logos/whatsapp.svg', import.meta.url).href,
  'obsidian.svg': new URL('../../assets/source-logos/obsidian.svg', import.meta.url).href,
  // Brief's generic hash mark, not Slack's own logo.
  'slack.svg': new URL('../../assets/source-logos/slack.svg', import.meta.url).href,
  // Brief's generic envelope mark, not Microsoft's Outlook logo.
  'outlook.svg': new URL('../../assets/source-logos/outlook.svg', import.meta.url).href,
  'chat-teams.webp': new URL('../../assets/source-logos/chat-teams.webp', import.meta.url).href,
} satisfies Record<LogoId, string>;

interface SourceLogoProps {
  source: string;
  size?: number;
  showLabel?: boolean;
  className?: string;
}

/** Connected sources have artwork. An unknown source stays named. */
export function SourceLogo({ source, size = 16, showLabel = false, className = '' }: SourceLogoProps): JSX.Element {
  const [failedSource, setFailedSource] = useState<string | null>(null);
  const descriptor = isDescriptorSource(source) ? SOURCE_DESCRIPTORS[source] : null;
  const label = descriptor?.displayName ?? (source ? `Unknown source: ${source}` : 'Unknown source');
  const imageUrl = descriptor ? LOGO_URLS[descriptor.logoId] : undefined;
  return (
    <span className={`brief-source-logo ${className}`} role="img" aria-label={label}>
      {!imageUrl || failedSource === source ? (
        <span className="brief-source-logo__fallback" style={{ width: size, height: size }} aria-hidden="true">
          ?
        </span>
      ) : (
        <img src={imageUrl} alt="" width={size} height={size} onError={() => setFailedSource(source)} />
      )}
      {(showLabel || !descriptor) && (
        <span className="brief-source-logo__label" aria-hidden="true">
          {label}
        </span>
      )}
    </span>
  );
}
