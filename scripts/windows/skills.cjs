const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const requiredNames = [
  'brainstorming',
  'writing-plans',
  'executing-plans',
  'subagent-driven-development',
  'test-driven-development',
  'systematic-debugging',
  'requesting-code-review',
  'verification-before-completion',
  'finishing-a-development-branch',
  'using-git-worktrees',
  'openspec-propose',
  'openspec-apply-change',
  'openspec-update-change',
  'openspec-archive-change',
  'openspec-sync-specs',
];
function discover(root, depth = 0) {
  if (depth > 5 || !fs.existsSync(root)) return [];
  const file = path.join(root, 'SKILL.md');
  if (fs.existsSync(file)) {
    const body = fs.readFileSync(file, 'utf8');
    const name = body.match(/^name:\s*["']?([^\r\n"']+)/m)?.[1] || path.basename(root);
    return [{ name: name.trim(), path: file, body }];
  }
  return fs
    .readdirSync(root, { withFileTypes: true })
    .filter((e) => e.isDirectory() && !e.isSymbolicLink())
    .flatMap((e) => discover(path.join(root, e.name), depth + 1));
}
function auditSkills(roots, names = requiredNames, io = { discover, exists: fs.existsSync }) {
  const skills = roots.flatMap((r) => io.discover(r));
  const present = [];
  const missing = [];
  const unsupportedReferences = [];
  for (const name of names) {
    const found = skills.find((s) => s.name === name || s.name.endsWith(':' + name));
    if (!found) {
      missing.push(name);
      continue;
    }
    present.push({ name, path: found.path });
    for (const match of found.body.matchAll(/\]\(([^)]+)\)/g)) {
      const ref = match[1].split('#')[0];
      if (!ref || /^[a-z]+:/i.test(ref)) continue;
      const target = path.resolve(path.dirname(found.path), ref);
      if (!io.exists(target)) unsupportedReferences.push({ skill: name, kind: 'missing-reference', path: target });
    }
    if (/osascript|\/usr\/bin\/open|codesign|tccutil/.test(found.body))
      unsupportedReferences.push({
        skill: name,
        kind: 'macos-command',
        action: 'Use the platform-specific workflow; do not run Apple commands on Windows',
      });
  }
  return { present, missing, unsupportedReferences };
}
function defaultRoots(root) {
  return [
    path.join(root, '.agents/skills'),
    path.join(os.homedir(), '.codex/plugins/cache/openai-curated-remote/superpowers'),
    path.join(os.homedir(), '.agents/skills'),
  ];
}
module.exports = { auditSkills, defaultRoots, requiredNames };
if (require.main === module) console.log(JSON.stringify(auditSkills(defaultRoots(process.cwd())), null, 2));
