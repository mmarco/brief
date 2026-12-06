'use strict';
// Test-only completeness gate. Evidence is collected separately by authorized live QA;
// this module never signs in, sends, installs models or touches a Brief profile.
const sourceActions = {
  gmail: [
    'identity-scopes',
    'multi-account',
    'refresh-reconnect',
    'read-mime-files',
    'draft-readback',
    'external-edit-undo',
    'send',
    'uncertain-recovery',
    'keep-delete',
  ],
  'google-calendar': ['identity-scopes', 'multi-account', 'refresh-reconnect', 'dates-timezones-today', 'keep-delete'],
  'google-contacts': ['identity-scopes', 'multi-account', 'cards-groups-attention', 'keep-delete'],
  'google-drive': ['identity-scopes', 'multi-account', 'metadata-search-preview', 'keep-delete'],
  'outlook-mail': [
    'consumer-work-identity',
    'consent-denial-account-fences',
    'read-files',
    'draft-readback',
    'write-consent',
    'send',
    'uncertain-recovery',
    'keep-delete',
  ],
  slack: [
    'sign-in',
    'catalog-history-threads',
    'files-native-facts',
    'send',
    'uncertain-recovery',
    'sign-out-keep-delete-erase',
  ],
  whatsapp: [
    'link',
    'history-files',
    'quotes-mentions',
    'send',
    'recipient-group-files',
    'uncertain-recovery',
    'unlink-keep-delete-erase',
  ],
  obsidian: [
    'vault-identity-exclusions',
    'rename-move-replacement',
    'links-native-media',
    'unavailable-retention-no-writes',
  ],
};
const appActions = {
  search: ['fts', 'vector-query'],
  contacts: ['identity-attention-groups'],
  navigation: ['paging-anchors', 'favorites-unread-threads', 'scope-fences'],
  media: ['image', 'audio-video', 'pdf', 'retention-revocation'],
  embeddings: ['model-setup', 'index-query', 'unavailable-recovery'],
  'ask.anthropic': ['answer', 'stream-tools-cancel', 'branch-citations-retention'],
  'ask.llmapi': ['answer', 'stream-tools-cancel', 'branch-citations-retention'],
  'ask.llamacpp': ['answer', 'stream-tools-cancel', 'branch-citations-retention'],
};
function authorization(id) {
  if (/\.(send|recipient-group-files)$/.test(id)) return 'explicit-send';
  if (id.startsWith('ask.llamacpp.') || id.startsWith('embeddings.')) return 'local-model';
  if (id.startsWith('ask.')) return 'standing-cloud';
  return Object.keys(sourceActions).some((s) => s !== 'obsidian' && id.startsWith(s + '.'))
    ? 'live-account'
    : 'owned-local';
}
function requiredChecks() {
  return ['development', 'installed'].flatMap((target) =>
    Object.entries({ ...sourceActions, ...appActions }).flatMap(([area, actions]) =>
      actions.map((action) => ({ id: area + '.' + action, target, authorization: authorization(area + '.' + action) })),
    ),
  );
}
function validHash(value, length) {
  return typeof value === 'string' && new RegExp('^[a-f0-9]{' + length + '}$').test(value);
}
function reportErrors(report, expectedCommit) {
  const errors = [];
  if (report.schemaVersion !== 1) errors.push('unsupported schemaVersion');
  if (!validHash(expectedCommit, 40) || report.commit !== expectedCommit) errors.push('candidate commit mismatch');
  if (report.platform !== 'win32' || report.arch !== 'arm64') errors.push('requires native win32/arm64');
  return errors;
}
function artifactValid(evidence) {
  if (!evidence || typeof evidence.file !== 'string') return false;
  return evidence.file.trim().length > 0 && validHash(evidence.sha256, 64);
}
function rowErrors(row, requirement, key) {
  const errors = [];
  if (row.status !== 'passed') errors.push(key + ': status ' + row.status);
  if (row.mode !== 'real') errors.push(key + ': requires real evidence');
  if (row.profile !== 'owned') errors.push(key + ': requires owned isolated profile');
  if (row.authorization !== requirement.authorization) errors.push(key + ': missing exact authorization');
  if (!artifactValid(row.evidence)) errors.push(key + ': missing artifact hash');
  return errors;
}
function validateRows(rows, required) {
  const errors = [],
    seen = new Set();
  for (const row of rows) {
    if (!row || typeof row !== 'object') {
      errors.push('invalid check');
      continue;
    }
    const key = row.target + ':' + row.id,
      requirement = required.get(key);
    if (!requirement) {
      errors.push('unknown check ' + key);
      continue;
    }
    if (seen.has(key)) errors.push('duplicate check ' + key);
    seen.add(key);
    errors.push(...rowErrors(row, requirement, key));
  }
  for (const key of required.keys()) if (!seen.has(key)) errors.push('missing check ' + key);
  return errors;
}
function validateParityEvidence(report, expectedCommit) {
  if (!report || typeof report !== 'object') return ['missing evidence report'];
  const errors = reportErrors(report, expectedCommit);
  if (!Array.isArray(report.checks)) return [...errors, 'missing checks'];
  const required = new Map(requiredChecks().map((c) => [c.target + ':' + c.id, c]));
  return [...errors, ...validateRows(report.checks, required)];
}
module.exports = { requiredChecks, validateParityEvidence };
