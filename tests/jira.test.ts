import { test } from 'node:test';
import assert from 'node:assert';
import { parseJiraBoardUrl } from '../src/server/jira/url.js';
import { adfToMarkdown } from '../src/server/jira/adf.js';
import { getAuthHeader } from '../src/server/jira/jira-client.js';
import { JiraBoardAdapter } from '../src/server/jira/adapter.js';

test('parseJiraBoardUrl parses cloud and server Jira board URLs', () => {
  const cloud = parseJiraBoardUrl('https://my-team.atlassian.net/jira/software-projects/PROJ/boards/42');
  assert.ok(cloud);
  assert.strictEqual(cloud.origin, 'https://my-team.atlassian.net');
  assert.strictEqual(cloud.boardId, 42);
  assert.strictEqual(cloud.projectKey, 'PROJ');

  const serverRapid = parseJiraBoardUrl('https://jira.internal.corp/secure/RapidBoard.jspa?rapidView=99&projectKey=CORE');
  assert.ok(serverRapid);
  assert.strictEqual(serverRapid.origin, 'https://jira.internal.corp');
  assert.strictEqual(serverRapid.boardId, 99);
  assert.strictEqual(serverRapid.projectKey, 'CORE');

  const serverProjects = parseJiraBoardUrl('https://jira.internal.corp/projects/DEV/boards/12');
  assert.ok(serverProjects);
  assert.strictEqual(serverProjects.origin, 'https://jira.internal.corp');
  assert.strictEqual(serverProjects.boardId, 12);
  assert.strictEqual(serverProjects.projectKey, 'DEV');

  assert.strictEqual(parseJiraBoardUrl(''), null);
  assert.strictEqual(parseJiraBoardUrl('not-a-url'), null);
});

test('adfToMarkdown converts Atlassian Document Format to Markdown', () => {
  const adfDoc = {
    type: 'doc',
    version: 1,
    content: [
      {
        type: 'heading',
        attrs: { level: 2 },
        content: [{ type: 'text', text: 'User Story Requirements' }],
      },
      {
        type: 'paragraph',
        content: [
          { type: 'text', text: 'As a user, I want ' },
          { type: 'text', text: 'login', marks: [{ type: 'strong' }] },
          { type: 'text', text: ' to be ' },
          { type: 'text', text: 'secure', marks: [{ type: 'em' }] },
          { type: 'text', text: ' and check ' },
          { type: 'text', text: 'docs', marks: [{ type: 'link', attrs: { href: 'https://example.com' } }] },
        ],
      },
      {
        type: 'bulletList',
        content: [
          { type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'First criterion' }] }] },
          { type: 'listItem', content: [{ type: 'paragraph', content: [{ type: 'text', text: 'Second criterion' }] }] },
        ],
      },
      {
        type: 'codeBlock',
        attrs: { language: 'json' },
        content: [{ type: 'text', text: '{"auth": true}' }],
      },
    ],
  };

  const md = adfToMarkdown(adfDoc);
  assert.ok(md.includes('## User Story Requirements'));
  assert.ok(md.includes('**login**'));
  assert.ok(md.includes('*secure*'));
  assert.ok(md.includes('[docs](https://example.com)'));
  assert.ok(md.includes('- First criterion'));
  assert.ok(md.includes('- Second criterion'));
  assert.ok(md.includes('```json'));

  // Plain string pass-through
  assert.strictEqual(adfToMarkdown('Plain text description'), 'Plain text description');
});

test('getAuthHeader builds Basic and Bearer auth headers', () => {
  const basic = getAuthHeader('alice@example.com', 'my-api-token');
  assert.ok(basic?.startsWith('Basic '));
  const decoded = Buffer.from(basic.replace('Basic ', ''), 'base64').toString('utf8');
  assert.strictEqual(decoded, 'alice@example.com:my-api-token');

  const bearer = getAuthHeader('', 'personal-access-token');
  assert.strictEqual(bearer, 'Bearer personal-access-token');

  assert.strictEqual(getAuthHeader(undefined, undefined), undefined);
});

test('adfToMarkdown shows images from mediaSingle and media nodes', () => {
  const media = { mediaUrl: (m: { id?: string; filename?: string }) => (m.id ? `/api/boards/attachment?board=jira&id=${m.id}` : undefined) };
  const doc = {
    type: 'doc',
    content: [
      { type: 'paragraph', content: [{ type: 'text', text: 'See the diagram:' }] },
      {
        type: 'mediaSingle',
        attrs: { layout: 'align-start' },
        content: [{ type: 'media', attrs: { type: 'file', id: '502437', alt: 'flow.png' } }],
      },
      { type: 'media', attrs: { type: 'external', url: 'https://example.com/x.png' } },
    ],
  };
  const md = adfToMarkdown(doc, media);
  assert.ok(md.includes('![flow.png](/api/boards/attachment?board=jira&id=502437)'), md);
  assert.ok(md.includes('![attachment](https://example.com/x.png)'), md);
  assert.strictEqual(adfToMarkdown({ type: 'mediaSingle', content: [{ type: 'media', attrs: { type: 'file' } }] }, media), '');
});

test('adfToMarkdown keeps mention text', () => {
  const doc = {
    type: 'doc',
    content: [
      {
        type: 'paragraph',
        content: [
          { type: 'mention', attrs: { id: '712020:abc', text: '@Tsilavo Ratrimo' } },
          { type: 'text', text: ' peux-tu mettre les ids' },
        ],
      },
    ],
  };
  assert.strictEqual(adfToMarkdown(doc), '@Tsilavo Ratrimo peux-tu mettre les ids');
});

test('JiraBoardAdapter defines board metadata and config fields', () => {
  const adapter = new JiraBoardAdapter();
  const def = adapter.getBoardDef();
  assert.strictEqual(def.id, 'jira');
  assert.strictEqual(def.label, 'Jira');
  assert.strictEqual(def.icon, '🎯');
  assert.ok(def.configFields && def.configFields.length >= 3);
  const urlField = def.configFields.find((f) => f.key === 'boardUrl');
  assert.ok(urlField);
  assert.strictEqual(urlField.required, true);
});
