import { existsSync, readFileSync, readdirSync } from 'node:fs';
import { dirname, resolve, relative, sep } from 'node:path';
import ts from 'typescript';

const renderer = 'src/renderer/src';
const portable = (path) => path.split(sep).join('/');

const page = (name) => `src/renderer/src/pages/${name}.tsx`;
const screen = (owner, route, observe, heading, nestedOwner) => ({
  owner: page(owner),
  route,
  observe,
  ...(heading ? { heading } : {}),
  ...(nestedOwner ? { nestedOwner: page(nestedOwner) } : {}),
});

// Each shipped screen has a route and a visible signal from its renderer owner.
// The checker compares these routes with the story declarations and checks the signals in Chromium.
export const screens = {
  'screens-ask--new-conversation': screen('AskPage', '/ask', '[data-testid="ask-page"]', 'Ask a question'),
  'screens-ask--saved-source': screen(
    'SavedSourcePage',
    '/ask/preview-chat/sources/preview-source',
    '[data-testid="saved-source-live"]',
    'Roadmap review',
  ),
  'screens-ask--cited-source': {
    ...screen('CitedSourcePage', '/cited/preview-chat?thread=preview-source', '[data-testid="cited-source-page"]'),
    rejectText: 'Loading conversation…',
  },
  'screens-ask--saved-conversation': screen(
    'AskPage',
    '/ask/preview-chat',
    '[data-testid="ask-thread-scroll"]',
    'What changed in the roadmap?',
  ),
  'screens-chat--favorites': screen(
    'chat/ChatCatchUpPage',
    '/chat/favorites',
    '[data-testid="app-shell"]',
    'Favorites',
  ),
  'screens-chat--sources': screen('chat/ChatSourcesPage', '/chat/sources', '[data-testid="app-shell"]', 'Chat sources'),
  'screens-chat--compose': screen('chat/ChatComposePage', '/chat/new', '[data-testid="app-shell"]', 'New chat'),
  'screens-chat--conversation': screen(
    'chat/ChatConversationPage',
    '/chat/conversation/preview-imessage/chat-sam?source=imessage',
    '[data-testid="chat-history"]',
    'Sam Okafor',
  ),
  'screens-content--browser': screen(
    'ContentPage',
    '/content',
    '[data-testid="content-source-gmail"]',
    'Content',
    'ContentBrowserPage',
  ),
  'screens-content--google-account': screen(
    'ContentPage',
    '/content?scopeBrand=google&scopeAccount=preview-gmail',
    '[data-testid="content-list"]',
    'Content',
    'ContentBrowserPage',
  ),
  'screens-content--microsoft-account': screen(
    'ContentPage',
    '/content?scopeBrand=microsoft&scopeAccount=preview-outlook',
    '[data-testid="content-list"]',
    'Content',
    'ContentBrowserPage',
  ),
  'screens-content--apple-cards': {
    ...screen(
      'ContentPage',
      '/content?tab=apple-cards',
      '[data-testid="apple-cards-list"]',
      'Apple Contacts cards',
      'AppleSourceCardsPage',
    ),
    listText: 'Maya Chen',
  },
  'screens-content--google-cards': {
    ...screen(
      'ContentPage',
      '/content?tab=google-cards',
      '[data-testid="google-cards-list"]',
      'Google Contacts cards',
      'GoogleSourceCardsPage',
    ),
    listText: 'Maya Chen',
  },
  'screens-content--record': screen(
    'InspectedContentPage',
    '/content/preview-obsidian-inbox-principles',
    '[data-testid="content-detail"]',
    'Inbox principles',
  ),
  'screens-content--knowledge': screen(
    'KnowledgePage',
    '/knowledge',
    '[data-testid="knowledge-row-1"]',
    'Your knowledge, together',
  ),
  'screens-diagnostics--diagnostics': screen('DebugPage', '/__debug', '[data-testid="app-shell"]', 'Index debug'),
  'screens-inbox--inbox': screen('InboxPage', '/inbox', '[data-testid="inbox-row"]', 'Inbox'),
  'screens-inbox--matching-priorities': screen('InboxPage', '/inbox', '[data-testid="inbox-page"]', 'Inbox'),
  'screens-inbox--ranking-priorities': screen('InboxPage', '/inbox', '[data-testid="inbox-page"]', 'Inbox'),
  'screens-inbox--unread-filters': screen(
    'InboxPage',
    '/inbox/unread?mode=prioritized',
    '[data-testid="inbox-page"]',
    'Inbox',
  ),
  'screens-inbox--filters-cleared': screen(
    'InboxPage',
    '/inbox?mode=prioritized',
    '[data-testid="inbox-page"]',
    'Inbox',
  ),
  'screens-inbox--starred': screen('InboxPage', '/inbox/starred', '[data-testid="inbox-page"]', 'Inbox'),
  'screens-inbox--mail-reader': screen(
    'InboxPage',
    { previewRoute: 'Inbox, an email open' },
    '[data-testid="inbox-close-reader"]',
    'Q3 roadmap: final draft for review',
  ),
  'screens-inbox--chat-reader': screen(
    'InboxPage',
    { previewRoute: 'Inbox, a chat open' },
    '[data-testid="inbox-close-reader"]',
    'Sam Okafor',
  ),
  'screens-inbox--drafts': screen('InboxPage', '/inbox/drafts', '[data-testid="inbox-page"]', 'Drafts & Sent'),
  'screens-inbox--sent': screen('InboxPage', '/inbox/sent', '[data-testid="inbox-page"]', 'Drafts & Sent'),
  'screens-people--directory': screen(
    'ContactListPage',
    '/contacts?view=all',
    '[data-testid="people-list-page"]',
    'People',
  ),
  'screens-people--groups': screen(
    'ContactListPage',
    '/contacts?view=all&list=groups',
    '[data-testid="people-list-page"]',
    'Built in',
  ),
  'screens-people--review': screen(
    'ContactListPage',
    '/contacts?view=review',
    '[data-testid="people-review"]',
    'New senders',
  ),
  'screens-people--attention': screen(
    'ContactListPage',
    '/contacts?view=attention',
    '[data-testid="attention-rules"]',
    'Always',
  ),
  'screens-people--message-types': screen(
    'ContactListPage',
    '/contacts?view=attention&rules=messages',
    '[data-testid="attention-rules"]',
    'Always',
  ),
  'screens-people--contact': screen(
    'ContactPage',
    '/contact/preview-contact-maya',
    '[data-testid="people-detail-page"]',
    'Maya Chen',
  ),
  'screens-people--identities': screen(
    'IdentitiesPage',
    '/contacts/identities',
    '[data-testid="identities-page"]',
    'Identities',
  ),
  'screens-priorities--priorities': screen('PrioritiesPage', '/', '[data-testid="priorities-page"]', 'Priorities'),
  'screens-search--search': screen('SearchPage', '/search', '[data-testid="search-status"]'),
  'screens-settings--general': screen(
    'SettingsPage',
    '/settings/general',
    '[data-testid="settings-page"]',
    'Preferences',
  ),
  'screens-settings--people': screen('SettingsPage', '/settings/people', '[data-testid="settings-page"]', 'People'),
  'screens-settings--search-and-assistant': screen(
    'SettingsPage',
    '/settings/search-and-assistant',
    '[data-testid="settings-page"]',
    'Semantic search',
  ),
  'screens-settings--apple': screen('SettingsPage', '/settings/apple', '[data-testid="settings-page"]', 'Apple'),
  'screens-settings--google': screen('SettingsPage', '/settings/google', '[data-testid="settings-page"]', 'Google'),
  'screens-settings--microsoft': screen(
    'SettingsPage',
    '/settings/microsoft',
    '[data-testid="settings-page"]',
    'Microsoft',
  ),
  'screens-settings--slack': screen('SettingsPage', '/settings/slack', '[data-testid="settings-page"]', 'Slack'),
  'screens-settings--obsidian': screen(
    'SettingsPage',
    '/settings/obsidian',
    '[data-testid="settings-page"]',
    'Obsidian',
  ),
  'screens-settings--whatsapp': screen(
    'SettingsPage',
    '/settings/whatsapp',
    '[data-testid="settings-page"]',
    'WhatsApp',
  ),
  'screens-settings--assistant': screen(
    'SettingsPage',
    '/settings/search-and-assistant?tab=ai-provider',
    '[data-testid="settings-page"]',
    'Inbox priority matching',
  ),
  'screens-setup--mac': screen('SetupPage', '/setup', '[data-testid="setup-page"]', 'Set up Brief'),
  'screens-setup--browser-sign-in-google': screen(
    'SetupPage',
    '/setup',
    '[data-testid="connect-block-google"]',
    'Connect Google',
  ),
  'screens-setup--browser-sign-in-google-open': screen(
    'SetupPage',
    '/setup',
    '[data-testid="setup-cancel-google"]',
    'Connect Google',
  ),
  'screens-setup--browser-sign-in-microsoft': screen(
    'SetupPage',
    '/setup',
    '[data-testid="connect-block-microsoft"]',
    'Connect Outlook Mail',
  ),
  'screens-setup--browser-sign-in-slack': screen(
    'SetupPage',
    '/setup',
    '[data-testid="connect-block-slack"]',
    'Connect Slack',
  ),
  'screens-setup--browser-sign-in-whatsapp': screen(
    'SetupPage',
    '/setup',
    '[data-testid="connect-block-whatsapp"]',
    'Connect WhatsApp',
  ),
  'screens-setup--browser-sign-in-apple': screen(
    'SetupPage',
    '/setup',
    '[data-testid="connect-block-apple"]',
    'Connect Apple Account',
  ),
  'screens-inbox--windows-first-launch': screen('InboxPage', '/setup', '[data-testid="inbox-page"]', 'Inbox'),
  'screens-updating--updating': screen('UpdatingPage', null, '[data-testid="updating"]', 'Updating your data…'),
};

