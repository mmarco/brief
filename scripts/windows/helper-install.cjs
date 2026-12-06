const fs = require('node:fs');
const path = require('node:path');
const os = require('node:os');
const { randomUUID, createHash } = require('node:crypto');
const { execFileSync } = require('node:child_process');
const { selectArtifact } = require('./helper-artifact.cjs');
const { requireArm64 } = require('./native-artifact.cjs');
function writeExclusiveJson(file, value) {
  const temporary = path.join(path.dirname(file), '.' + path.basename(file) + '-pending-' + randomUUID());
  let descriptor;
  try {
    descriptor = fs.openSync(temporary, 'wx');
    fs.writeFileSync(descriptor, JSON.stringify(value));
    fs.fsyncSync(descriptor);
    fs.closeSync(descriptor);
    descriptor = undefined;
    fs.linkSync(temporary, file);
  } finally {
    if (descriptor !== undefined) fs.closeSync(descriptor);
    if (fs.existsSync(temporary)) fs.unlinkSync(temporary);
  }
}
const digest = (file) => createHash('sha256').update(fs.readFileSync(file)).digest('hex');
function relativeName(value) {
  const clean = value.replace(/^(?:\.\/)+/, '').replace(/\/$/, '');
  if (
    !clean ||
    /[:\\\\\0\r\n]/.test(clean) ||
    clean.startsWith('/') ||
    clean
      .split('/')
      .some(
        (part) =>
          !part ||
          part === '.' ||
          part === '..' ||
          /[. ]$/.test(part) ||
          /^(?:con|prn|aux|nul|com[1-9]|lpt[1-9])(?:\.|$)/i.test(part),
      )
  )
    throw Error('helper-archive-unsafe-path');
  return clean;
}
function validateArchiveNames(names) {
  const seen = new Set();
  return names.map((name) => {
    const clean = relativeName(name);
    const key = clean.normalize('NFC').toLowerCase();
    if (seen.has(key) || key === '.installed.json') throw Error('helper-archive-duplicate-path');
    seen.add(key);
    return clean;
  });
}
function ensureDirectory(directory) {
  const absolute = path.resolve(directory);
  let current = path.parse(absolute).root;
  for (const part of path.relative(current, absolute).split(path.sep).filter(Boolean)) {
    current = path.join(current, part);
    if (!fs.existsSync(current)) {
      try {
        fs.mkdirSync(current);
      } catch (error) {
        // A different worktree can publish this shared cache directory first.
        if (error.code !== 'EEXIST') throw error;
      }
    }
    const stat = fs.lstatSync(current);
    if (!stat.isDirectory() || stat.isSymbolicLink()) throw Error('helper-linked-directory');
  }
  return absolute;
}
function regularFiles(root, nativeFiles) {
  const files = [];
  function walk(directory) {
    for (const entry of fs.readdirSync(directory, { withFileTypes: true })) {
      const file = path.join(directory, entry.name);
      if (entry.isSymbolicLink()) throw Error('helper-linked-payload');
      if (entry.isDirectory()) walk(file);
      else if (entry.isFile()) {
        const relative = path.relative(root, file).split(path.sep).join('/');
        relativeName(relative);
        if (/\.(?:dll|node|exe)$/i.test(relative) && !Object.hasOwn(nativeFiles, relative))
          throw Error('helper-unexpected-native-payload');
        if (relative !== '.installed.json') files.push({ path: relative, sha256: digest(file) });
      } else throw Error('helper-special-payload');
    }
  }
  walk(root);
  return files.sort((a, b) => (a.path < b.path ? -1 : a.path > b.path ? 1 : 0));
}
function validatePayload(root, artifact) {
  const nativeFiles = artifact.nativeFiles ?? { [artifact.executable]: artifact.executableSha256 };
  const files = regularFiles(root, nativeFiles);
  for (const [relative, expected] of Object.entries(nativeFiles)) {
    relativeName(relative);
    if (!/^[a-f0-9]{64}$/.test(expected) || requireArm64(path.join(root, relative)).sha256 !== expected)
      throw Error('helper-executable-hash');
  }
  if (artifact.payloadFiles && JSON.stringify(files) !== JSON.stringify(artifact.payloadFiles))
    throw Error('helper-payload-hash');
  return files;
}
function installed(root, artifact) {
  try {
    const manifest = JSON.parse(fs.readFileSync(path.join(root, '.installed.json'), 'utf8'));
    if (
      manifest.target !== artifact.target ||
      manifest.version !== artifact.version ||
      manifest.sha256 !== artifact.sha256 ||
      manifest.executableSha256 !== artifact.executableSha256
    )
      return false;
    const files = validatePayload(root, artifact);
    return JSON.stringify(files) === JSON.stringify(manifest.files);
  } catch {
    return false;
  }
}
function ownedSibling(resources, name, value, kind) {
  if (typeof value !== 'string' || !value.startsWith('.' + name + '-' + kind + '-') || !/^[a-z0-9.-]+$/i.test(value))
    throw Error('helper-invalid-journal');
  const file = path.resolve(resources, value);
  if (path.dirname(file) !== resources) throw Error('helper-invalid-journal');
  return file;
}
function removeOwned(file, resources) {
  if (path.dirname(file) !== resources || !path.basename(file).startsWith('.')) throw Error('helper-unsafe-cleanup');
  const stat = fs.lstatSync(file);
  if (stat.isSymbolicLink() || !stat.isDirectory()) throw Error('helper-linked-cleanup');
  fs.rmSync(file, { recursive: true, force: true });
}
function recover(resources, name) {
  const journal = path.join(resources, '.' + name + '-journal.json');
  if (!fs.existsSync(journal)) return;
  if (fs.lstatSync(journal).isSymbolicLink()) throw Error('helper-linked-journal');
  const facts = JSON.parse(fs.readFileSync(journal, 'utf8'));
  if (facts.owner !== 'brief-helper-install-v1' || facts.name !== name) throw Error('helper-invalid-journal');
  const destination = path.join(resources, name);
  const stage = ownedSibling(resources, name, facts.stage, 'stage');
  const previous = ownedSibling(resources, name, facts.previous, 'previous');
  if (!fs.existsSync(destination) && fs.existsSync(previous)) fs.renameSync(previous, destination);
  else if (fs.existsSync(destination) && fs.existsSync(previous)) {
    if (!installed(destination, facts.artifact)) throw Error('helper-recovery-held-previous');
    removeOwned(previous, resources);
  }
  if (fs.existsSync(stage)) removeOwned(stage, resources);
  fs.unlinkSync(journal);
}
function lockResources(resources, name) {
  const file = path.join(resources, '.' + name + '-lock.json');
  const token = randomUUID();
  try {
    if (fs.existsSync(file)) {
      if (fs.lstatSync(file).isSymbolicLink()) throw Error('helper-linked-lock');
      const old = JSON.parse(fs.readFileSync(file, 'utf8'));
      if (old.owner !== 'brief-helper-install-v1' || !Number.isSafeInteger(old.pid) || old.pid <= 0)
        throw Error('helper-install-busy');
      let dead = false;
      try {
        process.kill(old.pid, 0);
      } catch (error) {
        dead = error.code === 'ESRCH';
      }
      if (!dead) throw Error('helper-install-busy');
      fs.unlinkSync(file);
    }
    writeExclusiveJson(file, { owner: 'brief-helper-install-v1', pid: process.pid, token });
  } catch (error) {
    if (error.code === 'EEXIST') throw Error('helper-install-busy');
    throw error;
  }
  return () => {
    if (JSON.parse(fs.readFileSync(file, 'utf8')).token !== token) throw Error('helper-lock-owner-changed');
    fs.unlinkSync(file);
  };
}
async function downloadArchive(artifact, name, destination, downloadFile, downloadGithubRelease) {
  if (artifact.githubRelease && downloadGithubRelease)
    return downloadGithubRelease(artifact.githubRelease, destination);
  if (artifact.url && downloadFile) return downloadFile(artifact.url, destination);
  throw Error('helper-private-release-unavailable:' + name);
}
async function cachedArchive(artifact, name, cacheRoot, downloadFile, downloadGithubRelease) {
  const relative =
    artifact.cacheRelativeArchivePath ??
    'cache/helpers/' + name + '/' + artifact.sha256 + '/' + artifact.target + '/' + name + '.zip';
  relativeName(relative);
  const file = path.join(cacheRoot, relative);
  ensureDirectory(path.dirname(file));
  if (fs.existsSync(file)) {
    if (fs.lstatSync(file).isSymbolicLink() || digest(file) !== artifact.sha256) throw Error('helper-archive-hash');
    return file;
  }
  const stage = fs.mkdtempSync(path.join(path.dirname(file), '.download-'));
  try {
    const downloaded = path.join(stage, 'archive');
    await downloadArchive(artifact, name, downloaded, downloadFile, downloadGithubRelease);
    if (fs.lstatSync(downloaded).isSymbolicLink() || digest(downloaded) !== artifact.sha256)
      throw Error('helper-archive-hash');
    try {
      fs.linkSync(downloaded, file);
    } catch (error) {
      if (error.code !== 'EEXIST' || digest(file) !== artifact.sha256) throw error;
    }
    return file;
  } finally {
    removeOwned(stage, path.dirname(stage));
  }
}
function extract(archive, destination, expectedHash) {
  // The Windows tar CLI uses narrow argv. Keep every argument ASCII and let
  // CreateProcessW set the actual Unicode working directory.
  const local = path.join(path.dirname(destination), 'archive');
  fs.copyFileSync(archive, local, fs.constants.COPYFILE_EXCL);
  if (digest(local) !== expectedHash) throw Error('helper-archive-hash');
  const tar = path.join(process.env.SystemRoot, 'System32/tar.exe');
  const list = (flags) =>
    execFileSync(tar, [flags, '../archive'], {
      cwd: destination,
      encoding: 'utf8',
      windowsHide: true,
      maxBuffer: 16 * 1024 * 1024,
    })
      .trim()
      .split(/\r?\n/)
      .filter(Boolean);
  validateArchiveNames(list('-tf'));
  if (list('-tvf').some((line) => !/^[d-]/.test(line))) throw Error('helper-archive-special-entry');
  execFileSync(tar, ['-xf', '../archive'], { cwd: destination, windowsHide: true });
}
async function renameWithRetry(from, to) {
  const deadline = Date.now() + 5000;
  for (;;) {
    try {
      fs.renameSync(from, to);
      return;
    } catch (error) {
      if (!['EPERM', 'EBUSY', 'EACCES'].includes(error.code) || Date.now() >= deadline) throw error;
      await new Promise((resolve) => setTimeout(resolve, 100));
    }
  }
}
async function installWindowsPayload({
  root,
  name,
  artifact,
  cacheRoot = path.join(os.homedir(), '.local/share/brief-dev'),
  downloadFile,
  downloadGithubRelease,
}) {
  if (process.platform !== 'win32' || process.arch !== 'arm64')
    throw Error('helper-install-requires-native-windows-arm64');

  const resources = ensureDirectory(path.join(root, 'resources'));
  const release = lockResources(resources, name);
  let stage;
  try {
    recover(resources, name);
    const destination = path.join(resources, name);
    if (fs.existsSync(destination) && fs.lstatSync(destination).isSymbolicLink())
      throw Error('helper-linked-destination');
    if (installed(destination, artifact))
      return {
        target: artifact.target,
        executable: artifact.executable ? path.join(destination, artifact.executable) : destination,
      };
    const archive = await cachedArchive(artifact, name, cacheRoot, downloadFile, downloadGithubRelease);
    const token = randomUUID();
    stage = path.join(resources, '.' + name + '-stage-' + token);
    fs.mkdirSync(stage);
    const payload = path.join(stage, 'payload');
    fs.mkdirSync(payload);
    extract(archive, payload, artifact.sha256);
    const files = validatePayload(payload, artifact);
    fs.writeFileSync(
      path.join(payload, '.installed.json'),
      JSON.stringify(
        {
          name,
          version: artifact.version,
          platform: 'win32',
          arch: 'arm64',
          target: artifact.target,
          sha256: artifact.sha256,
          executableSha256: artifact.executableSha256,
          provenance: artifact.provenance,
          files,
        },
        null,
        2,
      ) + '\n',
      { flag: 'wx' },
    );
    const previous = path.join(resources, '.' + name + '-previous-' + token);
    const journal = path.join(resources, '.' + name + '-journal.json');
    writeExclusiveJson(journal, {
      owner: 'brief-helper-install-v1',
      name,
      stage: path.basename(stage),
      previous: path.basename(previous),
      artifact,
    });
    if (fs.existsSync(destination)) await renameWithRetry(destination, previous);
    try {
      await renameWithRetry(payload, destination);
    } catch (error) {
      if (!fs.existsSync(destination) && fs.existsSync(previous)) fs.renameSync(previous, destination);
      throw error;
    }
    if (!installed(destination, artifact)) throw Error('helper-promoted-validation-failed');
    if (fs.existsSync(previous)) removeOwned(previous, resources);
    fs.unlinkSync(journal);
    return {
      target: artifact.target,
      executable: artifact.executable ? path.join(destination, artifact.executable) : destination,
    };
  } finally {
    if (stage && fs.existsSync(stage) && !fs.existsSync(path.join(resources, '.' + name + '-journal.json')))
      removeOwned(stage, resources);
    release();
  }
}
function installWindowsHelper(options) {
  if (!['gog', 'wacli', 'slacrawl'].includes(options.name)) throw Error('helper-not-supported-on-windows');
  const artifact = selectArtifact(options.lock, { platform: 'win32', arch: 'arm64' });
  if (!artifact.available) throw Error(artifact.reason);
  return installWindowsPayload({ ...options, artifact });
}
function mediaArtifact(lock) {
  const entry = lock.artifacts?.['win32-arm64'];
  if (
    !entry ||
    entry.target !== 'win32-arm64' ||
    !/^[a-f0-9]{64}$/.test(entry.archiveSha256) ||
    !entry.payloadFiles?.length ||
    !entry.outputs?.ffmpeg ||
    !entry.outputs?.ffprobe
  )
    throw Error('media-windows-artifact-unpinned');
  return {
    ...entry,
    version: lock.version,
    sha256: entry.archiveSha256,
    nativeFiles: {
      'ffmpeg/arm64/ffmpeg.exe': entry.outputs.ffmpeg,
      'ffmpeg/arm64/ffprobe.exe': entry.outputs.ffprobe,
    },
    provenance: { buildRecipe: entry.buildRecipe, distribution: entry.distribution },
  };
}
function installWindowsMedia(options) {
  return installWindowsPayload({ ...options, name: 'reader-media', artifact: mediaArtifact(options.lock) });
}
module.exports = { validateArchiveNames, installWindowsHelper, installWindowsMedia, mediaArtifact, installed };
