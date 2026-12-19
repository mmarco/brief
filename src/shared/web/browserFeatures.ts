import type { BrowserProvider } from './browserSession';

// Keep operation names distinct through validation and dispatch. Never include a record ID in a feature key.
export const featureFamilies = {
  google: {
    gmail: ['sync', 'files', 'draft', 'send', 'star'],
    'google-calendar': ['sync'],
    'google-contacts': ['sync'],
    'google-drive': ['sync', 'read'],
  },
  microsoft: {
    'outlook-mail': ['sync', 'files', 'draft', 'send', 'star'],
    teams: ['history', 'send', 'edit', 'delete'],
  },
  apple: {
    'apple-mail': ['sync', 'files', 'draft', 'send'],
    'apple-notes': ['sync'],
    'apple-calendar': ['sync'],
    'apple-contacts': ['sync'],
  },
  slack: { slack: ['catalog', 'suggest', 'history', 'files', 'emoji', 'emoji-files', 'send', 'reaction'] },
  whatsapp: { whatsapp: ['messages', 'history', 'files', 'recipients', 'send', 'reaction'] },
} as const satisfies Record<BrowserProvider, Record<string, readonly string[]>>;

type Features<T> = {
  [S in keyof T & string]: T[S] extends readonly (infer K extends string)[] ? `${S}.${K}` : never;
}[keyof T & string];
export type BrowserFeature =
  'verify' | { [P in BrowserProvider]: Features<(typeof featureFamilies)[P]> }[BrowserProvider];

// Use a representative operation only for page ownership. Never use it to authorize a request.
const sharedTabs: Partial<Record<BrowserFeature, BrowserFeature>> = {
  'outlook-mail.draft': 'outlook-mail.send',
  'outlook-mail.star': 'outlook-mail.send',
  'teams.edit': 'teams.send',
  'teams.delete': 'teams.send',
  'gmail.draft': 'gmail.send',
  'gmail.star': 'gmail.send',
  'apple-mail.draft': 'apple-mail.send',
  'slack.reaction': 'slack.send',
  'slack.suggest': 'slack.catalog',
  'slack.emoji-files': 'slack.files',
  'whatsapp.reaction': 'whatsapp.send',
};
export function tabForFeature(feature: BrowserFeature): BrowserFeature {
  return sharedTabs[feature] ?? feature;
}

export function browserFeatureFor(provider: BrowserProvider, feature: unknown): feature is BrowserFeature {
  if (feature === 'verify') return true;
  if (typeof feature !== 'string') return false;
  return Object.entries(featureFamilies[provider]).some(([source, actions]) =>
    actions.some((action: string) => feature === source + '.' + action),
  );
}

// The worker never decides to send mail or perform a Teams action. Those enter only through main.
export function workerFeatureFor(provider: BrowserProvider, feature: unknown): feature is BrowserFeature {
  if (!browserFeatureFor(provider, feature)) return false;
  switch (provider) {
    case 'slack':
    case 'whatsapp':
      return feature !== 'verify';
    case 'microsoft':
      return feature === 'teams.history' || feature === 'outlook-mail.sync' || feature === 'outlook-mail.files';
    case 'apple':
    case 'google':
      return feature.endsWith('.sync') || feature.endsWith('.files');
  }
}