export function catalogSources() {
  const files = readdirSync(renderer, { recursive: true })
    .map((path) => renderer + '/' + portable(path))
    .filter((path) => path.endsWith('.tsx'));
  const result = {};
  const storyOwners = {};
  for (const path of files.filter((path) => path.endsWith('.stories.tsx'))) {
    const source = ts.createSourceFile(path, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest, true);
    const owners = new Set();
    const importedOwners = new Map();
    for (const node of source.statements.filter(ts.isImportDeclaration)) {
      if (node.importClause?.isTypeOnly || !node.moduleSpecifier.text.startsWith('.')) continue;
      const owner =
        portable(relative('.', resolve(dirname(path), node.moduleSpecifier.text.replace(/\.js$/, '')))) + '.tsx';
      if (owner.startsWith(renderer + '/') && existsSync(owner)) {
        owners.add(owner);
        if (node.importClause?.name) importedOwners.set(node.importClause.name.text, owner);
        if (node.importClause?.namedBindings && ts.isNamedImports(node.importClause.namedBindings)) {
          for (const element of node.importClause.namedBindings.elements) {
            if (!element.isTypeOnly) importedOwners.set(element.name.text, owner);
          }
        }
      }
    }
    result[path] = [...owners];
    const references = (node) => {
      const found = new Set();
      const visit = (part) => {
        if (ts.isIdentifier(part) && importedOwners.has(part.text)) found.add(importedOwners.get(part.text));
        ts.forEachChild(part, visit);
      };
      if (node) visit(node);
      return [...found];
    };
    const meta = source.statements.find(
      (node) =>
        ts.isVariableStatement(node) &&
        node.declarationList.declarations.some((declaration) => declaration.name.getText() === 'meta'),
    );
    const metaDeclaration = meta?.declarationList.declarations.find(
      (declaration) => declaration.name.getText() === 'meta',
    );
    const metaOwner = references(property(unwrap(metaDeclaration?.initializer), 'component'));
    storyOwners[path] = {};
    for (const statement of source.statements.filter(ts.isVariableStatement)) {
      if (!statement.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword)) continue;
      for (const declaration of statement.declarationList.declarations) {
        const story = unwrap(declaration.initializer);
        const render = property(story, 'render');
        const direct = references(render ?? story);
        storyOwners[path][declaration.name.getText()] = direct.length
          ? direct
          : metaOwner.length
            ? metaOwner
            : [...owners];
      }
    }
  }
  return { stories: result, storyOwners, screens };
}

