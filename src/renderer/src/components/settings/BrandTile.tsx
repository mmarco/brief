/**
 * A brand's tile in Settings (polish-manuscript-red-screens): the brand's own
 * mark where Brief ships one (Microsoft, whose apps each have their own logo),
 * else the logo of the brand's one app (WhatsApp, Obsidian, Slack), else the
 * brand's initial (Apple, Google, whose apps each have their own logo).
 */
import { SOURCE_BRANDS } from '../../../../shared/web/sourceBrands.js';
import { SourceLogo } from '../ui/SourceLogo.js';

// Vite needs static asset URLs to bundle them.
const BRAND_MARKS: Readonly<Record<string, string>> = {
  microsoft: new URL('../../assets/source-logos/microsoft.svg', import.meta.url).href,
};

export function brandLogoSource(id: string): (typeof SOURCE_BRANDS)[number]['apps'][number]['source'] | null {
  if (BRAND_MARKS[id]) return null;
  const apps = SOURCE_BRANDS.find((brand) => brand.id === id)?.apps ?? [];
  return apps.length === 1 ? apps[0]!.source : null;
}

export function BrandTile({
  id,
  label,
  large = false,
}: {
  id: string;
  label: string;
  large?: boolean | undefined;
}): JSX.Element {
  const mark = BRAND_MARKS[id];
  const logo = brandLogoSource(id);
  const size = large ? 22 : 14;
  return (
    <span
      className={`settings-tile${large ? ' settings-tile--large' : ''}${logo || mark ? ' settings-tile--logo' : ''}`}
      aria-hidden="true"
    >
      {mark ? (
        <img src={mark} alt="" width={size} height={size} />
      ) : logo ? (
        <SourceLogo source={logo} size={size} />
      ) : (
        label.charAt(0)
      )}
    </span>
  );
}
