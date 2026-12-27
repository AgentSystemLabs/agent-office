import type { CustomBoardDef } from '../../shared/protocol';
import type { Net } from '../net';
import { store } from '../state';
import { h, openModal, toast } from './dom';

/** The "Configure <board>" dialog: a board's config fields (URL, email, token, JQL...). */
export function openBoardConfig(boardId: string, net: Net, onSaved?: () => void) {
  const currentFloor = store.currentFloor();
  const floorId = store.floor ?? currentFloor?.id ?? '';
  const st = store.customBoards.get(boardId);
  const def: CustomBoardDef = st?.def ?? {
    id: boardId,
    label: 'Board',
    icon: '🎯',
    configFields: [
      { key: 'boardUrl', label: 'Board URL', type: 'url', placeholder: 'https://...', required: true },
      { key: 'email', label: 'Email / Username', type: 'text', placeholder: 'user@example.com' },
      { key: 'apiToken', label: 'API Token / Secret', type: 'password', placeholder: 'API token' },
      { key: 'jql', label: 'Query / Filter (optional)', type: 'text', placeholder: 'Filter query' },
    ],
  };

  const body = h('div.body');
  const close = h('button.btn.close', { 'aria-label': 'Close' }, '✕');
  const saveBtn = h('button.btn.primary', { type: 'button' }, 'Save & Sync');
  const msgEl = h('p.setting-note', { style: 'margin:8px 0;' });

  const el = h(
    'div.modal',
    { role: 'dialog', 'aria-label': `Configure ${def.label}`, style: 'width:min(600px,95vw);' },
    h('header', {}, h('h2', {}, `⚙️ Configure ${def.label}`), close),
    body,
    h('footer', {}, msgEl, saveBtn),
  );

  const inputs = new Map<string, HTMLInputElement>();
  const fields = def.configFields || [];

  for (const f of fields) {
    const inp = h('input', {
      type: f.type || 'text',
      placeholder: f.placeholder || '',
      'aria-label': f.label,
      style: 'flex:1;min-width:0;box-sizing:border-box;',
    }) as HTMLInputElement;
    inputs.set(f.key, inp);
    const inputRow = h(
      'div',
      { style: 'display:flex;gap:8px;align-items:center;' },
      inp,
      ...(/^https:\/\//.test(f.helpUrl || '')
        ? [
            h(
              'a.btn',
              {
                href: f.helpUrl,
                target: '_blank',
                rel: 'noopener noreferrer',
                style: 'flex:none;font-size:12px;padding:6px 10px;text-decoration:none;',
              },
              f.helpLabel || '↗',
            ),
          ]
        : []),
    );
    body.append(h('div', { style: 'margin-bottom:12px;' }, h('label', { style: 'font-weight:600;font-size:13px;' }, f.label, f.required ? ' *' : ''), inputRow));
  }

  fetch(`/api/boards/config?board=${encodeURIComponent(boardId)}&floor=${encodeURIComponent(floorId)}`)
    .then((r) => (r.ok ? r.json() : null))
    .then((d) => {
      const cfg = d?.config || {};
      for (const [key, inp] of inputs) {
        if (cfg[key]) inp.value = String(cfg[key]);
      }
    })
    .catch(() => {});

  saveBtn.addEventListener('click', async () => {
    saveBtn.disabled = true;
    saveBtn.textContent = 'Saving…';
    msgEl.textContent = '';

    const config: Record<string, string> = {};
    for (const [key, inp] of inputs) {
      config[key] = inp.value.trim();
    }

    try {
      const res = await fetch(`/api/boards/config?board=${encodeURIComponent(boardId)}&floor=${encodeURIComponent(floorId)}`, {
        method: 'POST',
        headers: { 'Content-Type': 'application/json' },
        body: JSON.stringify({ config }),
      });
      if (!res.ok) {
        const err = await res.json().catch(() => ({ error: res.statusText }));
        throw new Error(err.error || 'Failed to save configuration');
      }
      toast(`${def.label} configuration saved. Refreshing…`, 'info');
      modal.close();
      onSaved?.();
    } catch (err) {
      msgEl.textContent = (err as Error).message;
      msgEl.style.color = '#c62828';
      saveBtn.disabled = false;
      saveBtn.textContent = 'Save & Sync';
    }
  });

  const modal = openModal(el, { doing: `configuring ${def.label}` });
  close.addEventListener('click', () => modal.close());
}
