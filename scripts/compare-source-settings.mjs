// Run against a local Storybook. Keep actual images, diffs and scores in the output directory.
import { createHash } from 'node:crypto';
import { createRequire } from 'node:module';
import { mkdir, readFile, writeFile } from 'node:fs/promises';
import path from 'node:path';
import { chromium } from 'playwright';
import sharp from 'sharp';

const require = createRequire(import.meta.url);
const pixelmatch = require(
  path.join(path.dirname(require.resolve('playwright-core/package.json')), 'lib/third_party/pixelmatch.js'),
);
const [references, output, storybook = 'http://127.0.0.1:6128', onlyBrand] = process.argv.slice(2);
if (!references || !output)
  throw new Error('Specify the frozen references directory and a comparison output directory.');
await mkdir(output, { recursive: true });
const readJson = async (name) => JSON.parse(await readFile(path.join(references, name), 'utf8'));
const frames = await readJson('manifest.json');
const regions = await readJson('regions.json');
for (const ref of [...frames, ...regions]) {
  const bytes = await readFile(path.join(references, ref.file));
  if (createHash('sha256').update(bytes).digest('hex') !== ref.sha256)
    throw new Error('Reference checksum mismatch: ' + ref.file);
}
const scores = [];
const layouts = [];
const browser = await chromium.launch({ channel: 'chrome' });

async function compare(name, expected, actual) {
  const { data, info } = await sharp(expected).ensureAlpha().raw().toBuffer({ resolveWithObject: true });
  const pixels = await sharp(actual).ensureAlpha().raw().toBuffer();
  if (pixels.length !== data.length) throw new Error('Different image sizes: ' + name);
  const diff = Buffer.alloc(data.length);
  const changed = pixelmatch(data, pixels, diff, info.width, info.height, { threshold: 0.2 });
  const percentage = 100 * (1 - changed / (info.width * info.height));
  await sharp(diff, { raw: { width: info.width, height: info.height, channels: 4 } })
    .png()
    .toFile(path.join(output, name + '-diff.png'));
  return percentage;
}

