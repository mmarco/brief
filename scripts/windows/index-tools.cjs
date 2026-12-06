function indexToolActions(report, lock) {
  return ['repowise', 'jcodemunch']
    .filter(
      (id) => !report.tools?.some((t) => t.id === id && t.version === lock.packages[id] && t.state === 'installed'),
    )
    .map((id) => ({ id, version: lock.packages[id] }));
}
function mcpServers(paths) {
  return {
    repowise: {
      command: paths.repowise,
      args: ['mcp', '--transport', 'stdio'],
      startup_timeout_sec: 120,
      env: { REPOWISE_TELEMETRY: 'false' },
    },
    jcodemunch: {
      command: paths.jcodemunch,
      env: { JCODEMUNCH_SHARE_SAVINGS: 'false', JCODEMUNCH_MAX_FOLDER_FILES: '10000' },
      startup_timeout_sec: 120,
    },
  };
}
module.exports = { indexToolActions, mcpServers };
