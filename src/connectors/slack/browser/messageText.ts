import type { SlackMessageJson } from './shapes';

type ObjectValue = Record<string, unknown>;
const object = (v: unknown): v is ObjectValue => !!v && typeof v === 'object' && !Array.isArray(v);
const plain = (s: string) => s.replaceAll('&', '&amp;').replaceAll('<', '&lt;').replaceAll('>', '&gt;');

function readBlocks(blocks: unknown[]) {
  let budget = 500,
    invalid = false;
  const part = (value: unknown, depth = 0): string => {
    if (--budget < 0 || depth > 6 || !object(value)) {
      invalid = true;
      return '';
    }
    const v = value;
    const children = (list: unknown, sep: string) => {
      if (!Array.isArray(list) || list.length > budget) {
        invalid = true;
        return '';
      }
      return list
        .map((child) => part(child, depth + 1))
        .filter(Boolean)
        .join(sep);
    };
    switch (v.type) {
      case 'rich_text':
      case 'rich_text_list':
        return children(v.elements, '\n');
      case 'rich_text_section':
      case 'rich_text_quote':
      case 'rich_text_preformatted':
        return children(v.elements, '');
      case 'section':
        return [v.text ? part(v.text, depth + 1) : '', v.fields ? children(v.fields, '\n') : '']
          .filter(Boolean)
          .join('\n');
      case 'header':
        return part(v.text, depth + 1);
      case 'mrkdwn':
        if (typeof v.text === 'string') return v.text;
        break;
      case 'plain_text':
      case 'text':
      case 'link':
        if (typeof v.text === 'string') return plain(v.text);
        break;
      case 'user':
        if (typeof v.user_id === 'string' && /^[UW][A-Z0-9]+$/.test(v.user_id)) return '<@' + v.user_id + '>';
        break;
      case 'channel':
        if (typeof v.channel_id === 'string' && /^[CG][A-Z0-9]+$/.test(v.channel_id)) return '<#' + v.channel_id + '>';
        break;
      case 'emoji':
        if (typeof v.name === 'string' && /^[\w+-]{1,80}$/.test(v.name)) return ':' + v.name + ':';
        break;
      case 'actions':
      case 'divider':
      case 'image':
      case 'context':
        return '';
    }
    invalid = true;
    return '';
  };
  const lines = blocks.map((block) => part(block)).filter(Boolean);
  return invalid ? undefined : lines;
}

function readAttachments(attachments: unknown[]) {
  const lines: string[] = [];
  for (const a of attachments) {
    if (!object(a)) return undefined;
    if (a.is_app_unfurl || a.is_msg_unfurl || a.original_url || a.from_url) continue;
    const text = typeof a.text === 'string' && a.text.trim() ? a.text : a.fallback;
    if (typeof text === 'string' && text.trim() && !lines.includes(text)) lines.push(text);
  }
  return lines;
}

/** Interpret only authored content, never controls, preview cards or embedded URLs. */
export function messageText(m: SlackMessageJson) {
  if (m.text?.trim()) return { text: m.text };
  const blocks = m.blocks ?? [],
    attachments = m.attachments ?? [];
  if (!Array.isArray(blocks) || !Array.isArray(attachments) || blocks.length > 100 || attachments.length > 100)
    return { text: '', incomplete: true };
  const authored = readBlocks(blocks);
  const lines = authored?.length === 0 ? readAttachments(attachments) : authored;
  if (!lines) return { text: '', incomplete: true };
  const text = lines.join('\n').trim();
  const missing = m.text === undefined || blocks.length > 0 || attachments.length > 0;
  const uncertain = !text && missing && !m.files?.length && !m.subtype;
  if (uncertain || text.length > 200000) return { text: '', incomplete: true };
  return text ? { text, structured: true } : { text: '' };
}
