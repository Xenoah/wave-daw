// WAV encoding/decoding (16-bit PCM and 32-bit float).

export function encodeWav(channels: Float32Array[], sampleRate: number, float = false): ArrayBuffer {
  const numCh = channels.length;
  const frames = channels[0]?.length ?? 0;
  const bytesPerSample = float ? 4 : 2;
  const blockAlign = numCh * bytesPerSample;
  const dataSize = frames * blockAlign;
  const buf = new ArrayBuffer(44 + dataSize);
  const v = new DataView(buf);
  const wstr = (off: number, s: string) => { for (let i = 0; i < s.length; i++) v.setUint8(off + i, s.charCodeAt(i)); };
  wstr(0, 'RIFF'); v.setUint32(4, 36 + dataSize, true); wstr(8, 'WAVE');
  wstr(12, 'fmt '); v.setUint32(16, 16, true);
  v.setUint16(20, float ? 3 : 1, true);
  v.setUint16(22, numCh, true);
  v.setUint32(24, sampleRate, true);
  v.setUint32(28, sampleRate * blockAlign, true);
  v.setUint16(32, blockAlign, true);
  v.setUint16(34, bytesPerSample * 8, true);
  wstr(36, 'data'); v.setUint32(40, dataSize, true);
  let off = 44;
  for (let i = 0; i < frames; i++) {
    for (let c = 0; c < numCh; c++) {
      const s = channels[c][i];
      if (float) { v.setFloat32(off, s, true); off += 4; }
      else {
        const x = Math.max(-1, Math.min(1, s));
        v.setInt16(off, x < 0 ? x * 0x8000 : x * 0x7fff, true); off += 2;
      }
    }
  }
  return buf;
}

export function decodeWav(buf: ArrayBuffer): { channels: Float32Array[]; sampleRate: number } {
  const v = new DataView(buf);
  const rstr = (off: number, len: number) => { let s = ''; for (let i = 0; i < len; i++) s += String.fromCharCode(v.getUint8(off + i)); return s; };
  if (rstr(0, 4) !== 'RIFF' || rstr(8, 4) !== 'WAVE') throw new Error('not a wav');
  let off = 12, fmt = 0, numCh = 0, sampleRate = 0, bits = 0, dataOff = -1, dataLen = 0;
  while (off + 8 <= v.byteLength) {
    const id = rstr(off, 4); const size = v.getUint32(off + 4, true);
    if (id === 'fmt ') {
      fmt = v.getUint16(off + 8, true);
      numCh = v.getUint16(off + 10, true);
      sampleRate = v.getUint32(off + 12, true);
      bits = v.getUint16(off + 22, true);
    } else if (id === 'data') { dataOff = off + 8; dataLen = size; }
    off += 8 + size + (size & 1);
  }
  if (dataOff < 0 || !numCh) throw new Error('bad wav');
  const bytesPer = bits / 8;
  const frames = Math.floor(dataLen / (bytesPer * numCh));
  const channels = Array.from({ length: numCh }, () => new Float32Array(frames));
  let p = dataOff;
  for (let i = 0; i < frames; i++) for (let c = 0; c < numCh; c++) {
    let s: number;
    if (fmt === 3 && bits === 32) s = v.getFloat32(p, true);
    else if (bits === 16) s = v.getInt16(p, true) / 0x8000;
    else if (bits === 24) { const b0 = v.getUint8(p), b1 = v.getUint8(p + 1), b2 = v.getUint8(p + 2); let x = b0 | (b1 << 8) | (b2 << 16); if (x & 0x800000) x |= ~0xffffff; s = x / 0x800000; }
    else if (bits === 32) s = v.getInt32(p, true) / 0x80000000;
    else if (bits === 8) s = (v.getUint8(p) - 128) / 128;
    else throw new Error('unsupported wav bits: ' + bits);
    channels[c][i] = s; p += bytesPer;
  }
  return { channels, sampleRate };
}
