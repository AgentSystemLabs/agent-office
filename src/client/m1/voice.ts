import { listen, speechSupport, type Listening } from '../ui/speech';
import { localVoice } from './local-voice';

export function voiceInput(notice: (msg: string) => void, paste: (text: string) => void) {
  let current: Listening | undefined,
    permitted = false;
  const draft = document.getElementById('draft') as HTMLTextAreaElement;
  function insert(text: string) {
    draft.setRangeText(text, draft.selectionStart, draft.selectionEnd, 'end');
    draft.dispatchEvent(new Event('input'));
  }
  const local = localVoice(notice, insert, () => current?.abort());
  for (const id of ['speakDraft', 'speakTerm']) {
    const button = document.getElementById(id)!;
    button.onclick = () => {
      if (current) {
        current.stop();
        return;
      }
      if (speechSupport() !== 'ok') {
        notice('此浏览器暂不支持语音输入，可直接使用键盘。');
        return;
      }
      local.cancel();
      if (
        !permitted &&
        !confirm('语音识别由浏览器提供，音频可能发送给浏览器服务商。只填入文字，由你确认发送。开始听写？')
      )
        return;
      permitted = true;
      let done = false;
      button.textContent = '停止听写';
      button.setAttribute('aria-pressed', 'true');
      const listening = listen(
        {
          interim() {},
          said(text) {
            if (id === 'speakTerm') paste(text);
            else insert(text);
          },
          end(problem) {
            done = true;
            current = undefined;
            button.textContent = '语音输入';
            button.setAttribute('aria-pressed', 'false');
            if (problem) notice('语音识别中断，请检查麦克风和浏览器权限。');
          },
        },
        { lang: 'zh-CN' },
      );
      if (!done) current = listening;
    };
  }
  return {
    cancel() {
      local.cancel();
      current?.abort();
    },
  };
}
