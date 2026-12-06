/** Minimal 16 kHz mono PCM16 WAV helpers shared by the server and the benchmark. */
export const RATE = 16_000;

export function wavHeader(bytes) {
  const header = Buffer.alloc(44);
  header.write("RIFF", 0);
  header.writeUInt32LE(36 + bytes, 4);
  header.write("WAVE", 8);
  header.write("fmt ", 12);
  header.writeUInt32LE(16, 16);
  header.writeUInt16LE(1, 20); // PCM
  header.writeUInt16LE(1, 22); // mono
  header.writeUInt32LE(RATE, 24);
  header.writeUInt32LE(RATE * 2, 28);
  header.writeUInt16LE(2, 32);
  header.writeUInt16LE(16, 34);
  header.write("data", 36);
  header.writeUInt32LE(bytes, 40);
  return header;
}

export function encodeWav(pcm) {
  return Buffer.concat([wavHeader(pcm.byteLength), Buffer.from(pcm)]);
}

/** Read a RIFF/WAVE PCM16 mono 16 kHz file; return the raw PCM bytes. */
export function decodeWav(buffer) {
  const view = new DataView(buffer.buffer, buffer.byteOffset, buffer.byteLength);
  if (view.getUint32(0) !== 0x52494646 || view.getUint32(8) !== 0x57415645) throw new Error("Not a RIFF/WAVE file");
  let offset = 12;
  let rate = 0, bits = 0, channels = 0, data;
  while (offset + 8 <= view.byteLength) {
    const id = String.fromCharCode(view.getUint8(offset), view.getUint8(offset + 1), view.getUint8(offset + 2), view.getUint8(offset + 3));
    const size = view.getUint32(offset + 4, true);
    if (id === "fmt ") {
      channels = view.getUint16(offset + 10, true);
      rate = view.getUint32(offset + 12, true);
      bits = view.getUint16(offset + 22, true);
    } else if (id === "data") {
      data = buffer.subarray(offset + 8, offset + 8 + size);
    }
    offset += 8 + size + (size % 2);
  }
  if (!data || rate !== RATE || bits !== 16 || channels !== 1) {
    throw new Error(`Expected 16 kHz mono PCM16, got rate=${rate} bits=${bits} channels=${channels}`);
  }
  return data;
}
