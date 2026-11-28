// Records the microphone for the dictation button and gives the speech as a mono 16 kHz WAV in base64 (what the engine's
// Whisper reads). MediaRecorder captures; the browser decodes and resamples, so no audio worklet is needed.
import { quiet } from './quiet.js';
import { downmix, encodeWav, WAV_RATE, MAX_SECONDS } from '../../shared/wav.mjs';

const toBase64 = (bytes) => {
  let s = '';
  for (let i = 0; i < bytes.length; i += 0x8000) s += String.fromCharCode(...bytes.subarray(i, i + 0x8000));
  return btoa(s);
};

// How long stopping and decoding may take before the dictation gives up.
const STOP_MS = 20_000;

// → { stop(): Promise<base64 WAV>, cancel() }. onLimit runs when MAX_SECONDS pass (the caller then stops it).
// The other options replace the browser's pieces in the tests.
export async function startRecording({ onLimit, getUserMedia = (c) => navigator.mediaDevices.getUserMedia(c), Recorder = globalThis.MediaRecorder, Context = globalThis.AudioContext, stopMs = STOP_MS } = {}) {
  const stream = await getUserMedia({ audio: { channelCount: 1, echoCancellation: true, noiseSuppression: true } });
  const release = () => stream.getTracks().forEach((t) => t.stop());
  const chunks = [];
  let recorder;
  // Whatever fails once the microphone is open must close it again.
  try {
    recorder = new Recorder(stream);
    recorder.ondataavailable = (e) => { if (e.data?.size) chunks.push(e.data); };
    recorder.start(1000);
  } catch (error) { release(); throw error; }
  const limit = setTimeout(() => onLimit?.(), MAX_SECONDS * 1000);
  const decode = async () => {
    let ctx;
    try {
      ctx = new Context({ sampleRate: WAV_RATE });
      const audio = await ctx.decodeAudioData(await new Blob(chunks).arrayBuffer());
      const mono = downmix(Array.from({ length: audio.numberOfChannels }, (_, i) => audio.getChannelData(i)));
      return toBase64(encodeWav(mono.subarray(0, MAX_SECONDS * WAV_RATE)));
    } finally { ctx?.close().catch(quiet); }
  };
  return {
    stop: () => new Promise((resolve, reject) => {
      clearTimeout(limit);
      const watch = setTimeout(() => { release(); reject(new Error('recording timed out')); }, stopMs);
      const finish = () => {
        release();
        decode().then(resolve, reject).finally(() => clearTimeout(watch));
      };
      recorder.onstop = finish;
      // A recorder that stopped by itself sends no second «stop».
      try { if (recorder.state === 'inactive') finish(); else recorder.stop(); } catch (error) { clearTimeout(watch); release(); reject(error); }
    }),
    cancel: () => { clearTimeout(limit); recorder.onstop = null; try { recorder.stop(); } catch { /* already stopped */ } release(); }
  };
}
