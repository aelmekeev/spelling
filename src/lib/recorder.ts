import { bytesToBase64 } from '../../shared/wav.ts';

export interface VoiceRecording {
  audioBase64: string;
  mimeType: string;
  durationMs: number;
}

const MAX_RECORDING_MS = 30_000;

export function isVoiceRecordingSupported(): boolean {
  return (
    typeof window !== 'undefined' &&
    typeof navigator !== 'undefined' &&
    Boolean(navigator.mediaDevices?.getUserMedia) &&
    typeof MediaRecorder !== 'undefined'
  );
}

export function isSecureContextForMic(): boolean {
  if (typeof window === 'undefined') return false;
  return window.isSecureContext;
}

function chooseMimeType(): string {
  // iPadOS Safari prefers audio/mp4; Chrome/Firefox prefer audio/webm;codecs=opus
  const candidates = [
    'audio/webm;codecs=opus',
    'audio/webm',
    'audio/mp4',
    'audio/ogg;codecs=opus',
  ];
  for (const mime of candidates) {
    if (typeof MediaRecorder !== 'undefined' && MediaRecorder.isTypeSupported(mime)) {
      return mime;
    }
  }
  return '';
}

export class VoiceRecorderSession {
  private stream: MediaStream | null = null;
  private recorder: MediaRecorder | null = null;
  private chunks: BlobPart[] = [];
  private startedAt = 0;
  private stopTimer: number | null = null;
  private audioCtx: AudioContext | null = null;
  private rafId: number | null = null;

  async start(callbacks: {
    onLevel?: (level01: number) => void;
    onAutoStop?: (recording: VoiceRecording) => void;
  }): Promise<void> {
    if (!isSecureContextForMic()) {
      throw new Error(
        'Microphone recording requires HTTPS (or localhost). On a local network, serve via Tailscale HTTPS or use GitHub Pages.'
      );
    }
    if (!isVoiceRecordingSupported()) {
      throw new Error('This browser does not support voice recording.');
    }

    this.stream = await navigator.mediaDevices.getUserMedia({
      audio: {
        echoCancellation: true,
        noiseSuppression: true,
        autoGainControl: true,
      },
    });

    const preferredMime = chooseMimeType();
    this.chunks = [];
    this.startedAt = Date.now();
    this.recorder = preferredMime
      ? new MediaRecorder(this.stream, { mimeType: preferredMime })
      : new MediaRecorder(this.stream);

    this.recorder.ondataavailable = (ev) => {
      if (ev.data && ev.data.size > 0) {
        this.chunks.push(ev.data);
      }
    };

    // Optional live volume bar
    if (callbacks.onLevel) {
      this.startLevelMeter(this.stream, callbacks.onLevel);
    }

    this.recorder.start(250);

    // Safety cap at 30 seconds
    this.stopTimer = window.setTimeout(async () => {
      if (this.recorder && this.recorder.state === 'recording') {
        const rec = await this.stop();
        callbacks.onAutoStop?.(rec);
      }
    }, MAX_RECORDING_MS);
  }

  private startLevelMeter(stream: MediaStream, onLevel: (level: number) => void): void {
    try {
      const AudioCtx = window.AudioContext || (window as unknown as { webkitAudioContext: typeof AudioContext }).webkitAudioContext;
      if (!AudioCtx) return;
      const ctx = new AudioCtx();
      this.audioCtx = ctx;
      const source = ctx.createMediaStreamSource(stream);
      const analyser = ctx.createAnalyser();
      analyser.fftSize = 256;
      source.connect(analyser);
      const data = new Uint8Array(analyser.frequencyBinCount);

      const tick = () => {
        analyser.getByteTimeDomainData(data);
        let sumSq = 0;
        for (let i = 0; i < data.length; i += 1) {
          const norm = (data[i] - 128) / 128;
          sumSq += norm * norm;
        }
        const rms = Math.sqrt(sumSq / data.length);
        onLevel(Math.min(1, rms * 3.8));
        this.rafId = window.requestAnimationFrame(tick);
      };
      this.rafId = window.requestAnimationFrame(tick);
    } catch {
      // Visual meter is strictly progressive enhancement
    }
  }

  stop(): Promise<VoiceRecording> {
    return new Promise((resolve, reject) => {
      if (this.stopTimer !== null) {
        window.clearTimeout(this.stopTimer);
        this.stopTimer = null;
      }
      if (!this.recorder) {
        this.cleanup();
        reject(new Error('Recorder is not running.'));
        return;
      }

      const recorder = this.recorder;
      const durationMs = Math.max(0, Date.now() - this.startedAt);

      recorder.onstop = async () => {
        try {
          const rawMime = recorder.mimeType || 'audio/mp4';
          const baseMime = rawMime.split(';')[0]?.trim() || 'audio/mp4';
          const blob = new Blob(this.chunks, { type: baseMime });
          const buffer = await blob.arrayBuffer();
          const audioBase64 = bytesToBase64(new Uint8Array(buffer));
          this.cleanup();
          resolve({ audioBase64, mimeType: baseMime, durationMs });
        } catch (err) {
          this.cleanup();
          reject(err);
        }
      };

      if (recorder.state !== 'inactive') {
        recorder.stop();
      } else {
        this.cleanup();
        reject(new Error('Recording stopped unexpectedly.'));
      }
    });
  }

  cancel(): void {
    if (this.stopTimer !== null) {
      window.clearTimeout(this.stopTimer);
      this.stopTimer = null;
    }
    if (this.recorder) {
      this.recorder.ondataavailable = null;
      this.recorder.onstop = null;
      if (this.recorder.state !== 'inactive') {
        try {
          this.recorder.stop();
        } catch {
          // ignore
        }
      }
    }
    this.cleanup();
  }

  private cleanup(): void {
    if (this.rafId !== null) {
      window.cancelAnimationFrame(this.rafId);
      this.rafId = null;
    }
    if (this.audioCtx) {
      this.audioCtx.close().catch(() => {});
      this.audioCtx = null;
    }
    if (this.stream) {
      for (const track of this.stream.getTracks()) {
        track.stop();
      }
      this.stream = null;
    }
    this.recorder = null;
    this.chunks = [];
  }
}
