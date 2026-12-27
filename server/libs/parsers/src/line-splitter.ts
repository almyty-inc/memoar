/** What a `LineSplitter` hands on, one line at a time. */
export interface LineVisitor {
  /**
   * One line, decoded as UTF-8, without its terminator. Blank lines are
   * passed too, so `index` (from 1) counts every line of the file.
   * `terminator` is how many characters ended it: 1 for LF, 2 for CRLF, and 0
   * for a last line with no newline after it.
   */
  line(text: string, index: number, terminator: number): void;
  /** A line longer than the cap. Its bytes were dropped as they arrived and never held whole. */
  overlong?(index: number, bytes: number): void;
}

/**
 * Splits bytes into lines as they arrive, in chunks of any size.
 *
 * A line inside one chunk is decoded straight from that chunk. Only a line
 * that crosses a chunk boundary is copied, and only until it ends, so the
 * memory this holds is the longest line, not the file. A line past
 * `maxLineBytes` stops being collected the moment it crosses the cap and is
 * reported through `overlong` instead.
 *
 * LF never occurs inside a UTF-8 sequence, so decoding line by line gives the
 * same text as decoding the whole file.
 */
export class LineSplitter {
  /** Whether any byte seen so far was NUL: something binary was offered as text. */
  binary = false;
  private parts: Buffer[] = [];
  private held = 0;
  private dropping = false;
  private index = 0;

  constructor(private readonly visitor: LineVisitor, private readonly maxLineBytes = Number.POSITIVE_INFINITY) {}

  push(chunk: Uint8Array): void {
    const buffer = Buffer.from(chunk.buffer, chunk.byteOffset, chunk.byteLength);
    if (!this.binary && buffer.includes(0)) this.binary = true;
    let start = 0;
    while (start < buffer.length) {
      const newline = buffer.indexOf(0x0a, start);
      if (newline < 0) {
        this.hold(buffer.subarray(start));
        return;
      }
      this.emit(buffer.subarray(start, newline), true);
      start = newline + 1;
    }
  }

  /** The last line, when the file does not end with a newline. */
  end(): void {
    if (this.held > 0) this.emit(Buffer.alloc(0), false);
  }

  private hold(piece: Buffer): void {
    this.held += piece.length;
    if (this.dropping) return;
    if (this.held > this.maxLineBytes) {
      this.dropping = true;
      this.parts = [];
      return;
    }
    // Copied, so a caller that reuses its chunk buffer cannot change a line
    // that is still being collected.
    this.parts.push(Buffer.from(piece));
  }

  private emit(piece: Buffer, terminated: boolean): void {
    this.index += 1;
    const bytes = this.held + piece.length;
    const dropping = this.dropping || bytes > this.maxLineBytes;
    const line = dropping ? null : this.parts.length ? Buffer.concat([...this.parts, piece], bytes) : piece;
    this.parts = [];
    this.held = 0;
    this.dropping = false;
    if (!line) {
      this.visitor.overlong?.(this.index, bytes);
      return;
    }
    const crlf = terminated && line.length > 0 && line[line.length - 1] === 0x0d;
    const text = line.toString("utf8", 0, crlf ? line.length - 1 : line.length);
    this.visitor.line(text, this.index, crlf ? 2 : terminated ? 1 : 0);
  }
}

/** Every line of bytes already in memory, without copying them. */
export function eachLine(raw: Uint8Array, visitor: LineVisitor): LineSplitter {
  const splitter = new LineSplitter(visitor);
  splitter.push(raw);
  splitter.end();
  return splitter;
}
