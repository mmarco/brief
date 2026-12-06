const fs = require('node:fs'),
  path = require('node:path'),
  crypto = require('node:crypto');
const { staleInstall, diskVersion } = require('../check-install.cjs');
const { requiredResources } = require('./required-resources.cjs');
function installedFacts(context, saved, evidence) {
  const sameWorktree = !!saved && saved.root === context?.root && saved.head === context?.head;
  const sameLock = saved?.lockHash === evidence.lockHash;
  const dependencies = sameWorktree && sameLock && evidence.dependencyProblems.length === 0;
  const native = evidence.native;
  const nativeCurrent =
    !!native && native.root === context?.root && native.head === context?.head && native.lockHash === evidence.lockHash;
  return {
    dependencies,
    prepare: dependencies && saved?.stages?.prepare === true,
    runtime:
      dependencies &&
      saved?.stages?.runtime === true &&
      nativeCurrent &&
      native.native?.node?.ok === true &&
      native.native?.electron?.ok === true,
    resources: evidence.resourceProblems.length === 0,
  };
}
function readJson(file) {
  try {
    return JSON.parse(fs.readFileSync(file, 'utf8'));
  } catch {
    return null;
  }
}
function inspectInstalled(root, context, saved) {
  let lockHash, dependencyProblems;
  try {
    const file = path.join(root, 'package-lock.json');
    lockHash = crypto.createHash('sha256').update(fs.readFileSync(file)).digest('hex');
    dependencyProblems = staleInstall(
      readJson(file),
      readJson(path.join(root, 'node_modules/.package-lock.json')),
      diskVersion(root),
    );
  } catch {
    dependencyProblems = ['Dependency installation could not be verified'];
  }
  const resourceProblems = requiredResources(root);
  const native = context ? readJson(path.join(context.gitDir, 'brief-native-runtime.json')) : null;
  const facts = installedFacts(context, saved, { lockHash, dependencyProblems, resourceProblems, native });
  return { facts, dependencyProblems, resourceProblems };
}
module.exports = { installedFacts, inspectInstalled };
