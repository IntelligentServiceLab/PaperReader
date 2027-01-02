/**
 * 零第三方依赖的文件内容分块采样指纹工具。
 * - 小文件（<= 160KB）：全量参与 SHA-256 计算；
 * - 大文件（> 160KB）：拼接「8 字节精确文件大小（大端）+ 前 64KB + 中 32KB + 尾 64KB」；
 * - 哈希双轨：优先使用浏览器/Node 原生 crypto.subtle.digest('SHA-256')，
 *   在非安全 HTTP 上下文（crypto.subtle 为 undefined）或调用异常时自动无缝降级到
 *   内置 FIPS 180-4 纯 TypeScript SHA-256 实现，确保与原生结果逐字节一致。
 */

export const FULL_HASH_THRESHOLD = 160 * 1024;
const HEAD_SAMPLE_BYTES = 64 * 1024;
const MID_SAMPLE_BYTES = 32 * 1024;
const TAIL_SAMPLE_BYTES = 64 * 1024;

// FIPS 180-4 SHA-256 初始哈希值（前 8 个素数平方根小数部分前 32 位）
const SHA256_INIT = new Uint32Array([
  0x6a09e667, 0xbb67ae85, 0x3c6ef372, 0xa54ff53a,
  0x510e527f, 0x9b05688c, 0x1f83d9ab, 0x5be0cd19,
]);

// FIPS 180-4 SHA-256 64 个轮常量（前 64 个素数立方根小数部分前 32 位）
const SHA256_K = new Uint32Array([
  0x428a2f98, 0x71374491, 0xb5c0fbcf, 0xe9b5dba5, 0x3956c25b, 0x59f111f1, 0x923f82a4, 0xab1c5ed5,
  0xd807aa98, 0x12835b01, 0x243185be, 0x550c7dc3, 0x72be5d74, 0x80deb1fe, 0x9bdc06a7, 0xc19bf174,
  0xe49b69c1, 0xefbe4786, 0x0fc19dc6, 0x240ca1cc, 0x2de92c6f, 0x4a7484aa, 0x5cb0a9dc, 0x76f988da,
  0x983e5152, 0xa831c66d, 0xb00327c8, 0xbf597fc7, 0xc6e00bf3, 0xd5a79147, 0x06ca6351, 0x14292967,
  0x27b70a85, 0x2e1b2138, 0x4d2c6dfc, 0x53380d13, 0x650a7354, 0x766a0abb, 0x81c2c92e, 0x92722c85,
  0xa2bfe8a1, 0xa81a664b, 0xc24b8b70, 0xc76c51a3, 0xd192e819, 0xd6990624, 0xf40e3585, 0x106aa070,
  0x19a4c116, 0x1e376c08, 0x2748774c, 0x34b0bcb5, 0x391c0cb3, 0x4ed8aa4a, 0x5b9cca4f, 0x682e6ff3,
  0x748f82ee, 0x78a5636f, 0x84c87814, 0x8cc70208, 0x90befffa, 0xa4506ceb, 0xbef9a3f7, 0xc67178f2,
]);

function rotr(value: number, bits: number): number {
  return (value >>> bits) | (value << (32 - bits));
}

function bytesToHex(bytes: Uint8Array): string {
  let hex = '';
  for (let i = 0; i < bytes.length; i += 1) {
    hex += bytes[i].toString(16).padStart(2, '0');
  }
  return hex;
}

