import type { Net } from '../../net';
import { store } from '../../state';
import { toast } from '../dom';
import { requestReceipt, type WorkerSubmission } from './queue-receipt';
import { bi } from './api';

/** Preserve every submitted character. Reject overflow with the draft still in the form. */
export function promptCheck(input: HTMLTextAreaElement, text: string, allowEmpty = false) {
  const warning = !allowEmpty && !text.trim() ? bi('請輸入工作指示。', 'Enter a task.') :
    text.length > 20000 ? bi('工作指示連同背景資料最多 20,000 個字元。請分段送出。', 'Limit the prompt and context to 20,000 characters.') : '';
  input.setCustomValidity(warning);
  if (!warning) return true;
  input.addEventListener('input', () => input.setCustomValidity(''), {once:true});
  return input.reportValidity();
}

export type Submission = void | boolean | Promise<boolean>;

export function sendWorker(net: Net, message: WorkerSubmission): Submission {
  if (!store.project?.nativeCodex && message.t !== 'worker.profile' && !(message.t === 'worker.spawn' && message.profile)) return net.send(message);
  return requestReceipt(net, message).then(saved => {
    if (saved === undefined) toast(bi('無法確認是否已接受工作。已保留輸入，請先核對員工與未送出的指示，再決定是否重試。', 'Acceptance not confirmed. Draft kept. Check the desk and pending instructions before retrying.'), 'warn');
    return saved === true;
  });
}

/** Keep the modal's close button and Esc usable while a local write is in progress. */
export function finishSubmission(form: HTMLFormElement, close: () => void, result: Submission) {
  if (result === false) return;
  if (!result || result === true) return close();
  const body = form.querySelector<HTMLElement>('.body')!;
  const submit = form.querySelector<HTMLButtonElement>('footer button[type=submit]')!;
  const draft = form.querySelector('textarea')!;
  const text = draft.value;
  body.inert = submit.disabled = true;
  form.setAttribute('aria-busy', 'true');
  void result.then(accepted => {
    if (accepted && text === draft.value) close();
  }).catch(() => {
    toast(bi('無法確認是否已接受工作，請先核對員工狀態。', 'Check the desk before retrying.'), 'warn');
  }).finally(() => {
    form.removeAttribute('aria-busy');
    body.inert = submit.disabled = false;
    if (form.isConnected && !form.closest('[inert]')) draft.focus();
  });
}
