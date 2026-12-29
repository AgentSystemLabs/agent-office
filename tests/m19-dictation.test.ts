import assert from 'node:assert/strict';
import { spawnSync } from 'node:child_process';
import path from 'node:path';
import test from 'node:test';
import { createDictation, MAX_PCM_BYTES } from '../src/server/m1/dictation.js';

test('local dictation rejects empty, incomplete and oversized PCM before starting recognition', async () => {
  const dictate = createDictation();
  assert.equal(MAX_PCM_BYTES, 960000);
  for (const size of [0, 3, MAX_PCM_BYTES + 2]) await assert.rejects(dictate(Buffer.alloc(size)), /PCM/);
  if (process.platform !== 'win32') await assert.rejects(dictate(Buffer.alloc(2)), /Windows/);
});

test('Windows dictation hears two synthesized phrases, limits concurrency and rejects silence', async (t) => {
  if (process.platform !== 'win32' || !process.env.SystemRoot) return t.skip('Windows only');
  const ps = path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
  const voice = spawnSync(ps, ['-NoProfile', '-NonInteractive', '-Command', `
$ErrorActionPreference = 'Stop'
Add-Type -AssemblyName System.Speech
if (-not ([System.Speech.Recognition.SpeechRecognitionEngine]::InstalledRecognizers().Culture.Name -contains 'zh-CN')) { exit 2 }
$voice = [System.Speech.Synthesis.SpeechSynthesizer]::new()
if (-not ($voice.GetInstalledVoices().VoiceInfo.Name -contains 'Microsoft Huihui Desktop')) { exit 2 }
$voice.SelectVoice('Microsoft Huihui Desktop')
$format = [System.Speech.AudioFormat.SpeechAudioFormatInfo]::new(16000, 'Sixteen', 'Mono')
$pcm = [IO.MemoryStream]::new()
$voice.SetOutputToAudioStream($pcm, $format)
$voice.Speak('请问一加一等于多少。一加一等于几。')
$voice.Dispose()
$pcm.WriteTo([Console]::OpenStandardOutput())
`], { windowsHide: true, timeout: 15000 });
  if (voice.status === 2) return t.skip('Requires the Windows zh-CN speech pack and Huihui voice');
  assert.ifError(voice.error);
  assert.equal(voice.status, 0);
  const dictate = createDictation();
  const pending = dictate(voice.stdout);
  await assert.rejects(dictate(voice.stdout), /正在听写/);
  assert.match(await pending, /等于.*等于/);
  await assert.rejects(dictate(Buffer.alloc(MAX_PCM_BYTES)), /未听清/);
});
