import { accessText } from './ui/access-language';

// An invite link, /join#<token>: make your own account, then walk in. The token rides in the
// fragment, so it never reaches a server log or a Referer header.
const $ = <T extends HTMLElement>(id: string) => document.getElementById(id) as T;
const token = location.hash.slice(1);
const form = $<HTMLFormElement>('form');
const name = $<HTMLInputElement>('name');
const password = $<HTMLInputElement>('password');
const again = $<HTMLInputElement>('again');
const submit = $<HTMLButtonElement>('submit');
const error = $('error');

function fail(msg: string) {
  accessText($('sub'), '');
  form.hidden = true;
  accessText(error, msg);
  $('login').hidden = false;
}

async function post(body: Record<string, unknown>): Promise<{ ok: boolean; body: any }> {
  const res = await fetch('/api/join', { method: 'POST', headers: { 'content-type': 'application/json' }, body: JSON.stringify({ token, ...body }) });
  return { ok: res.ok, body: await res.json().catch(() => ({})) };
}

async function peek() {
  if (!token) return fail('This link is missing its invite code. Ask whoever sent it for the whole link.');
  try {
    const r = await post({ peek: true });
    if (!r.ok) return fail(r.body.error ?? 'This invite link does not work.');
    const { name: invited, role, by, project } = r.body as { name?: string; role: string; by: string; project: string };
    accessText($('title'), `Join the ${project} office`, `加入 ${project} 辦公室`);
    const sub = $('sub');
    const invite = document.createTextNode('');
    sub.replaceChildren(invite);
    accessText(invite, `${by} invited you${role === 'admin' ? ' as an ' : '. '}`, `${by} 邀請您加入${role === 'admin' ? '並擔任' : '。'}`);
    if (role === 'admin') {
      const pill = document.createElement('span');
      pill.className = 'role';
      accessText(pill, 'admin', '管理員');
      sub.append(pill);
    }
    const make = document.createTextNode('');
    sub.append(make);
    accessText(make, (role === 'admin' ? '.' : '') + ' Make your own account to come in.', (role === 'admin' ? '。' : '') + '請建立個人帳號。');
    if (invited) {
      name.value = invited;
      name.readOnly = true;
      name.setAttribute('title', '');
      accessText(name.getAttributeNode('title')!, 'The name you were invited under', '邀請信指定的姓名');
    }
    form.hidden = false;
    (invited ? password : name).focus();
  } catch {
    fail('Server unreachable.');
  }
}

form.addEventListener('submit', async (e) => {
  e.preventDefault();
  accessText(error, '');
  if (password.value !== again.value) {
    accessText(error, "Those passwords don't match");
    again.select();
    return;
  }
  submit.disabled = true;
  try {
    const r = await post({ name: name.value.trim(), password: password.value });
    if (!r.ok) {
      accessText(error, r.body.error ?? 'Could not make your account');
      return;
    }
    try {
      localStorage.setItem('agent-office.login-name', r.body.name);
    } catch {
      // storage blocked
    }
    location.replace('/');
  } catch {
    accessText(error, 'Server unreachable');
  } finally {
    submit.disabled = false;
  }
});

void peek();
