import { expect, it } from 'vitest';
import { emailHtmlShape, renderEmailMarkdown } from './emailMarkup';

// Value: protects=the comparison of Brief's mail body with the form that Gmail's compose page returns;
// fails_when=a wrapper, a line break, a character reference or a CSS form makes an equal body different, or a
// changed body equal; why_new=real Gmail read-backs of 2026-12-15 (paragraphs and a table); seam=emailHtmlShape
it("gives Gmail's form of a body the shape of Brief's own body", () => {
  // The exact bodies of a real send: what Brief wrote and what Gmail returned.
  const own =
    '<p style="margin:0 0 12px">Test D2 has a table below.</p>\n<table style="border-collapse:collapse">\n<thead>\n<tr>\n<th>Name</th>\n<th>Qty</th>\n<th>Note</th>\n</tr>\n</thead>\n<tbody>\n<tr>\n<td>Apples</td>\n<td>3</td>\n<td>red &#x26; green</td>\n</tr>\n<tr>\n<td></td>\n<td></td>\n<td></td>\n</tr>\n</tbody>\n</table>';
  const gmail =
    '<div dir="ltr"><div><p style="margin:0px 0px 12px">Test D2 has a table below.</p>\r\n<table style="border-collapse:collapse">\r\n<thead>\r\n<tr>\r\n<th>Name</th>\r\n<th>Qty</th>\r\n<th>Note</th>\r\n</tr>\r\n</thead>\r\n<tbody>\r\n<tr>\r\n<td>Apples</td>\r\n<td>3</td>\r\n<td>red &amp; green</td>\r\n</tr>\r\n<tr>\r\n<td></td>\r\n<td></td>\r\n<td></td>\r\n</tr>\r\n</tbody></table></div></div>\r\n';
  expect(emailHtmlShape(gmail)).toBe(emailHtmlShape(own));
});

it('keeps a changed body different', () => {
  const rendered = renderEmailMarkdown('One **two** three.\n\n> Quote\n\n```\na\n\nb\n```');
  if (rendered.kind !== 'ok') throw Error('fixture render failed');
  const shape = emailHtmlShape(rendered.html);
  const wrap = (html: string): string => `<div dir="ltr"><div>${html}</div></div>\r\n`;
  expect(emailHtmlShape(wrap(rendered.html))).toBe(shape);
  // Text, markup, an attribute, a line inside `pre`, and an element beside the wrapper each change the shape.
  expect(emailHtmlShape(wrap(rendered.html.replace('three', 'four')))).not.toBe(shape);
  expect(emailHtmlShape(wrap(rendered.html.replace('<strong>two</strong>', 'two')))).not.toBe(shape);
  expect(emailHtmlShape(wrap(rendered.html.replace('<blockquote', '<blockquote title="x"')))).not.toBe(shape);
  expect(emailHtmlShape(wrap(rendered.html.replace('a\n\nb', 'a\nb')))).not.toBe(shape);
  expect(emailHtmlShape(wrap(rendered.html) + '<p>Added</p>')).not.toBe(shape);
  expect(emailHtmlShape(`<div dir="ltr" onclick="x()"><div>${rendered.html}</div></div>`)).not.toBe(shape);
});
