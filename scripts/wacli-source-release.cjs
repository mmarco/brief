'use strict';

const fs = require('node:fs');
const path = require('node:path');
const { createHash } = require('node:crypto');
const lock = require('../wacli.lock.json');

const ARCHIVE = 'wacli-source.tar.gz';
const NOTICE_FILES = ['GPL-3.0.txt', 'NOTICE.txt'];
const NOTICES = path.join(__dirname, '../resources/wacli-notices');

function verifySha256(file, expected) {
  if (!/^[a-f0-9]{64}$/.test(expected ?? '')) throw Error(`Missing SHA-256 pin for ${path.basename(file)}`);
  if (!fs.lstatSync(file).isFile()) throw Error(`Expected a regular file at ${file}`);
  const checksum = createHash('sha256').update(fs.readFileSync(file)).digest('hex');
  if (checksum !== expected) throw Error(`Checksum mismatch for ${file}`);
}

function verifyWacliSource(directory, target, pin = target === 'darwin-arm64' ? lock : lock.artifacts[target]) {
  if (!['darwin-arm64', 'win32-arm64'].includes(target)) throw Error(`Unsupported wacli release target ${target}`);
  const { sourceCommit, sourceArchiveSha256: sha256 } = pin;
  if (!/^[a-f0-9]{40}$/.test(sourceCommit ?? '')) throw Error(`Missing wacli source revision for ${target}`);
  const archive = path.join(directory, ARCHIVE);
  if (!fs.existsSync(archive)) {
    throw Error(`Prepare the wacli source archive for ${target}. See docs/BUILD.md under WhatsApp helper source.`);
  }
  verifySha256(archive, sha256);
  return { archive, sha256, sourceCommit, name: `wacli-${sourceCommit}-${target}-source.tar.gz` };
}

function verifyPackagedWacliSource(resources, target) {
  const directory = path.join(resources, 'wacli-source');
  const source = verifyWacliSource(directory, target);
  for (const name of NOTICE_FILES) {
    const expected = createHash('sha256')
      .update(fs.readFileSync(path.join(NOTICES, name)))
      .digest('hex');
    verifySha256(path.join(directory, name), expected);
  }
  return source;
}

function verifyMacWacliInput(resources) {
  verifySha256(path.join(resources, 'wacli', 'wacli'), lock.executableSha256);
}

function writeWacliDownloads(installer, source) {
  if (!fs.statSync(installer).isFile()) throw Error(`Expected an installer at ${installer}`);
  const archivePath = path.join(path.dirname(installer), source.name);
  verifySha256(source.archive, source.sha256);
  try {
    fs.copyFileSync(source.archive, archivePath, fs.constants.COPYFILE_EXCL);
  } catch (error) {
    if (error.code !== 'EEXIST') throw error;
    verifySha256(archivePath, source.sha256);
  }
  const downloadNotesPath = `${installer}.source.md`;
  const filename = path.basename(installer);
  fs.writeFileSync(
    downloadNotesPath,
    [
      '## Brief downloads',
      '',
      `- [Brief installer](./${encodeURIComponent(filename)})`,
      `- [WhatsApp helper corresponding source](./${source.name})`,
      '',
      `The helper uses source revision \`${source.sourceCommit}\`.`,
      `Verify the source archive with SHA-256 \`${source.sha256}\`.`,
      'The installer also includes the source archive and license notices in its wacli-source resources.',
      '',
    ].join('\n'),
  );
  return { archivePath, downloadNotesPath };
}

module.exports = { verifyWacliSource, verifyPackagedWacliSource, verifyMacWacliInput, writeWacliDownloads };
