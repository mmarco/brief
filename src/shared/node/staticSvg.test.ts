import { expect, it } from 'vitest';
import { staticSvgEvidence } from './staticSvg';
const wrap = (body: string) => `<svg xmlns="http://www.w3.org/2000/svg" width="12" height="9">${body}</svg>`;
it('accepts static shapes and same-document references', () => {
  expect(
    staticSvgEvidence(
      Buffer.from(
        wrap(
          '<defs><linearGradient id="paint"><stop offset="0" stop-color="red"/></linearGradient></defs><path fill="url(#paint)" d="M0 0L12 9"/>',
        ),
      ),
    ).rasters,
  ).toEqual([]);
  expect(
    staticSvgEvidence(
      Buffer.from(
        wrap('<style>.paint { fill: red; }</style><rect class="paint" style="stroke:blue;fill:url(#paint)"/>'),
      ),
    ).rasters,
  ).toEqual([]);
});
it.each([
  '<script>alert(1)</script>',
  '<rect onload="alert(1)"/>',
  '<animate attributeName="x"/>',
  '<image href="file:///tmp/private.png"/>',
  '<image href="https://example.org/a.png"/>',
  '<image href="&#x68;ttps://example.org/a.png"/>',
  '<image href="data:image/svg+xml;base64,PHN2Zy8+"/>',
  '<style>@import "https://example.org/";</style>',
  '<style>@font-face { src: url(file:///tmp/a); }</style>',
  '<rect style="fill:url(file:///tmp/a)"/>',
  '<rect style="animation: pulse 1s"/>',
  '<rect style="fill: u\\72l(file:///tmp/a)"/>',
  '<g xmlns="http://www.w3.org/1999/xhtml"><script/></g>',
  '<image xmlns:q="http://www.w3.org/1999/xlink" q:href="file:///tmp/a"/>',
  '<use href="other.svg#id"/>',
  '<rect fill="url(&#x68;ttps://example.org/)"/>',
  '<foreignObject><html/></foreignObject>',
])('refuses active or reference-bearing SVG %s', (body) =>
  expect(() => staticSvgEvidence(Buffer.from(wrap(body)))).toThrow(),
);
it('refuses entities, XML instructions, malformed and foreign roots before rasterization', () => {
  for (const text of [
    '<!DOCTYPE svg [<!ENTITY e SYSTEM "file:///tmp/a">]>' + wrap('&e;'),
    '<?xml-stylesheet href="file:///tmp/a"?>' + wrap(''),
    '<html>' + wrap('') + '</html>',
    wrap('<path>'),
    '<svg xmlns="http://wrong/"/>',
  ])
    expect(() => staticSvgEvidence(Buffer.from(text))).toThrow();
  expect(() => staticSvgEvidence(Buffer.from(wrap('<g>'.repeat(65) + '</g>'.repeat(65))))).toThrow();
});
it('refuses a flat SVG above the node budget without requiring deep nesting', () => {
  expect(staticSvgEvidence(Buffer.from(wrap('<rect/>'.repeat(99_999)))).rasters).toEqual([]);
  expect(() => staticSvgEvidence(Buffer.from(wrap('<rect/>'.repeat(100_000))))).toThrow('preview-svg-complexity-limit');
});
it('refuses more than 32 embedded rasters even when each raster is tiny', () => {
  const image = '<image href="data:image/png;base64,AA=="/>';
  expect(staticSvgEvidence(Buffer.from(wrap(image.repeat(32)))).rasters).toHaveLength(32);
  expect(() => staticSvgEvidence(Buffer.from(wrap(image.repeat(33))))).toThrow('preview-svg-raster-limit');
});
it('refuses a single oversized embedded raster within the SVG input budget', () => {
  const image = (size: number) => `<image href="data:image/png;base64,${Buffer.alloc(size).toString('base64')}"/>`;
  expect(staticSvgEvidence(Buffer.from(wrap(image(2 * 1024 * 1024)))).rasters[0]).toHaveLength(2 * 1024 * 1024);
  expect(() => staticSvgEvidence(Buffer.from(wrap(image(2 * 1024 * 1024 + 1))))).toThrow('preview-svg-raster-limit');
});
