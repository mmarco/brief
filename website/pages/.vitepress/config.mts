import { defineConfig } from 'vitepress';

export default defineConfig({
  title: 'Brief',
  description: 'Use Brief and find your way around its codebase.',
  themeConfig: {
    search: { provider: 'local' },
    nav: [
      { text: 'Use Brief', link: '/first-search' },
      { text: 'Technical guide', link: '/technical/features' },
      { text: 'Contribute', link: '/codebase' },
    ],
    sidebar: [
      {
        text: 'Get started',
        items: [
          { text: 'What is Brief?', link: '/' },
          { text: 'Platform setup and access', link: '/platform-setup' },
          { text: 'First run and account modes', link: '/first-run' },
          { text: 'Find your first note', link: '/first-search' },
        ],
      },
      {
        text: 'Use Brief',
        items: [
          { text: 'Connect and troubleshoot a source', link: '/source-help' },
          { text: 'Work through Inbox and Chat', link: '/inbox-chat' },
          { text: 'Compose, send and recover', link: '/compose' },
          { text: 'Use a Contact across sources', link: '/contact' },
          { text: 'Configure and troubleshoot Ask', link: '/ask-setup' },
          { text: 'People and Inbox attention', link: '/people-inbox' },
          { text: 'Ask conversations and evidence', link: '/ask-evidence' },
          { text: 'Knowledge library', link: '/knowledge' },
          { text: 'Privacy and provider actions', link: '/privacy' },
        ],
      },
      {
        text: 'Technical guide',
        items: [
          { text: 'Features and data', link: '/technical/features' },
          { text: 'How ingestion works', link: '/technical/ingestion' },
          { text: 'Indexing and embeddings', link: '/technical/indexing' },
          { text: 'Define and match priorities', link: '/technical/priorities' },
          { text: 'Ask and MCP tools', link: '/technical/mcp' },
        ],
      },
      {
        text: 'Contribute',
        items: [
          { text: 'Tour the codebase', link: '/codebase' },
          { text: 'Use the component library', link: '/contribute/storybook' },
          { text: 'Prove a connector with a fixture', link: '/connector-fixture' },
          { text: 'Trace a desktop request', link: '/contribute/desktop-request' },
          { text: 'Change the schema safely', link: '/contribute/schema' },
          { text: 'Choose the right test', link: '/contribute/choose-tests' },
          { text: 'Package Brief and verify helpers', link: '/contribute/packaging' },
          { text: 'Isolated development profile', link: '/isolated-profile' },
        ],
      },
    ],
  },
});
