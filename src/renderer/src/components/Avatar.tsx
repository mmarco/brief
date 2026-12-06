/**
 * Avatar (docs/DESIGN.md "Avatars and Monograms"): the photo when there is
 * one, else a monogram from the first two words of a real name, else a person
 * glyph. A Contact known only by a phone, email or handle never shows a
 * character of that identifier ("(415) 555-1234" used to read "(5").
 *
 * Square everywhere; only a speaker inside the Contact conversation is round
 * (speech). One treatment for the People list, a Contact's header, the
 * conversation and the search chips.
 */
import { Icon } from './ui/Icon.js';

interface Props {
  name: string;
  uri: string | null;
  /** False when the name is a fallback title (the address, number or handle). */
  nameKnown?: boolean | undefined;
  /** 24, 32, 40, 48, 64 or 96px. */
  size?: 'xs' | 'sm' | 'md' | 'lg' | 'xl' | 'xxl';
  /** A speaker in the conversation. */
  round?: boolean | undefined;
}

/** Up to two initials from a real name, or null when there is no name to take them from. */
export function monogramFor(name: string, nameKnown?: boolean | undefined): string | null {
  if (nameKnown === false) return null;
  const text = name.trim();
  if (!text || text.includes('@') || !/^\p{L}/u.test(text)) return null;
  const initials = text
    .split(/\s+/)
    .filter((word) => /^\p{L}/u.test(word))
    .slice(0, 2)
    .map((word) => word.charAt(0).toLocaleUpperCase())
    .join('');
  return initials || null;
}

export function Avatar({ name, uri, nameKnown, size = 'sm', round = false }: Props): JSX.Element {
  const px = { xs: 24, sm: 32, md: 40, lg: 48, xl: 64, xxl: 96 }[size];
  const cls = ['avatar', `avatar--${size}`, round ? 'avatar--round' : ''].filter(Boolean).join(' ');
  if (uri) return <img className={cls} src={uri} alt="" width={px} height={px} />;
  const initials = monogramFor(name, nameKnown);
  return (
    <span className={`${cls} avatar--monogram${initials ? '' : ' avatar--glyph'}`} aria-hidden="true">
      {initials ?? <Icon name="person" size={Math.round(px * 0.55)} />}
    </span>
  );
}