function unwrap(node) {
  while (node && (ts.isSatisfiesExpression(node) || ts.isAsExpression(node) || ts.isParenthesizedExpression(node))) {
    node = node.expression;
  }
  return node;
}

function property(object, name) {
  return object?.properties?.find(
    (node) => ts.isPropertyAssignment(node) && node.name.getText().replaceAll(/["']/g, '') === name,
  )?.initializer;
}

function declaredRoute(path, exportName) {
  const source = ts.createSourceFile(path, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest, true, ts.ScriptKind.TSX);
  const statement = source.statements.find(
    (node) =>
      ts.isVariableStatement(node) &&
      node.modifiers?.some((modifier) => modifier.kind === ts.SyntaxKind.ExportKeyword) &&
      node.declarationList.declarations.some((declaration) => declaration.name.getText() === exportName),
  );
  const declaration = statement?.declarationList.declarations.find((node) => node.name.getText() === exportName);
  const value = property(property(declaration?.initializer, 'parameters'), 'briefRoute');
  if (!value) return null;
  if (ts.isStringLiteral(value)) return value.text;
  if (
    ts.isCallExpression(value) &&
    value.expression.getText() === 'previewRoute' &&
    value.arguments.length === 1 &&
    ts.isStringLiteral(value.arguments[0])
  ) {
    return { previewRoute: value.arguments[0].text };
  }
  return { invalid: value.getText() };
}

export function screenCatalogErrors(entries) {
  const errors = [];
  const builtScreens = entries.filter((entry) => entry.title.startsWith('Screens/'));
  for (const entry of builtScreens) if (!screens[entry.id]) errors.push(`Unmapped screen story: ${entry.id}`);
  for (const [id, expected] of Object.entries(screens)) {
    const entry = builtScreens.find((item) => item.id === id);
    if (!entry) {
      errors.push(`Missing screen story: ${id}`);
      continue;
    }
    for (const owner of [expected.owner, expected.nestedOwner].filter(Boolean)) {
      if (!existsSync(owner)) errors.push(`Missing screen owner: ${owner}`);
    }
    const source = entry.importPath.replace(/^\.\//, '');
    const actual = declaredRoute(source, entry.exportName);
    if (JSON.stringify(actual) !== JSON.stringify(expected.route))
      errors.push(`${id} declares ${JSON.stringify(actual)}, expected ${JSON.stringify(expected.route)}`);
  }
  const app = readFileSync(`${renderer}/App.tsx`, 'utf8');
  const routedPages = new Set([...app.matchAll(/<Route\b[^>]*element=\{<([\w]+Page)\b/g)].map((match) => match[1]));
  const mappedPages = new Set(
    Object.values(screens).flatMap((value) => [value.owner, value.nestedOwner].filter(Boolean)),
  );
  for (const component of routedPages) {
    const importLine = app.match(
      new RegExp(`import\\s+\\{[^}]*\\b${component}\\b[^}]*\\}\\s+from\\s+['"]([^'"]+)['"]`),
    );
    if (!importLine) {
      errors.push(`Cannot locate routed page owner: ${component}`);
      continue;
    }
    const normalized =
      portable(relative('.', resolve(dirname(`${renderer}/App.tsx`), importLine[1].replace(/\.js$/, '')))) + '.tsx';
    if (!mappedPages.has(normalized)) errors.push(`Routed page has no screen story: ${component} (${normalized})`);
  }
  return errors;
}

// Private providers are demonstrated through the consumer that owns their visible state.
export function missingVisualOwners(catalog) {
  const owners = new Set(Object.values(catalog.stories).flat());
  const components = renderer + '/components';
  const missing = [];
  for (const file of readdirSync(components, { recursive: true }).map(portable)) {
    if (!file.endsWith('.tsx') || /\.(stories|test)\.tsx$/.test(file) || file.includes('/testing/')) continue;
    const path = components + '/' + file;
    const source = ts.createSourceFile(path, readFileSync(path, 'utf8'), ts.ScriptTarget.Latest, true);
    let visual = false;
    function visit(node) {
      if (ts.isJsxElement(node) || ts.isJsxSelfClosingElement(node) || ts.isJsxFragment(node)) visual = true;
      else ts.forEachChild(node, visit);
    }
    visit(source);
    if (visual && !owners.has(path)) missing.push(path);
  }
  return missing;
}
