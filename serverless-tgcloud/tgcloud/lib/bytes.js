// Byte juggling for the isolate: no Buffer, no fs — only Uint8Array.
// Kept pure so it can be unit-tested on Node.

/**
 * Total length of a list of chunks.
 * @param {Uint8Array[]} chunks
 * @returns {number}
 */
export function totalLength(chunks) {
  let total = 0;
  for (const chunk of chunks) total += chunk.length;
  return total;
}

/**
 * Join chunks into one buffer.
 * @param {Uint8Array[]} chunks
 * @param {number} [expected] pre-sized buffer when the total is known
 * @returns {Uint8Array}
 */
export function concat(chunks, expected) {
  const size = Number.isFinite(expected) && expected > 0 ? expected : totalLength(chunks);
  const out = new Uint8Array(size);
  let offset = 0;
  for (const chunk of chunks) {
    // Guard against a server that sends more than its own content-length.
    if (offset + chunk.length > size) {
      out.set(chunk.subarray(0, size - offset), offset);
      offset = size;
      break;
    }
    out.set(chunk, offset);
    offset += chunk.length;
  }
  return offset === size ? out : out.subarray(0, offset);
}

/**
 * Normalise whatever `for await` yields (Uint8Array, ArrayBuffer, typed array).
 * @param {unknown} chunk
 * @returns {Uint8Array}
 */
export function asBytes(chunk) {
  if (chunk instanceof Uint8Array) return chunk;
  if (chunk instanceof ArrayBuffer) return new Uint8Array(chunk);
  if (ArrayBuffer.isView(chunk)) {
    return new Uint8Array(chunk.buffer, chunk.byteOffset, chunk.byteLength);
  }
  throw new TypeError("unexpected stream chunk type");
}
