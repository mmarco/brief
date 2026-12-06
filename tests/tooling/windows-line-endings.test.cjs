const { test } = require('node:test'),
  assert = require('node:assert/strict');
const fs = require('node:fs'),
  os = require('node:os'),
  path = require('node:path');
const { execFileSync } = require('node:child_process');
test('a fresh Git checkout has LF text even when the machine uses core.autocrlf', () => {
  const directory = fs.mkdtempSync(path.join(os.tmpdir(), 'brief-line-endings-'));
  const git = (...args) => execFileSync('git', args, { cwd: directory, stdio: 'ignore', windowsHide: true });
  try {
    const attributes = fs.readFileSync(path.resolve(__dirname, '../../.gitattributes'), 'utf8');
    assert.match(attributes, /^\* text=auto eol=lf$/m);
    git('init', '-q');
    git('config', 'core.autocrlf', 'true');
    fs.writeFileSync(path.join(directory, '.gitattributes'), attributes);
    fs.writeFileSync(path.join(directory, 'fixture.ts'), 'export const value = 1;\n');
    const pdf = Buffer.from('%PDF-1.4\r\nbyte-exact fixture\r\n');
    fs.writeFileSync(path.join(directory, 'fixture.pdf'), pdf);
    git('add', '.');
    git(
      '-c',
      'user.name=Fixture',
      '-c',
      'user.email=fixture@example.test',
      '-c',
      'commit.gpgsign=false',
      'commit',
      '-qm',
      'fixture',
    );
    fs.unlinkSync(path.join(directory, 'fixture.ts'));
    fs.unlinkSync(path.join(directory, 'fixture.pdf'));
    git('checkout', '--', 'fixture.ts', 'fixture.pdf');
    assert.deepEqual(fs.readFileSync(path.join(directory, 'fixture.pdf')), pdf);
    assert.equal(fs.readFileSync(path.join(directory, 'fixture.ts'), 'utf8'), 'export const value = 1;\n');
  } finally {
    const relative = path.relative(fs.realpathSync.native(os.tmpdir()), fs.realpathSync.native(directory));
    assert.ok(
      !relative.startsWith('..') &&
        !path.isAbsolute(relative) &&
        path.basename(directory).startsWith('brief-line-endings-'),
    );
    fs.rmSync(directory, { recursive: true, force: true });
  }
});
