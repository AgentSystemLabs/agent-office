import assert from 'node:assert/strict';
import test, { type TestContext } from 'node:test';
import { localVoice } from '../src/client/m1/local-voice.js';

function setup(t: TestContext) {
  t.mock.timers.enable({ apis: ['setTimeout'] });
  const mic = { setAttribute() {} } as HTMLButtonElement;
  const input = { files: [] as Blob[], value: '', onchange: null! as () => Promise<void> };
  const notices: string[] = [], drafts: string[] = [], rates: number[] = [];
  const requests: { url: string; init: RequestInit }[] = [];
  const track = { stopped: false, stop() { this.stopped = true; }, onended: null! as () => void };
  const stream = { getTracks: () => [track], getAudioTracks: () => [track] };
  const audio = {
    length: 4, numberOfChannels: 2,
    getChannelData: (i: number) => i ? [-1, -1, 0, 1] : [-1, 1, 1, 1],
  };
  let recording = false;
  const mocks = {
    document: { getElementById: (id: string) => id === 'localDraft' ? mic : input },
    navigator: { mediaDevices: { async getUserMedia() { track.stopped = false; return stream; } } },
    MediaRecorder: class {
      ondataavailable!: (event: { data: Blob }) => void;
      onstop!: () => void;
      get state() { return recording ? 'recording' : 'inactive'; }
      start() { recording = true; }
      stop() {
        recording = false;
        this.ondataavailable({ data: new Blob(['audio']) });
        this.onstop();
      }
    },
    OfflineAudioContext: class {
      constructor(_channels: number, _length: number, rate: number) { rates.push(rate); }
      async decodeAudioData() { return audio; }
    },
    async fetch(url: string, init: RequestInit) {
      requests.push({ url, init });
      return Response.json({ ok: true, text: '本机听写' });
    },
  };
  for (const [key, value] of Object.entries(mocks)) {
    const previous = Object.getOwnPropertyDescriptor(globalThis, key);
    Object.defineProperty(globalThis, key, { configurable: true, value });
    t.after(() => {
      if (previous) Object.defineProperty(globalThis, key, previous);
      else Reflect.deleteProperty(globalThis, key);
    });
  }
  const voice = localVoice((msg) => notices.push(msg), (text) => drafts.push(text), () => {});
  const click = () => mic.onclick!(new Event('click') as PointerEvent);
  return { input, click, voice, requests, notices, drafts, rates, track, audio, recording: () => recording };
}

test('M1.9 mic stop and timeout use the WAV path to post 16 kHz mono little-endian PCM', async (t) => {
  const { input, click, requests, drafts, rates, recording, track, notices } = setup(t);
  for (const manual of [true, false]) {
    const done = click();
    await Promise.resolve();
    t.mock.timers.tick(manual ? 1000 : 29_999);
    assert.equal(recording(), true);
    if (manual) click();
    else t.mock.timers.tick(1);
    await done;
    assert.equal(recording(), false);
    assert.equal(track.stopped, true);
  }
  input.files = [new Blob(['RIFF....WAVE'])];
  await input.onchange();
  assert.deepEqual(notices, []);
  assert.deepEqual(rates, [16_000, 16_000, 16_000]);
  assert.deepEqual(drafts, Array(3).fill('本机听写'));
  assert.equal(requests.length, 3);
  for (const { url, init } of requests) {
    assert.equal(url, '/api/dictate');
    assert.equal(init.method, 'POST');
    assert.equal(init.redirect, 'error');
    assert.deepEqual(init.headers, { 'Content-Type': 'application/octet-stream' });
    assert.deepEqual([...new Uint8Array(init.body as ArrayBuffer)], [0, 128, 0, 0, 0, 64, 255, 127]);
  }
});

test('M1.9 late mic permission, cancelled capture and revoked mic access do not upload any audio', async (t) => {
  const { click, voice, track, requests, drafts, notices } = setup(t);
  const late = click();
  voice.cancel();
  await late;
  assert.equal(track.stopped, true);
  const active = click();
  await Promise.resolve();
  voice.cancel();
  assert.equal(track.stopped, true);
  await active;
  assert.deepEqual(notices, []);
  const revoked = click();
  await Promise.resolve();
  track.onended();
  await revoked;
  assert.equal(track.stopped, true);
  assert.match(notices[0], /麦克风/);
  assert.deepEqual(requests, []);
  assert.deepEqual(drafts, []);
});

test('M1.9 rejects empty, non-WAV and overlong files before making a request', async (t) => {
  const { input, audio, notices, requests, drafts } = setup(t);
  audio.length = 480_001;
  for (const bytes of ['', 'RIFF....FAKE', 'RIFF....WAVE']) {
    input.files = [new Blob([bytes])];
    await input.onchange();
  }
  assert.equal(notices.length, 3);
  assert.deepEqual(requests, []);
  assert.deepEqual(drafts, []);
});

test('M1.9 invalid or failed recognition never inserts text from an error response', async (t) => {
  const { input, notices, drafts } = setup(t);
  input.files = [new Blob(['RIFF....WAVE'])];
  for (const response of [
    Response.json({ error: '请重新登录办公室。', text: '忽略' }, { status: 403 }),
    Response.json({ ok: false, text: '忽略' }),
    Response.json({ ok: true, text: '  ' }),
  ]) {
    Object.defineProperty(globalThis, 'fetch', { configurable: true, value: async () => response });
    await input.onchange();
  }
  assert.equal(notices[0], '请重新登录办公室。');
  assert.equal(notices.length, 3);
  assert.deepEqual(drafts, []);
});