// Measure the two controls in their frozen Microsoft header before comparing the app.
async function verifyComparator() {
  const reference = regions.find((r) => r.brand === 'microsoft' && r.width === 1440 && r.node === '0766525d');
  const header = path.join(references, reference.file);
  const controls = [
    { name: 'repair', left: 352, top: 105, width: 107, height: 30 },
    { name: 'classification', left: 699, top: 103, width: 229, height: 34 },
  ];
  for (const { name, ...bounds } of controls) {
    const expected = await sharp(header).extract(bounds).png().toBuffer();
    const blank = await sharp({
      create: { width: bounds.width, height: bounds.height, channels: 4, background: '#ffffff' },
    })
      .png()
      .toBuffer();
    const changed =
      name === 'repair'
        ? blank
        : await sharp(blank)
            .composite([
              {
                input: await sharp(expected)
                  .extract({ left: 24, top: 0, width: bounds.width - 24, height: bounds.height })
                  .png()
                  .toBuffer(),
                left: 0,
                top: 0,
              },
            ])
            .png()
            .toBuffer();
    if (
      (await compare('same-' + name, expected, expected)) !== 100 ||
      (await compare('displaced-or-missing-' + name, expected, changed)) >= 95
    )
      throw new Error('Comparator control failed: ' + name);
  }
}
try {
  await verifyComparator();
  for (const frame of frames) {
    const brand = frame.file.split('-')[0];
    if (onlyBrand && onlyBrand !== brand) continue;
    const width = frame.cssWidth;
    const page = await browser.newPage({
      viewport: { width, height: frame.cssHeight },
      deviceScaleFactor: frame.deviceScaleFactor,
      timezoneId: 'UTC',
      reducedMotion: 'reduce',
    });
    await page.clock.setFixedTime(new Date(frame.fixtureClock));
    await page.goto(storybook + '/iframe.html?id=screens-settings--' + brand + '&viewMode=story');
    await page.locator('.settings-brand .account-block').first().waitFor();
    await page.locator('.settings-account__kind button[aria-pressed="true"]').first().waitFor();
    await page.evaluate(() => document.fonts.ready);
    const layout = await page.evaluate(() => {
      const bounds = (element) => {
        const { x, y, width, height } = element.getBoundingClientRect();
        return { x, y, width, height };
      };
      const detail = document.querySelector('.settings-brand');
      const index = document.querySelector('.settings-list');
      return {
        selected: index.querySelector('[aria-current="page"]')?.getAttribute('href'),
        sourceRows: index.querySelectorAll('.settings-list__row').length,
        index: bounds(index),
        heading: bounds(detail.querySelector('h2')),
        detail: bounds(detail),
        footer: bounds(detail.lastElementChild),
        accounts: Array.from(detail.querySelectorAll('.account-block'), (section) => ({
          title: section.querySelector('h3')?.textContent,
          bounds: bounds(section),
          header: bounds(section.querySelector('header')),
          services: section.querySelectorAll('.settings-app').length,
          controls: Array.from(section.querySelectorAll('button, a[href], summary'))
            .filter((element) => element.getBoundingClientRect().width > 0)
            .map((element) => ({
              label: element.getAttribute('aria-label') || element.textContent?.trim(),
              bounds: bounds(element),
            })),
        })),
        horizontalOverflow: detail.scrollWidth > detail.clientWidth + 1,
      };
    });
    layouts.push({ brand, width, ...layout });
    const actual = await page.screenshot({ path: path.join(output, frame.file), animations: 'disabled' });
    const crop = { left: 60, top: 64, width: width - 60, height: frame.cssHeight - 64 };
    const preview = await sharp(path.join(references, frame.file))
      .resize(width, frame.cssHeight, { fit: 'fill' })
      .png()
      .toBuffer();
    const tiles = regions.filter((r) => r.brand === brand && r.width === width);
    const expected = await sharp(preview)
      .composite(
        tiles.map((r) => {
          if (r.capture.width !== r.image.width || r.capture.height !== r.image.height)
            throw new Error('Reference tile was resized: ' + r.file);
          return { input: path.join(references, r.file), left: r.capture.x, top: r.capture.y };
        }),
      )
      .png()
      .toBuffer();
    await writeFile(path.join(output, brand + '-' + width + '-reference.png'), expected);
    // Equal-weight overlay makes displaced labels and controls visible at native scale.
    const overlay = await sharp(actual).removeAlpha().ensureAlpha(0.5).png().toBuffer();
    await sharp(expected)
      .composite([{ input: overlay }])
      .png()
      .toFile(path.join(output, brand + '-' + width + '-overlay.png'));
    const cut = (image, bounds) => sharp(image).extract(bounds).png().toBuffer();
    scores.push({
      brand,
      width,
      role: 'composition',
      crop,
      score: await compare(brand + '-' + width, await cut(expected, crop), await cut(actual, crop)),
    });
    for (const region of tiles) {
      const c = region.capture;
      const sidebar = region.role === 'index';
      const short = region.role === 'header' || region.role === 'row';
      const margin = sidebar ? 0 : 32;
      const bounds = sidebar
        ? { left: 60, top: 64, width: 252, height: 640 }
        : {
            left: c.x + margin,
            top: short ? Math.max(64, c.y + Math.floor(c.height / 2) - 19) : Math.max(64, c.y + 32),
            width: c.width - 2 * margin,
            height: short ? 38 : c.height - 64,
          };
      const native = await sharp(path.join(references, region.file))
        .resize(c.width, c.height, { fit: 'fill' })
        .png()
        .toBuffer();
      const refCrop = { ...bounds, left: bounds.left - c.x, top: bounds.top - c.y };
      const name = path.basename(region.file, '.png');
      scores.push({
        brand,
        width,
        role: region.role,
        node: region.node,
        crop: bounds,
        score: await compare(name, await cut(native, refCrop), await cut(actual, bounds)),
      });
    }
    for (const section of await page.locator('.account-block').all()) {
      const trigger = section.getByRole('button', { name: /^Account actions for / });
      const control = section.locator('.settings-account__kind');
      const box = await trigger.boundingBox();
      const selector = await control.boundingBox();
      if (
        !box ||
        !selector ||
        box.width !== 32 ||
        box.height !== 34 ||
        Math.abs(selector.x - box.x - box.width - 12) > 1 ||
        (await trigger.evaluate((el) => getComputedStyle(el).borderTopWidth !== '0px'))
      ) {
        throw new Error(`Account controls do not match the mock at ${brand} ${width}px`);
      }
      await trigger.focus();
      await trigger.press('Enter');
      await page.getByRole('menu').getByRole('menuitem').first().waitFor();
      await page.keyboard.press('Escape');
      await page.getByRole('menu').waitFor({ state: 'hidden' });
      await page.waitForFunction((el) => el === document.activeElement, await trigger.elementHandle());
    }
    await page.close();
  }
} finally {
  await browser.close();
  await writeFile(path.join(output, 'layouts.json'), JSON.stringify(layouts, null, 2) + '\n');
  await writeFile(path.join(output, 'scores.json'), JSON.stringify(scores, null, 2) + '\n');
}
console.table(
  scores.filter((r) => r.role === 'composition').map(({ brand, width, score }) => ({ brand, width, score })),
);
const failed = scores.filter((r) => r.score < 95);
console.log(failed.length + ' of ' + scores.length + ' comparisons below 95%.');
if (failed.length) process.exitCode = 1;
