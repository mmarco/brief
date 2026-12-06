const { test } = require('node:test');
const assert = require('node:assert/strict');
const { indexToolActions, mcpServers } = require('../../scripts/windows/index-tools.cjs');
test('index installation does not imply a connected MCP server', () => {
  assert.deepEqual(
    indexToolActions(
      { tools: [{ id: 'repowise', version: '0.57.0', state: 'installed' }] },
      { packages: { repowise: '0.57.0', jcodemunch: '1.108.380' } },
    ).map((t) => t.id),
    ['jcodemunch'],
  );
});
test('stdio entries carry literal absolute paths and no provider credentials', () => {
  const servers = mcpServers({
    repowise: 'C:\\María & tools\\repowise.exe',
    jcodemunch: 'C:\\tools\\jcodemunch-mcp.exe',
  });
  assert.deepEqual(servers.repowise.args, ['mcp', '--transport', 'stdio']);
  assert.equal(servers.repowise.command, 'C:\\María & tools\\repowise.exe');
  assert.equal(JSON.stringify(servers).includes('API_KEY'), false);
  assert.equal(servers.jcodemunch.env.JCODEMUNCH_SHARE_SAVINGS, 'false');
});
test('configured index includes the entire Brief codebase rather than a 2000-file cap', () =>
  assert.equal(mcpServers({ repowise: 'r', jcodemunch: 'j' }).jcodemunch.env.JCODEMUNCH_MAX_FOLDER_FILES, '10000'));
