'use strict';
const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const repoRoot = path.resolve(__dirname, '../..');
function checkedFile(relative, sha256, hashEncoding = 'raw') {
  if (typeof relative !== 'string' || path.isAbsolute(relative)) return false;
  const absolute = path.resolve(repoRoot, relative);
  const within = path.relative(repoRoot, absolute);
  if (within.startsWith('..' + path.sep) || within === '..' || path.isAbsolute(within)) return false;
  try {
    if (!fs.statSync(absolute).isFile()) return false;
    if (sha256 === undefined) return true;
    let bytes = fs.readFileSync(absolute);
    if (hashEncoding === 'utf8-lf') {
      const text = new TextDecoder('utf-8', { fatal: true, ignoreBOM: true }).decode(bytes);
      if (text.includes('\0')) return false;
      bytes = Buffer.from(text.replace(/\r\n/g, '\n'), 'utf8');
    } else if (hashEncoding !== 'raw') return false;
    return createHash('sha256').update(bytes).digest('hex') === sha256;
  } catch {
    return false;
  }
}
const nonempty = (value) => typeof value === 'string' && value.trim().length > 0;
const list = (value) => Array.isArray(value) && value.length > 0 && value.every(nonempty);
function validateSliceReadiness(readiness, slice) {
  const missingEvidence = [];
  const fail = (message) => missingEvidence.push(message);
  const record = (readiness.slices || []).find((s) => String(s.id) === String(slice));
  if (!record) return { ok: false, missingEvidence: ['Unknown slice: ' + slice] };
  if (!/^[a-f0-9]{40}$/.test(readiness.indexedHead || '')) fail('Missing indexed HEAD');
  if (!list(record.owners)) fail('Slice requires existing owner bindings');
  if (!list(record.proposedTests)) fail('Slice requires test-first acceptance bindings');
  for (const id of record.owners || []) {
    const owner = (readiness.existingOwners || []).find((o) => o.id === id);
    if (!owner) {
      fail('Missing owner: ' + id);
      continue;
    }
    for (const field of ['ownerPath', 'decision']) if (!nonempty(owner[field])) fail(id + ': missing ' + field);
    for (const field of ['symbolIds', 'tests', 'evidence']) if (!list(owner[field])) fail(id + ': missing ' + field);
    if (
      !/^[a-f0-9]{64}$/.test(owner.fileSha256 || '') ||
      !checkedFile(owner.ownerPath, owner.fileSha256, owner.hashEncoding)
    )
      fail(id + ': missing or changed owner bytes');
    if (!(owner.tests || []).every((test) => checkedFile(test))) fail(id + ': existing test path missing');
    if (
      !Array.isArray(owner.symbols) ||
      !list(owner.symbolIds) ||
      !owner.symbolIds.every(
        (symbolId) =>
          symbolId.startsWith(owner.ownerPath + '::') &&
          owner.symbols.some(
            (symbol) =>
              symbol.id === symbolId &&
              Number.isInteger(symbol.line) &&
              symbol.line > 0 &&
              Number.isInteger(symbol.endLine) &&
              symbol.endLine >= symbol.line &&
              /^[a-f0-9]{64}$/.test(symbol.sourceSha256 || ''),
          ),
      )
    )
      fail(id + ': source-qualified symbol evidence missing');
    if (!Number.isFinite(Date.parse(owner.riskCheckedAt))) fail(id + ': missing risk check');
    if (owner.indexedHead !== readiness.indexedHead) fail(id + ': stale indexed HEAD');
  }
  if (!list(record.artifacts)) fail('Slice requires explicit artifact bindings');
  for (const id of record.artifacts || []) {
    const artifact = (readiness.artifacts || []).find((a) => a.id === id);
    if (
      !artifact ||
      !['input', 'output'].includes(artifact.role) ||
      artifact.status !== 'verified' ||
      !/^[a-f0-9]{64}$/.test(artifact.sha256 || '') ||
      (artifact.path !== undefined && !checkedFile(artifact.path, artifact.sha256, artifact.hashEncoding))
    ) {
      fail('Required artifact is unverified: ' + id);
    }
  }
  for (const id of record.helpers || []) {
    const helper = (readiness.helpers || []).find((h) => h.id === id);
    if (!helper) {
      fail('Missing helper: ' + id);
      continue;
    }
    for (const field of ['repository', 'revision', 'buildRecipe', 'windowsArm64Artifact'])
      if (!nonempty(helper[field])) fail(id + ': missing ' + field);
    for (const field of ['commands', 'evidence']) if (!list(helper[field])) fail(id + ': missing ' + field);
    if (helper.sourceVerified !== true) fail(id + ': exact helper source not verified');
  }
  for (const id of record.dependsOn || []) {
    if (!(readiness.completedTasks || []).map(String).includes(String(id)))
      fail('Prerequisite task is incomplete: ' + id);
  }
  for (const blocker of record.blockers || []) fail(blocker);
  return { ok: missingEvidence.length === 0, missingEvidence };
}
module.exports = { validateSliceReadiness };
if (require.main === module) {
  const file = process.argv[2] || path.resolve(__dirname, '../../openspec/changes/add-windows-parity/readiness.json');
  const readiness = JSON.parse(fs.readFileSync(file, 'utf8'));
  const ids = process.argv.slice(3);
  const slices = ids.length ? ids : readiness.slices.filter((s) => s.state === 'activated').map((s) => s.id);
  const results = slices.map((slice) => ({ slice, ...validateSliceReadiness(readiness, slice) }));
  process.stdout.write(JSON.stringify({ indexedHead: readiness.indexedHead, results }, null, 2) + '\n');
  if (results.length === 0 || results.some((r) => !r.ok)) process.exitCode = 1;
}
