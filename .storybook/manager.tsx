import React from 'react';
import { addons, types, useStorybookApi, useStorybookState } from 'storybook/manager-api';

declare global {
  interface Window {
    briefCatalog: {
      stories: Record<string, string[]>;
      storyOwners: Record<string, Record<string, string[]>>;
      screens: Record<
        string,
        {
          owner: string;
          nestedOwner?: string;
          route: string | { previewRoute: string } | null;
          observe: string;
          heading?: string;
        }
      >;
    };
  }
}

function SourcePanel({ active }: { active: boolean }) {
  const api = useStorybookApi();
  useStorybookState();
  const entry = api.getCurrentStoryData();
  if (!active || entry?.type !== 'story') return null;
  const file = entry.importPath?.replace(/^\.\//, '');
  const owners = new Set(
    window.briefCatalog.storyOwners[file]?.[entry.exportName] ?? window.briefCatalog.stories[file] ?? [],
  );
  const screen = window.briefCatalog.screens[entry.id];
  if (screen) {
    owners.add(screen.owner);
    if (screen.nestedOwner) owners.add(screen.nestedOwner);
  }
  return (
    <React.Fragment>
      <div style={{ padding: 16 }}>
        <strong>Renderer source</strong>
        {[...owners].map((path) => (
          <p key={path}>
            <code>{path}</code>
          </p>
        ))}
        <strong>Story file</strong>
        <p>
          <code>{file}</code>
        </p>
      </div>
    </React.Fragment>
  );
}
addons.register('brief/source', () => {
  addons.add('brief/source/panel', {
    type: types.PANEL,
    title: 'Renderer source',
    render: ({ active }) => <SourcePanel active={Boolean(active)} />,
  });
});
