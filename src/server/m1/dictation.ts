import { execFile } from 'node:child_process';
import path from 'node:path';

export const MAX_PCM_BYTES = 16000 * 2 * 30;

// One local recognizer per clip. Multiple mode keeps the words after a pause.
const recognize = `
$ErrorActionPreference = 'Stop'
[Console]::OutputEncoding = [Text.UTF8Encoding]::new($false)
Add-Type -AssemblyName System.Speech
$audio = [IO.MemoryStream]::new()
[Console]::OpenStandardInput().CopyTo($audio)
$audio.Position = 0
$format = [System.Speech.AudioFormat.SpeechAudioFormatInfo]::new(16000, 'Sixteen', 'Mono')
$engine = [System.Speech.Recognition.SpeechRecognitionEngine]::new([cultureinfo]::GetCultureInfo('zh-CN'))
$engine.LoadGrammar([System.Speech.Recognition.DictationGrammar]::new())
$engine.SetInputToAudioStream($audio, $format)
Register-ObjectEvent $engine SpeechRecognized -SourceIdentifier words
Register-ObjectEvent $engine RecognizeCompleted -SourceIdentifier done
$engine.RecognizeAsync([System.Speech.Recognition.RecognizeMode]::Multiple)
$result = (Wait-Event -SourceIdentifier done).SourceEventArgs
if ($result.Error -or $result.Cancelled) { exit 1 }
$words = Get-Event -SourceIdentifier words -ErrorAction SilentlyContinue
[Console]::Write(($words.SourceEventArgs.Result.Text -join ' '))
`;

export function createDictation() {
  let busy = false;
  return async (pcm: Buffer): Promise<string> => {
    if (!Buffer.isBuffer(pcm) || !pcm.length || pcm.length % 2 || pcm.length > MAX_PCM_BYTES)
      throw Error('请提供不超过 30 秒的单声道 16 kHz、16 位 PCM 音频。');
    if (process.platform !== 'win32' || !process.env.SystemRoot) throw Error('本机听写需要 Windows 中文语音识别。');
    if (busy) throw Error('正在听写，请稍后再试。');
    busy = true;
    let text: string;
    try {
      const ps = path.join(process.env.SystemRoot, 'System32', 'WindowsPowerShell', 'v1.0', 'powershell.exe');
      text = await new Promise<string>((resolve, reject) => {
        const child = execFile(ps, ['-NoProfile', '-NonInteractive', '-Command', recognize], {
          windowsHide: true, timeout: 15000, killSignal: 'SIGKILL', maxBuffer: 16384,
        }, (error, stdout) => error ? reject(error) : resolve(stdout.trim()));
        child.stdin?.on('error', () => child.kill()).end(pcm);
      });
    } catch {
      throw Error('本机听写失败，请确认 Windows 已安装中文语音识别。');
    } finally {
      busy = false;
    }
    if (!text) throw Error('未听清，请重试。');
    if (text.length > 4000 || /[\x00-\x1f\x7f]/.test(text)) throw Error('听写结果无效，请缩短语音后重试。');
    return text;
  };
}
