/**
 * NOT USED by the text assistant (Wispr Flow is the only speech input). Kept for the Gemini
 * Live mode, which is off (GEMINI_LIVE_ENABLED=false) and not wired into any page.
 *
 * Browser audio for the live assistant: the microphone as 16 kHz PCM chunks (sent to Gemini
 * Live) and the assistant's 24 kHz PCM speech, played gap-free and stoppable mid-sentence when
 * the user interrupts. Nothing is recorded or stored.
 */

export const INPUT_MIME = 'audio/pcm;rate=16000';
const OUTPUT_RATE = 24_000;

export function toBase64(bytes: ArrayBuffer): string {
  const view = new Uint8Array(bytes);
  let s = '';
  for (let i = 0; i < view.length; i += 0x8000)
    s += String.fromCharCode(...view.subarray(i, i + 0x8000));
  return btoa(s);
}

export function fromBase64(data: string): Uint8Array {
  const s = atob(data);
  const out = new Uint8Array(s.length);
  for (let i = 0; i < s.length; i++) out[i] = s.charCodeAt(i);
  return out;
}

/** 16-bit little-endian PCM → floats in [-1, 1]. */
export function pcm16ToFloat(bytes: Uint8Array): Float32Array<ArrayBuffer> {
  const samples = new Float32Array(Math.floor(bytes.length / 2));
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);
  for (let i = 0; i < samples.length; i++) samples[i] = view.getInt16(i * 2, true) / 0x8000;
  return samples;
}

export type MicError = 'UNSUPPORTED' | 'DENIED' | 'FAILED';

export function audioSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    window.isSecureContext &&
    typeof navigator.mediaDevices?.getUserMedia === 'function' &&
    typeof AudioWorkletNode !== 'undefined'
  );
}

export type Microphone = { setMuted(muted: boolean): void; stop(): void };

/** Opens the microphone; `onChunk` gets base64 PCM (16 kHz mono) about ten times a second. */
export async function openMicrophone(onChunk: (base64: string) => void): Promise<Microphone> {
  if (!audioSupported()) throw Object.assign(new Error('unsupported'), { mic: 'UNSUPPORTED' });
  let stream: MediaStream;
  try {
    stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        channelCount: 1,
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
    });
  } catch (e) {
    const denied =
      e instanceof DOMException && (e.name === 'NotAllowedError' || e.name === 'SecurityError');
    throw Object.assign(new Error('microphone'), {
      mic: denied ? 'DENIED' : 'FAILED',
    });
  }
  const ctx = new AudioContext();
  try {
    await ctx.audioWorklet.addModule('/pcm-capture-worklet.js');
  } catch {
    stream.getTracks().forEach((t) => t.stop());
    void ctx.close();
    throw Object.assign(new Error('worklet'), { mic: 'FAILED' });
  }
  const source = ctx.createMediaStreamSource(stream);
  const node = new AudioWorkletNode(ctx, 'pcm-capture');
  node.port.onmessage = (e: MessageEvent<ArrayBuffer>) => onChunk(toBase64(e.data));
  source.connect(node);
  return {
    setMuted(muted) {
      node.port.postMessage({ muted });
      stream.getAudioTracks().forEach((t) => (t.enabled = !muted));
    },
    stop() {
      node.port.onmessage = null;
      source.disconnect();
      node.disconnect();
      stream.getTracks().forEach((t) => t.stop());
      void ctx.close();
    },
  };
}

export type Speaker = {
  play(base64Pcm: string): void;
  /** Stop speaking now (the user started talking). */
  interrupt(): void;
  readonly speaking: boolean;
  close(): void;
};

/** Plays the assistant's 24 kHz PCM chunks back to back; `onIdle` fires when it goes quiet. */
export function createSpeaker(onIdle: () => void): Speaker {
  let ctx: AudioContext | null = null;
  let playAt = 0;
  const playing = new Set<AudioBufferSourceNode>();
  const context = () => (ctx ??= new AudioContext({ sampleRate: OUTPUT_RATE }));
  return {
    play(data) {
      const c = context();
      if (c.state === 'suspended') void c.resume();
      const samples = pcm16ToFloat(fromBase64(data));
      if (samples.length === 0) return;
      const buffer = c.createBuffer(1, samples.length, OUTPUT_RATE);
      buffer.copyToChannel(samples, 0);
      const node = c.createBufferSource();
      node.buffer = buffer;
      node.connect(c.destination);
      playAt = Math.max(playAt, c.currentTime + 0.03);
      node.start(playAt);
      playAt += buffer.duration;
      playing.add(node);
      node.onended = () => {
        playing.delete(node);
        if (playing.size === 0) onIdle();
      };
    },
    interrupt() {
      for (const node of playing) {
        node.onended = null;
        try {
          node.stop();
        } catch {
          // already stopped
        }
      }
      playing.clear();
      playAt = 0;
      onIdle();
    },
    get speaking() {
      return playing.size > 0;
    },
    close() {
      this.interrupt();
      void ctx?.close();
      ctx = null;
    },
  };
}
