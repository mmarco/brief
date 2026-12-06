// Compare Electron captures to the signed-off Subframe exports, including each interactive region.
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { mkdirSync, readFileSync, writeFileSync, existsSync, readdirSync } from 'node:fs';
import { dirname, join, resolve } from 'node:path';
import { PNG } from 'pngjs';

const require = createRequire(import.meta.url);
const compare = require(
  join(dirname(require.resolve('playwright-core/package.json')), 'lib/third_party/pixelmatch.js'),
);
const changes = 'openspec/changes';
const change = 'dock-assistant-beside-search';
const archive = join(changes, 'archive');
const folder = existsSync(join(changes, change))
  ? join(changes, change)
  : join(archive, readdirSync(archive).find((name) => name.endsWith('-' + change)) ?? change);
const references = join(folder, 'references');
const input = process.argv[2];
if (!input) throw Error('Usage: node scripts/compare-assistant-dock.mjs <actual-png-directory> [report-directory]');
const output = resolve(process.argv[3] ?? 'test-results/assistant-dock/comparison');
mkdirSync(output, { recursive: true });
const regions = readFileSync(join(references, 'README.md'), 'utf8')
  .split('## Comparison contract')[1]
  .split('\n')
  .filter((line) => line.startsWith('|') && line.includes(' | ['));
const scores = [];
for (const line of readFileSync(join(references, 'SHA256SUMS'), 'utf8').trim().split('\n')) {
  const [, digest, filename] = /^(\w+)\s+references\/(.+\.png)$/.exec(line);
  const frame = filename.replace('.png', '');
  const expected = readFileSync(join(references, filename));
  if (createHash('sha256').update(expected).digest('hex') !== digest) throw Error('Reference changed: ' + filename);
  if (!existsSync(join(input, filename))) {
    console.error('Missing Electron capture: ' + filename);
    process.exitCode = 1;
    continue;
  }
  const actual = readFileSync(join(input, filename));
  const a = PNG.sync.read(expected),
    b = PNG.sync.read(actual);
  if (a.width !== b.width || a.height !== b.height) throw Error('Wrong capture size: ' + filename);
  const diff = new PNG({ width: a.width, height: a.height });
  const regionsForFrame = [['Full frame', [0, 0, a.width, a.height]]];
  for (const row of regions) {
    const [, label, frames, rectangles] = row.split('|').map((value) => value.trim());
    if (frames === 'All' || frames.split(', ').includes(frame))
      for (const match of rectangles.matchAll(/\[([\d, ]+)\]/g))
        regionsForFrame.push([label, match[1].split(',').map(Number)]);
  }
  for (const [label, [x, y, width, height]] of regionsForFrame) {
    const crop = (image) => {
      const result = new PNG({ width, height });
      PNG.bitblt(image, result, x, y, width, height, 0, 0);
      return result.data;
    };
    const full = label === 'Full frame';
    const different = compare(
      full ? a.data : crop(a),
      full ? b.data : crop(b),
      full ? diff.data : null,
      width,
      height,
      { threshold: 0.1, includeAA: true },
    );
    const pixels = width * height;
    scores.push({ frame, region: label, x, y, different, pixels, score: (100 * (pixels - different)) / pixels });
  }
  writeFileSync(join(output, frame + '-expected.png'), expected);
  writeFileSync(join(output, frame + '-actual.png'), actual);
  writeFileSync(join(output, frame + '-diff.png'), PNG.sync.write(diff));
}
writeFileSync(join(output, 'scores.json'), JSON.stringify(scores, null, 2));
const report = [
  '# Assistant beside Search',
  '',
  'Each full frame and each region must reach 95% before rounding. The reference retains the broadcast checkbox. Brief uses thread-only Slack replies.',
  '',
  '| Frame | Region | Differing pixels | Compared pixels | Agreement | Result |',
  '| --- | --- | ---: | ---: | ---: | --- |',
  ...scores.map(
    (row) =>
      '| ' +
      [
        row.frame,
        row.region,
        row.different,
        row.pixels,
        row.score.toFixed(3) + '%',
        row.score >= 95 ? 'Pass' : 'Below target',
      ].join(' | ') +
      ' |',
  ),
  '',
  ...[...new Set(scores.map((row) => row.frame))].map(
    (frame) =>
      'Frame ' +
      frame +
      ' · [Subframe](' +
      frame +
      '-expected.png) · [Electron](' +
      frame +
      '-actual.png) · [Pixel differences](' +
      frame +
      '-diff.png)',
  ),
];
if (existsSync(join(input, 'environment.json'))) {
  writeFileSync(join(output, 'environment.json'), readFileSync(join(input, 'environment.json')));
  report.push('', '[Capture environment](environment.json)');
}
writeFileSync(join(output, 'report.md'), report.join('\n') + '\n');
console.table(scores.map(({ frame, region, score }) => ({ frame, region, score: score.toFixed(3) })));
if (scores.some((row) => row.score < 95)) process.exitCode = 1;
