import { describe, expect, it } from 'vitest';
import { pcm16ToWav } from '../shared/wav.ts';

describe('pcm16ToWav', () => {
  it('produces a valid 44-byte RIFF/WAVE header around PCM data', () => {
    const pcm = new Uint8Array([0, 0, 1, 0, 2, 0, 3, 0]);
    const wav = pcm16ToWav(pcm, 24000, 1);
    expect(wav.byteLength).toBe(44 + pcm.byteLength);
    const riff = String.fromCharCode(...wav.slice(0, 4));
    const wave = String.fromCharCode(...wav.slice(8, 12));
    expect(riff).toBe('RIFF');
    expect(wave).toBe('WAVE');
    const view = new DataView(wav.buffer);
    expect(view.getUint32(24, true)).toBe(24000);
    expect(view.getUint32(40, true)).toBe(8);
  });
});
