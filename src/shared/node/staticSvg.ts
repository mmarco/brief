/** Static attachment policy, run off main before resvg sees source markup. */
import { XMLParser } from 'fast-xml-parser';
import { SyntaxValidator } from 'fast-xml-validator';
import { parse as parseCss, walk as walkCss } from 'css-tree';
const tags = new Set([
  'svg',
  'g',
  'defs',
  'symbol',
  'use',
  'path',
  'rect',
  'circle',
  'ellipse',
  'line',
  'polyline',
  'polygon',
  'text',
  'tspan',
  'textPath',
  'title',
  'desc',
  'clipPath',
  'mask',
  'linearGradient',
  'radialGradient',
  'stop',
  'pattern',
  'image',
  'marker',
  'style',
]);
const svgNamespace = 'http://www.w3.org/2000/svg',
  xlinkNamespace = 'http://www.w3.org/1999/xlink';
export interface SvgEvidence {
  rasters: Buffer[];
}
function staticCss(value: string, context: 'stylesheet' | 'declarationList'): void {
  if (value.length > 256 * 1024 || /[\\&]/.test(value)) throw Error('preview-svg-unsupported');
  let tree;
  try {
    tree = parseCss(value, { context, parseCustomProperty: true });
  } catch {
    throw Error('preview-svg-invalid');
  }
  walkCss(tree, (node) => {
    if (
      node.type === 'Atrule' ||
      node.type === 'Raw' ||
      (node.type === 'Url' && !/^#[A-Za-z_][\w.-]{0,127}$/.test(node.value)) ||
      (node.type === 'Declaration' && /^(animation|transition)(-|$)/i.test(node.property))
    )
      throw Error('preview-svg-unsupported');
  });
}
/** Fail closed on active/foreign markup, external CSS/refs, entities and nested SVG data. */
export function staticSvgEvidence(bytes: Uint8Array): SvgEvidence {
  if (bytes.byteLength > 10 * 1024 * 1024) throw Error('preview-input-limit');
  const xml = new TextDecoder('utf-8', { fatal: true }).decode(bytes);
  if (/<!DOCTYPE|<!ENTITY|<\?|<!\[CDATA\[/i.test(xml.replace(/^\s*<\?xml\s[^?]*\?>/, '')))
    throw Error('preview-svg-unsupported');
  try {
    SyntaxValidator.validate(xml, {
      multipleRoots: false,
      allowBooleanAttributes: false,
      invalidCharSequence: { comment: true, tagValue: true, attrLt: true },
      docType: { maxEntityCount: 0, maxEntitySize: 0 },
    });
  } catch {
    throw Error('preview-svg-invalid');
  }
  const tree = new XMLParser({
    ignoreAttributes: false,
    preserveOrder: true,
    processEntities: false,
    parseTagValue: false,
    parseAttributeValue: false,
    maxNestedTags: 64,
  }).parse(xml) as Array<Record<string, unknown>>;
  const roots = tree.filter((node) =>
    Object.keys(node).some((key) => ![':@', '#text'].includes(key) && !key.startsWith('?')),
  );
  if (roots.length !== 1 || !Object.hasOwn(roots[0]!, 'svg')) throw Error('preview-svg-unsupported');
  const rootAttrs = roots[0]![':@'] as Record<string, string> | undefined;
  if (rootAttrs?.['@_xmlns'] !== svgNamespace) throw Error('preview-svg-unsupported');
  const rasters: Buffer[] = [];
  let nodes = 0,
    dataBytes = 0;
  const stack = [...tree];
  while (stack.length) {
    const node = stack.pop()!;
    if (++nodes > 100_000) throw Error('preview-svg-complexity-limit');
    const attrs = (node[':@'] ?? {}) as Record<string, string>;
    for (const [raw, value] of Object.entries(attrs)) {
      const key = raw.slice(2);
      if (key === 'xmlns') {
        if (value !== svgNamespace) throw Error('preview-svg-unsupported');
        continue;
      }
      if (key === 'xmlns:xlink') {
        if (value !== xlinkNamespace) throw Error('preview-svg-unsupported');
        continue;
      }
      if (key === 'style') {
        staticCss(value, 'declarationList');
        continue;
      }
      if (
        key.toLowerCase().startsWith('on') ||
        key === 'xml:base' ||
        (key.includes(':') && key !== 'xlink:href' && key !== 'xml:space')
      )
        throw Error('preview-svg-unsupported');
      if (key === 'href' || key === 'xlink:href') {
        if (/^#[A-Za-z_][\w.-]{0,127}$/.test(value)) continue;
        const match = /^data:image\/(png|jpeg|webp);base64,([A-Za-z0-9+/]+={0,2})$/.exec(value);
        if (!match || !Object.hasOwn(node, 'image')) throw Error('preview-svg-unsupported');
        const raster = Buffer.from(match[2]!, 'base64');
        dataBytes += raster.length;
        if (raster.length > 2 * 1024 * 1024 || dataBytes > 8 * 1024 * 1024 || rasters.length >= 32)
          throw Error('preview-svg-raster-limit');
        rasters.push(raster);
        continue;
      }
      // All URL-bearing presentation attrs must be plain same-document fragments.
      if (/url\s*\(/i.test(value) && !/^url\(#[A-Za-z_][\w.-]{0,127}\)$/.test(value))
        throw Error('preview-svg-unsupported');
      if (value.includes('\\') || /@import|javascript:|file:|https?:|data:/i.test(value))
        throw Error('preview-svg-unsupported');
    }
    for (const [tag, children] of Object.entries(node)) {
      if (tag === ':@' || tag === '#text' || tag.startsWith('?')) continue;
      if (!tags.has(tag)) throw Error('preview-svg-unsupported');
      if (tag === 'style') {
        if (!Array.isArray(children) || children.some((child) => Object.keys(child).some((key) => key !== '#text')))
          throw Error('preview-svg-unsupported');
        staticCss(children.map((child) => String(child['#text'] ?? '')).join(''), 'stylesheet');
      }
      if (Array.isArray(children)) stack.push(...children);
    }
  }
  return { rasters };
}
