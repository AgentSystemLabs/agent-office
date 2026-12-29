import { cleanSpoken } from '../ui/speech';

const rate = 16_000;
const seconds = 30;
type Job = { controller: AbortController; stop?: () => void };

async function record(job: Job) {
  const { signal } = job.controller;
  const stream = await navigator.mediaDevices.getUserMedia({ audio: { channelCount: 1 } });
  const release = () => stream.getTracks().forEach((track) => track.stop());
  let timer: ReturnType<typeof setTimeout> | undefined;
  try {
    signal.throwIfAborted();
    const recorder = new MediaRecorder(stream);
    const chunks: Blob[] = [];
    return await new Promise<Blob>((resolve, reject) => {
      recorder.ondataavailable = (event) => chunks.push(event.data);
      recorder.onstop = () => resolve(new Blob(chunks));
      recorder.onerror = () => reject();
      for (const track of stream.getAudioTracks()) track.onended = () => reject();
      recorder.start();
      job.stop = () => {
        if (recorder.state === 'recording') recorder.stop();
        release();
      };
      signal.addEventListener('abort', job.stop, { once: true });
      timer = setTimeout(job.stop, seconds * 1000);
    });
  } finally {
    clearTimeout(timer);
    if (job.stop) signal.removeEventListener('abort', job.stop);
    job.stop = undefined;
    release();
  }
}

async function decode(clip: Blob, wav: boolean, signal: AbortSignal) {
  if (!clip.size || clip.size > 12 * 1024 * 1024) throw Error();
  const bytes = await clip.arrayBuffer();
  signal.throwIfAborted();
  if (wav) {
    const header = new DataView(bytes);
    if (header.getUint32(0) !== 0x52494646 || header.getUint32(8) !== 0x57415645) throw Error(); // RIFF + WAVE
  }
  const audio = await new OfflineAudioContext(1, 1, rate).decodeAudioData(bytes);
  signal.throwIfAborted();
  if (!audio.length || (wav && audio.length > rate * seconds)) throw Error();
  // A microphone recording can include a final, padded codec frame.
  const length = Math.min(audio.length, rate * seconds);
  const channels = Array.from({ length: audio.numberOfChannels }, (_, i) => audio.getChannelData(i));
  const pcm = new DataView(new ArrayBuffer(length * 2));
  for (let i = 0; i < length; i++) {
    let sum = 0;
    for (const samples of channels) sum += samples[i];
    const sample = Math.max(-1, Math.min(1, sum / channels.length));
    pcm.setInt16(i * 2, Math.round(sample * (sample < 0 ? 32768 : 32767)), true);
  }
  return pcm.buffer;
}

export function localVoice(notice: (message: string) => void, insert: (text: string) => void, stopBrowser: () => void) {
  const button = document.getElementById('localDraft') as HTMLButtonElement;
  const input = document.getElementById('voiceFile') as HTMLInputElement;
  let current: Job | undefined;
  let picker: 'open' | 'stale' | undefined;

  function reset() {
    current = undefined;
    button.textContent = '本机听写';
    button.setAttribute('aria-pressed', 'false');
  }
  function cancel() {
    if (picker === 'open') picker = 'stale';
    current?.controller.abort();
    reset();
  }
  async function start(file?: File) {
    if (button.disabled) return;
    cancel();
    stopBrowser();
    const job: Job = { controller: new AbortController() };
    current = job;
    const { signal } = job.controller;
    button.setAttribute('aria-pressed', 'true');
    button.textContent = file ? '取消识别' : '停止听写';
    let problem = file ? '请选择 30 秒内、12 MB 以内的有效 WAV 文件。' : '无法录音，请检查麦克风和浏览器权限。';
    try {
      const clip = file ?? (await record(job));
      signal.throwIfAborted();
      button.textContent = '取消识别';
      const body = await decode(clip, !!file, signal);
      signal.throwIfAborted();
      problem = '本机语音识别未成功，请稍后重试。';
      const response = await fetch('/api/dictate', {
        method: 'POST',
        headers: { 'Content-Type': 'application/octet-stream' },
        redirect: 'error',
        signal,
        body,
      });
      const result = await response.json();
      if (signal.aborted || button.disabled) return;
      const text = typeof result?.text === 'string' ? cleanSpoken(result.text) : '';
      if (response.ok && result?.ok === true && text) insert(text);
      else notice(typeof result?.error === 'string' ? result.error : problem);
    } catch {
      if (!signal.aborted) notice(problem);
    } finally {
      if (current === job) reset();
    }
  }
  button.onclick = () => {
    if (!current) return start();
    if (current.stop) current.stop();
    else cancel();
  };
  input.onclick = () => {
    cancel();
    stopBrowser();
    picker = 'open';
  };
  input.oncancel = () => {
    picker = undefined;
  };
  input.onchange = () => {
    const file = input.files?.[0];
    input.value = '';
    const stale = picker === 'stale';
    picker = undefined;
    if (file && !stale && !input.disabled) return start(file);
  };
  return { cancel };
}
