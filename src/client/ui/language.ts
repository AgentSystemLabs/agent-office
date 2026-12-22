import { providers } from './i18n/providers';
import { base } from './i18n/base';
import { desk } from './i18n/desk';
import { people } from './i18n/people';
import { office } from './i18n/office';
import { project } from './i18n/project';
import { promptLabels } from './i18n/promptLabels';
import { labels } from './i18n/labels';
import { world } from './i18n/world';

const KEY = 'agent-office-language';
const dictionary = new Map(Object.entries({ ...base, ...desk, ...people, ...project, ...office, ...world, ...labels, ...promptLabels, ...providers }));
let chinese = typeof document !== 'undefined';
try { if (localStorage.getItem(KEY) === 'en') chinese = false; } catch { /* storage can be disabled */ }
export const zh = () => chinese;

/** Only authored interface strings go through this function. Never scan live DOM or terminal data. */
export function t(source: string): string {
  if (!chinese) return source;
  const key = source.trim();
  const exact = dictionary.get(key);
  if (exact) return source.replace(key, () => exact);
  const label = /^([^\p{L}\p{N}]*)([A-Z].*)$/u.exec(key);
  const translated = label && dictionary.get(label[2]);
  return label && translated ? source.replace(key, () => label[1] + translated) : source;
}

/** Tagged templates translate the surrounding phrase only. User content and identifiers are
 * inserted once after translation, without HTML parsing, string matching or further substitution. */
export function ui(parts: string | TemplateStringsArray, ...values: unknown[]): string {
  if (typeof parts === 'string') return t(parts);
  const original = () => parts.reduce((s, text, i) => s + (i ? String(values[i - 1]) : '') + text, '');
  if (!chinese) return original();
  const key = parts.reduce((s, text, i) => s + (i ? '{' + (i - 1) + '}' : '') + text, '');
  if (!dictionary.has(key.trim())) return original();
  return t(key).replace(/\{(\d+)\}/g, (_, i) => String(values[Number(i)]));
}

/** Process the fixed markup before any dynamic data has been rendered. */
export function installLanguageSwitch() {
  document.documentElement.lang = zh() ? 'zh-TW' : 'en';
  if (!zh()) {
    // First paint is Traditional Chinese. Only fixed, explicitly marked markup has a translation.
    for (const el of document.querySelectorAll<HTMLElement>('[data-en-text]')) {
      if (el.firstChild?.nodeType === Node.TEXT_NODE) el.firstChild.nodeValue = el.dataset.enText!;
    }
    for (const attr of ['title','aria-label','placeholder']) {
      for (const el of document.querySelectorAll('[data-en-' + attr + ']')) el.setAttribute(attr, el.getAttribute('data-en-' + attr)!);
    }
  }
  const button = document.createElement('button');
  button.type = 'button';
  button.className = 'btn language-switch';
  button.textContent = zh() ? 'English' : '繁體中文';
  button.title = zh() ? '切換語言，辦公室會重新載入，員工繼續執行' : 'Switch language and reload the office. Workers keep running.';
  button.addEventListener('click', () => {
    try { localStorage.setItem(KEY, zh() ? 'en' : 'zh-TW'); }
    catch { button.title = '請允許此網站儲存語言選項 / Allow site storage'; return; }
    location.reload();
  });
  const dock = document.querySelector('.topbar #dock');
  if (dock) dock.before(button);
  else document.querySelector('.lite-bar')?.append(button);
}
