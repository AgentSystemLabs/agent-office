export interface AdfMediaResolver {
  /** URL to serve a Jira media attachment by its filename/uuid, for images shown inline. */
  mediaUrl?: (media: { id?: string; filename?: string; url?: string }) => string | undefined;
}

export function adfToMarkdown(doc: unknown, media?: AdfMediaResolver): string {
  if (!doc) return '';
  if (typeof doc === 'string') return doc;
  if (typeof doc !== 'object') return String(doc);

  const node = doc as {
    type?: string;
    content?: unknown[];
    text?: string;
    marks?: Array<{ type: string; attrs?: Record<string, unknown> }>;
    attrs?: Record<string, unknown>;
  };

  if (node.type === 'text') {
    let txt = node.text || '';
    if (Array.isArray(node.marks)) {
      for (const m of node.marks) {
        if (m.type === 'strong') txt = `**${txt}**`;
        else if (m.type === 'em') txt = `*${txt}*`;
        else if (m.type === 'strike') txt = `~~${txt}~~`;
        else if (m.type === 'code') txt = `\`${txt}\``;
        else if (m.type === 'link' && m.attrs?.href) txt = `[${txt}](${m.attrs.href})`;
      }
    }
    return txt;
  }

  if (node.type === 'hardBreak') return '\n';
  if (node.type === 'rule') return '\n---\n\n';
  if (node.type === 'mention') return String(node.attrs?.text || node.attrs?.id || '');

  if (node.type === 'mediaSingle' || node.type === 'media') {
    const child = node.type === 'mediaSingle' && Array.isArray(node.content) ? (node.content[0] as { attrs?: Record<string, unknown> } | undefined) : node;
    const attrs = child?.attrs || node.attrs || {};
    const url = typeof attrs.url === 'string' ? attrs.url : undefined;
    const id = typeof attrs.id === 'string' ? attrs.id : undefined;
    const filename = typeof attrs.alt === 'string' ? attrs.alt : undefined;
    const src = url || media?.mediaUrl?.({ id, filename, url }) || (id ? media?.mediaUrl?.({ id }) : undefined);
    if (!src) return '';
    const alt = filename || attrs.alt || 'attachment';
    return `![${String(alt)}](${src})`;
  }

  const children = Array.isArray(node.content) ? node.content.map((c) => adfToMarkdown(c, media)) : [];

  switch (node.type) {
    case 'doc':
      return children.join('\n\n').trim();

    case 'paragraph':
      return children.join('');

    case 'heading': {
      const level = Number(node.attrs?.level) || 1;
      const prefix = '#'.repeat(Math.min(6, Math.max(1, level)));
      return `${prefix} ${children.join('')}`;
    }

    case 'bulletList':
      return children.map((item) => `- ${item.trim()}`).join('\n');

    case 'orderedList':
      return children.map((item, idx) => `${idx + 1}. ${item.trim()}`).join('\n');

    case 'listItem':
      return children.join('\n');

    case 'codeBlock': {
      const lang = typeof node.attrs?.language === 'string' ? node.attrs.language : '';
      return `\`\`\`${lang}\n${children.join('')}\n\`\`\``;
    }

    case 'blockquote':
      return children.map((line) => `> ${line}`).join('\n');

    case 'panel': {
      const panelType = node.attrs?.panelType || 'info';
      return `> **[${panelType}]** ${children.join('\n> ')}`;
    }

    default:
      return children.join('');
  }
}
