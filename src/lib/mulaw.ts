/** 60秒分の μ-law 無音（0xFF × 8000Hz × 60s） */
export const HOLD_SILENCE_BYTES = 480_000;

export function mulawSilence(bytes = HOLD_SILENCE_BYTES): Buffer {
  return Buffer.alloc(bytes, 0xff);
}

/**
 * μ-law (format code 7) 用の 58バイト RIFF/WAV ヘッダを付与する。
 * RIFF(12) + fmt(8+18) + fact(8+4) + data(8) = 58 bytes
 */
export function mulawToWav(mulaw: Buffer, sampleRate = 8000): Buffer {
  const header = Buffer.alloc(58);
  header.write("RIFF", 0, "ascii");
  header.writeUInt32LE(50 + mulaw.length, 4);
  header.write("WAVE", 8, "ascii");
  header.write("fmt ", 12, "ascii");
  header.writeUInt32LE(18, 16); // fmt chunk size
  header.writeUInt16LE(7, 20); // format code: μ-law
  header.writeUInt16LE(1, 22); // channels
  header.writeUInt32LE(sampleRate, 24);
  header.writeUInt32LE(sampleRate, 28); // byte rate
  header.writeUInt16LE(1, 32); // block align
  header.writeUInt16LE(8, 34); // bits per sample
  header.writeUInt16LE(0, 36); // cbSize
  header.write("fact", 38, "ascii");
  header.writeUInt32LE(4, 42);
  header.writeUInt32LE(mulaw.length, 46); // sample count
  header.write("data", 50, "ascii");
  header.writeUInt32LE(mulaw.length, 54);
  return Buffer.concat([header, mulaw]);
}
