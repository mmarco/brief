'use strict';
// Standalone native probe: never imports Brief's entry or opens a normal profile.
const fs = require('node:fs'),
  path = require('node:path');
const options = JSON.parse(fs.readFileSync(process.argv.at(-1), 'utf8'));
const requireRoot = require('node:module').createRequire(path.join(options.root, 'package.json'));
const { requireArm64, verifyLockedPackage } = requireRoot('./scripts/windows/native-artifact.cjs');
async function probe() {
  const packages = {};
  const report = {
    packages,
    environmentPath: process.env.PATH,
    ok: false,
    runtime: options.runtime,
    arch: process.arch,
    versions: process.versions,
    sqlite: { wal: false, fts: false, vectorQuery: false },
    images: { sharp: false, resvg: false },
    build: { esbuild: false, rollup: false, oxide: false, lightningcss: false },
    files: { handleIdentity: false },
    missingLibraries: [],
    artifacts: [],
    diagnostics: [],
  };
  const artifact = (file, component) => {
    const value = requireArm64(file);
    report.artifacts.push({ component, ...value, file });
    return value;
  };
  const check = async (component, work) => {
    try {
      await work();
    } catch (error) {
      report.missingLibraries.push({
        component,
        code:
          error.code === 'native-version-mismatch' || error.message === 'native-architecture-mismatch'
            ? error.message
            : 'native-operation-failed',
      });
      report.diagnostics.push({ component, message: error.message });
    }
  };
  for (const name of [
    'better-sqlite3',
    'sqlite-vec',
    'brief-sqlite-vec-win32-arm64',
    'brief-windows-file-facts',
    'sharp',
    '@resvg/resvg-js',
    'esbuild',
    'rollup',
    '@tailwindcss/oxide',
    'lightningcss',
  ])
    await check(name, async () => {
      packages[name] = verifyLockedPackage(options.root, name);
    });
  await check('brief-windows-file-facts', async () => {
    const packageDir = path.dirname(requireRoot.resolve('brief-windows-file-facts/package.json'));
    artifact(path.join(packageDir, 'build/file-facts.node'), 'brief-windows-file-facts');
    const native = requireRoot('brief-windows-file-facts');
    const file = path.join(options.profileDir, 'owned ü handle.txt');
    fs.writeFileSync(file, 'native handle proof', { flag: 'wx' });
    const fd = fs.openSync(file, 'r');
    try {
      const held = native.inspectFd(fd),
        named = native.inspectPath(file);
      if (
        !/^[0-9]+$/.test(held.volume) ||
        !/^[a-f0-9]{32}$/.test(held.file) ||
        held.file !== named.file ||
        held.volume !== named.volume ||
        held.finalPath !== named.finalPath ||
        fs.readFileSync(fd, 'utf8') !== 'native handle proof'
      )
        throw Error('native-file-handle-proof');
      report.files.handleIdentity = true;
    } finally {
      fs.closeSync(fd);
      fs.unlinkSync(file);
    }
  });
  let db;
  await check('better-sqlite3', async () => {
    const binding =
      options.sqliteBindingOverride ??
      path.join(options.root, 'node_modules/better-sqlite3/prebuilds/win32-arm64.node');
    artifact(binding, 'better-sqlite3');
    const Database = requireRoot('better-sqlite3');
    db = new Database(path.join(options.profileDir, 'smoke.sqlite'), { nativeBinding: binding });
    report.sqlite.version = db.prepare('select sqlite_version() as version').get().version;
    report.sqlite.wal = db.pragma('journal_mode = WAL', { simple: true }) === 'wal';
    db.exec("CREATE TABLE records(id INTEGER PRIMARY KEY, body TEXT); INSERT INTO records VALUES(1,'native proof');");
    if (db.prepare('SELECT body FROM records WHERE id=1').get().body !== 'native proof')
      throw Error('sqlite-read-failed');
    db.exec("CREATE VIRTUAL TABLE words USING fts5(body); INSERT INTO words VALUES('native proof');");
    report.sqlite.fts = db.prepare("SELECT rowid FROM words WHERE words MATCH 'proof'").get().rowid === 1;
  });
  await check('sqlite-vec', async () => {
    if (!db) throw Error('sqlite-unavailable');
    const original = db.loadExtension.bind(db);
    db.loadExtension = (file) => {
      artifact(file, 'sqlite-vec');
      return original(file);
    };
    require(options.loader).loadSqliteVec(db);
    report.sqlite.vectorVersion = db.prepare('SELECT vec_version() as version').get().version;
    db.exec('CREATE VIRTUAL TABLE vectors USING vec0(embedding float[3])');
    const insert = db.prepare('INSERT INTO vectors(rowid, embedding) VALUES(?,?)');
    insert.run(7n, '[1,0,0]');
    insert.run(9n, '[0,1,0]');
    const hits = db
      .prepare("SELECT rowid,distance FROM vectors WHERE embedding MATCH '[1,0,0]' AND k=2 ORDER BY distance")
      .all();
    report.sqlite.vectorQuery =
      hits.length === 2 && hits[0].rowid === 7 && hits[0].distance === 0 && hits[1].rowid === 9;
  });
  await check('sharp', async () => {
    const sharp = requireRoot('sharp');
    const data = await sharp({ create: { width: 2, height: 3, channels: 4, background: '#ff0000' } })
      .resize(4, 6)
      .png()
      .toBuffer();
    const meta = await sharp(data).metadata();
    report.images.sharp = meta.width === 4 && meta.height === 6 && meta.format === 'png';
  });
  await check('resvg', async () => {
    const { Resvg } = requireRoot('@resvg/resvg-js');
    const png = new Resvg(
      '<svg xmlns="http://www.w3.org/2000/svg" width="3" height="2"><rect width="3" height="2" fill="blue"/></svg>',
      { font: { loadSystemFonts: false } },
    )
      .render()
      .asPng();
    const meta = await requireRoot('sharp')(png).metadata();
    report.images.resvg = meta.width === 3 && meta.height === 2;
  });
  await requireRoot('./tests/fixtures/native-smoke-build.cjs')(requireRoot, report, check, artifact);
  for (const file of Object.keys(require.cache).filter((p) => p.endsWith('.node'))) {
    await check(path.basename(file), async () => artifact(file, path.basename(path.dirname(file))));
    // Sharp's bundled non-Node libraries are mapped by the OS, not require.cache.
    for (const entry of fs.readdirSync(path.dirname(file)))
      if (entry.endsWith('.dll')) await check(entry, async () => artifact(path.join(path.dirname(file), entry), entry));
  }
  if (db) db.close();
  report.ok =
    report.arch === 'arm64' &&
    report.missingLibraries.length === 0 &&
    report.sqlite.wal &&
    report.sqlite.fts &&
    report.sqlite.vectorQuery &&
    report.sqlite.vectorVersion === 'v0.1.9' &&
    Object.values(report.images).every(Boolean) &&
    Object.values(report.build).every(Boolean);
  return report;
}
async function finish() {
  try {
    const result = await probe();
    process.stdout.write('BRIEF_NATIVE_SMOKE:' + JSON.stringify(result) + '\n', () =>
      process.versions.electron ? require('electron').app.exit(result.ok ? 0 : 1) : process.exit(result.ok ? 0 : 1),
    );
  } catch (error) {
    console.error(error);
    if (process.versions.electron) require('electron').app.exit(1);
    else process.exit(1);
  }
}
if (process.versions.electron) require('electron').app.whenReady().then(finish);
else void finish();
