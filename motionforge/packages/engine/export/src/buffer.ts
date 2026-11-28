/**
 * A growable byte buffer.
 *
 * `Uint8Array` cannot grow, and a muxer that copies on every append is quadratic in output size —
 * a 30-second 1080p export would spend more time copying than encoding. This grows geometrically
 * and exposes the contents without a copy.
 *
 * Deliberately small: `writeBytes`, `toUint8Array`, and a length. Anything more would be a stream
 * implementation, and the stream abstraction belongs one level up in `webm.ts`.
 */
export class Buffer {
  private bytes: Uint8Array;
  private used = 0;

  constructor(initialCapacity = 4096) {
    this.bytes = new Uint8Array(Math.max(16, initialCapacity));
  }

  get length(): number {
    return this.used;
  }

  /** Ensure room for `extra` more bytes, doubling capacity as needed. */
  private ensure(extra: number): void {
    const needed = this.used + extra;
    if (needed <= this.bytes.length) return;
    let capacity = this.bytes.length;
    while (capacity < needed) capacity *= 2;
    const next = new Uint8Array(capacity);
    next.set(this.bytes.subarray(0, this.used));
    this.bytes = next;
  }

  writeByte(value: number): void {
    this.ensure(1);
    this.bytes[this.used] = value & 0xff;
    this.used += 1;
  }

  writeBytes(value: Uint8Array): void {
    this.ensure(value.length);
    this.bytes.set(value, this.used);
    this.used += value.length;
  }

  writeUint(value: number, width = 4): void {
    this.ensure(width);
    let remaining = value;
    for (let i = width - 1; i >= 0; i -= 1) {
      this.bytes[this.used + i] = remaining & 0xff;
      remaining = Math.floor(remaining / 256);
    }
    this.used += width;
  }

  /** The bytes written so far. A view, not a copy — do not mutate what it points at. */
  view(): Uint8Array {
    return this.bytes.subarray(0, this.used);
  }

  /** A standalone copy. */
  toUint8Array(): Uint8Array {
    const out = new Uint8Array(this.used);
    out.set(this.bytes.subarray(0, this.used));
    return out;
  }

  reset(): void {
    this.used = 0;
  }
}
