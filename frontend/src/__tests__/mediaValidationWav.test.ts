import { describe, expect, it } from 'vitest';
import { encodeWavPcm16 } from '../utils/mediaValidation';

describe('encodeWavPcm16', () => {
  it('writes a valid RIFF/WAVE header and 16-bit PCM samples', async () => {
    const blob = encodeWavPcm16(new Float32Array([0, 0.5, -0.5, 1]), 16000);
    expect(blob.type).toBe('audio/wav');
    const bytes = await new Promise<ArrayBuffer>((resolve, reject) => {
      const reader = new FileReader();
      reader.onload = () => resolve(reader.result as ArrayBuffer);
      reader.onerror = reject;
      reader.readAsArrayBuffer(blob);
    });
    const buf = new DataView(bytes);
    const tag = (o: number) => String.fromCharCode(buf.getUint8(o), buf.getUint8(o + 1), buf.getUint8(o + 2), buf.getUint8(o + 3));
    expect(tag(0)).toBe('RIFF');
    expect(tag(8)).toBe('WAVE');
    expect(buf.getUint16(20, true)).toBe(1); // PCM
    expect(buf.getUint16(22, true)).toBe(1); // mono
    expect(buf.getUint32(24, true)).toBe(16000);
    expect(buf.getUint16(34, true)).toBe(16);
    expect(buf.getInt16(44, true)).toBe(0);
    expect(buf.getInt16(46, true)).toBe(16383);
    expect(buf.getInt16(48, true)).toBe(-16384);
    expect(buf.getInt16(50, true)).toBe(32767);
  });
});
