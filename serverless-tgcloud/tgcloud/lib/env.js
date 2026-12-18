// Runtime feature probes.
// The Serverless isolate is a bare V8 context: Web APIs you take for granted on
// Node (AbortSignal, AbortController, Buffer, TextDecoder in some builds) are not
// all present. Anything optional must be feature-detected, never assumed.

/**
 * A fetch timeout signal, or undefined when the runtime has no AbortSignal.
 * Passing `signal: undefined` is always legal, so callers need no special case.
 * @param {number} ms
 * @returns {AbortSignal|undefined}
 */
export function timeoutSignal(ms) {
  try {
    if (typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function") {
      return AbortSignal.timeout(ms);
    }
  } catch {
    // some builds expose AbortSignal.timeout but throw on use
  }
  try {
    if (typeof AbortController !== "undefined") {
      const controller = new AbortController();
      // No timers in the isolate (no setTimeout), so we cannot schedule the
      // abort; an un-aborted controller is still a valid signal.
      return controller.signal;
    }
  } catch {
    // fall through
  }
  return undefined;
}

/**
 * True when the runtime can abort a slow request on its own.
 * @returns {boolean}
 */
export function hasTimeoutSupport() {
  try {
    return typeof AbortSignal !== "undefined" && typeof AbortSignal.timeout === "function";
  } catch {
    return false;
  }
}

/**
 * Decode UTF-8 bytes without assuming TextDecoder exists.
 * @param {Uint8Array} bytes
 * @returns {string}
 */
export function decode(bytes) {
  try {
    if (typeof TextDecoder !== "undefined") return new TextDecoder("utf-8").decode(bytes);
  } catch {
    // fall through
  }
  let out = "";
  for (let i = 0; i < bytes.length; i += 1) out += String.fromCharCode(bytes[i]);
  return out;
}