/** 标准 FIPS 180-4 SHA-256 纯 TypeScript 实现（供 HTTP 非安全上下文降级使用）。 */
export function sha256HexFallback(input: Uint8Array): string {
  const bitLen = input.length * 8;
  // 填充：追加 0x80，补 0 至长度 ≡ 56 (mod 64)，再追加 8 字节大端位长度
  const paddedLen = Math.ceil((input.length + 9) / 64) * 64;
  const padded = new Uint8Array(paddedLen);
  padded.set(input);
  padded[input.length] = 0x80;

  const view = new DataView(padded.buffer);
  const highBits = Math.floor(bitLen / 0x100000000);
  const lowBits = bitLen >>> 0;
  view.setUint32(paddedLen - 8, highBits, false);
  view.setUint32(paddedLen - 4, lowBits, false);

  let h0 = SHA256_INIT[0];
  let h1 = SHA256_INIT[1];
  let h2 = SHA256_INIT[2];
  let h3 = SHA256_INIT[3];
  let h4 = SHA256_INIT[4];
  let h5 = SHA256_INIT[5];
  let h6 = SHA256_INIT[6];
  let h7 = SHA256_INIT[7];

  const w = new Uint32Array(64);

  for (let offset = 0; offset < paddedLen; offset += 64) {
    for (let i = 0; i < 16; i += 1) {
      w[i] = view.getUint32(offset + i * 4, false);
    }
    for (let i = 16; i < 64; i += 1) {
      const s0 = rotr(w[i - 15], 7) ^ rotr(w[i - 15], 18) ^ (w[i - 15] >>> 3);
      const s1 = rotr(w[i - 2], 17) ^ rotr(w[i - 2], 19) ^ (w[i - 2] >>> 10);
      w[i] = (w[i - 16] + s0 + w[i - 7] + s1) >>> 0;
    }

    let a = h0;
    let b = h1;
    let c = h2;
    let d = h3;
    let e = h4;
    let f = h5;
    let g = h6;
    let h = h7;

    for (let i = 0; i < 64; i += 1) {
      const S1 = rotr(e, 6) ^ rotr(e, 11) ^ rotr(e, 25);
      const ch = (e & f) ^ (~e & g);
      const temp1 = (h + S1 + ch + SHA256_K[i] + w[i]) >>> 0;
      const S0 = rotr(a, 2) ^ rotr(a, 13) ^ rotr(a, 22);
      const maj = (a & b) ^ (a & c) ^ (b & c);
      const temp2 = (S0 + maj) >>> 0;

      h = g;
      g = f;
      f = e;
      e = (d + temp1) >>> 0;
      d = c;
      c = b;
      b = a;
      a = (temp1 + temp2) >>> 0;
    }

    h0 = (h0 + a) >>> 0;
    h1 = (h1 + b) >>> 0;
    h2 = (h2 + c) >>> 0;
    h3 = (h3 + d) >>> 0;
    h4 = (h4 + e) >>> 0;
    h5 = (h5 + f) >>> 0;
    h6 = (h6 + g) >>> 0;
    h7 = (h7 + h) >>> 0;
  }

  return [h0, h1, h2, h3, h4, h5, h6, h7]
    .map((word) => word.toString(16).padStart(8, '0'))
    .join('');
}

/** 计算字节数组的 SHA-256 十六进制摘要（优先 WebCrypto，HTTP 下自动无缝降级）。 */
export async function sha256Hex(bytes: Uint8Array): Promise<string> {
  const subtle = globalThis.crypto?.subtle;
  if (typeof subtle?.digest === 'function') {
    try {
      const input =
        bytes.byteOffset === 0 && bytes.byteLength === bytes.buffer.byteLength
          ? (bytes as Uint8Array<ArrayBuffer>)
          : bytes.slice();
      const digest = await subtle.digest('SHA-256', input);
      return bytesToHex(new Uint8Array(digest));
    } catch {
      // 某些受限浏览器环境虽然暴露 subtle 对象但调用会拒绝，自动降级为纯 TS 实现
    }
  }
  return sha256HexFallback(bytes);
}

function encodeUint64BE(value: number): Uint8Array {
  const buf = new Uint8Array(8);
  const view = new DataView(buf.buffer);
  const high = Math.floor(value / 0x100000000);
  const low = value >>> 0;
  view.setUint32(0, high, false);
  view.setUint32(4, low, false);
  return buf;
}

/**
 * 计算文件的内容采样指纹（不依赖 file.name 与 file.lastModified）。
 * 返回格式：`sha256:${file.size}:${hex}`
 */
export async function computeSampledFileFingerprint(
  file: Blob & { size: number }
): Promise<string> {
  const size = Math.max(0, Math.floor(file.size));
  let sample: Uint8Array;

  if (size <= FULL_HASH_THRESHOLD) {
    sample = new Uint8Array(await file.arrayBuffer());
  } else {
    const midStart = Math.floor((size - MID_SAMPLE_BYTES) / 2);
    const tailStart = size - TAIL_SAMPLE_BYTES;
    const [headBuf, midBuf, tailBuf] = await Promise.all([
      file.slice(0, HEAD_SAMPLE_BYTES).arrayBuffer(),
      file.slice(midStart, midStart + MID_SAMPLE_BYTES).arrayBuffer(),
      file.slice(tailStart, size).arrayBuffer(),
    ]);
    const sizeBytes = encodeUint64BE(size);
    const headBytes = new Uint8Array(headBuf);
    const midBytes = new Uint8Array(midBuf);
    const tailBytes = new Uint8Array(tailBuf);

    sample = new Uint8Array(
      sizeBytes.byteLength + headBytes.byteLength + midBytes.byteLength + tailBytes.byteLength
    );
    let offset = 0;
    sample.set(sizeBytes, offset);
    offset += sizeBytes.byteLength;
    sample.set(headBytes, offset);
    offset += headBytes.byteLength;
    sample.set(midBytes, offset);
    offset += midBytes.byteLength;
    sample.set(tailBytes, offset);
  }

  const hex = await sha256Hex(sample);
  return `sha256:${size}:${hex}`;
}
