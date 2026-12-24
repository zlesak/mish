// Whether a JPEG or PNG carries a whole picture (#721), told from its structure without decoding it. The upload form
// and the server ask the same. Only what is certainly broken is refused; the input is walked once, piece by piece.

/** Bytes a decoder skips between two segments of a JPEG; more than this in all and it is no picture. */
const JPEG_MAX_STRAY = 64 * 1024;
/** Start-of-frame markers: all of C0–CF except DHT (C4), JPG (C8) and DAC (CC). */
const isFrame = (marker: number) =>
  marker >= 0xc0 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc;

/**
 * Whether the pieces of a JPEG lack a frame header, a scan or the end marker after them (a cut file, or a header
 * followed by something else). The data of a scan is not judged.
 */
export class JpegInspector {
  private seen = 0;
  private state: 'soi' | 'between' | 'marker' | 'high' | 'low' | 'segment' | 'scan' | 'scan-marker' = 'soi';
  private marker = 0;
  private length = 0;
  private stray = 0;
  private frame = false;
  private scan = false;
  private verdict: boolean | null = null;

  feed(bytes: Uint8Array): void {
    let i = 0;
    while (i < bytes.length && this.verdict === null) {
      if (this.state === 'segment') {
        const skipped = Math.min(this.length, bytes.length - i);
        i += skipped;
        this.length -= skipped;
        if (this.length === 0) this.state = this.marker === 0xda ? 'scan' : 'between';
        continue;
      }
      if (this.state === 'scan') {
        const at = bytes.indexOf(0xff, i);
        if (at === -1) return;
        i = at + 1;
        this.state = 'scan-marker';
        continue;
      }
      this.byte(bytes[i++]!);
    }
  }

  private byte(b: number): void {
    switch (this.state) {
      case 'soi':
        if (b !== (this.seen === 0 ? 0xff : 0xd8)) this.verdict = true;
        else if (++this.seen === 2) this.state = 'between';
        return;
      case 'between':
        if (b === 0xff) this.state = 'marker';
        else if (++this.stray > JPEG_MAX_STRAY) this.verdict = true;
        return;
      case 'scan-marker':
        // A stuffed 0xFF, a restart marker and fill bytes belong to the scan.
        if (b === 0xff) return;
        if (b === 0x00 || (b >= 0xd0 && b <= 0xd7)) this.state = 'scan';
        else this.start(b);
        return;
      case 'marker':
        if (b === 0x00) this.state = 'between';
        else if (b !== 0xff) this.start(b);
        return;
      case 'high':
        this.length = b << 8;
        this.state = 'low';
        return;
      case 'low':
        this.length = (this.length | b) - 2;
        if (this.length < 0) this.verdict = true;
        else if (this.length > 0) this.state = 'segment';
        else this.state = this.marker === 0xda ? 'scan' : 'between';
        return;
    }
  }

  private start(marker: number): void {
    this.marker = marker;
    if (marker === 0xd9) this.verdict = !this.scan;
    else if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) this.state = 'between';
    else {
      if (isFrame(marker)) this.frame = true;
      if (marker === 0xda) {
        if (!this.frame) this.verdict = true;
        this.scan = true;
      }
      this.state = 'high';
    }
  }

  /** Whether feeding more can no longer change the answer. */
  get decided(): boolean {
    return this.verdict !== null;
  }

  /** After the last piece, or once decided. */
  broken(): boolean {
    return this.verdict ?? true;
  }
}

export function jpegBroken(pieces: Iterable<Uint8Array>): boolean {
  const inspector = new JpegInspector();
  for (const piece of pieces) inspector.feed(piece);
  return inspector.broken();
}

/** Bounds of the walk through the chunks: a usual encoder writes a few thousand at most. */
export const PNG_MAX_CHUNKS = 100_000;
/** The unpacked length of an 8192 × 8192 picture at 16-bit RGBA fits (537 MB). Only counted, never kept. */
export const PNG_MAX_RAW_BYTES = 600 * 1024 * 1024;

const CHANNELS: Readonly<Record<number, number>> = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 };
/** First column, first row, column step, row step of the seven passes of an interlaced picture (Adam7). */
const ADAM7 = [[0, 0, 8, 8], [4, 0, 8, 8], [0, 4, 4, 8], [2, 0, 4, 4], [0, 2, 2, 4], [1, 0, 2, 2], [0, 1, 1, 2]] as const; // prettier-ignore

/** How long the unpacked data must be: every row of every pass is a filter byte and its pixels. */
export function rawLength(width: number, height: number, depth: number, colour: number, interlace: number) {
  const bits = depth * (CHANNELS[colour] ?? 0);
  return (interlace ? ADAM7 : [[0, 0, 1, 1] as const]).reduce((total, [x, y, dx, dy]) => {
    const columns = Math.ceil((width - x) / dx);
    const rows = Math.ceil((height - y) / dy);
    return columns > 0 && rows > 0 ? total + rows * (1 + Math.ceil((columns * bits) / 8)) : total;
  }, 0);
}

/**
 * `broken`: the chunks do not get from the header over the data to IEND. `unchecked`: nothing more can be told.
 * `length`: what the data has to unpack to.
 */
export type PngResult = 'broken' | 'unchecked' | { readonly length: number };

/** Walks the chunks of a PNG fed piece by piece; `data` gets the content of the IDAT chunks, with its place. */
export class PngInspector {
  /** Position in the file of the next byte to be fed. */
  private at = 0;
  /** The signature is skipped: detectFileType has seen it. */
  private skip = 8;
  private readonly head = new Uint8Array(13);
  private filled = 0;
  private want: 'header' | 'ihdr' = 'header';
  private type = '';
  private size = 0;
  private chunks = 0;
  private idat = 0;
  /** Bytes of the current chunk (and its CRC) still to pass. */
  private rest = 0;
  private length = 0;
  private apple = false;
  private result_: PngResult | null = null;

  feed(bytes: Uint8Array, data?: (piece: Uint8Array, offset: number) => void): void {
    let i = 0;
    while (i < bytes.length && this.result_ === null) {
      const left = bytes.length - i;
      if (this.skip > 0) {
        const n = Math.min(this.skip, left);
        this.skip -= n;
        i += n;
      } else if (this.rest > 0) {
        const n = Math.min(this.rest, left);
        // The last four bytes are the CRC.
        const content = Math.min(n, this.rest - 4);
        if (this.type === 'IDAT' && content > 0) data?.(bytes.subarray(i, i + content), this.at + i);
        this.rest -= n;
        i += n;
      } else {
        const need = this.want === 'ihdr' ? 13 : 8;
        const n = Math.min(need - this.filled, left);
        this.head.set(bytes.subarray(i, i + n), this.filled);
        this.filled += n;
        i += n;
        if (this.filled === need) this.take();
      }
    }
    this.at += bytes.length;
  }

  private take(): void {
    this.filled = 0;
    const view = new DataView(this.head.buffer);
    if (this.want === 'ihdr') {
      const colour = view.getUint8(9);
      if (colour in CHANNELS)
        this.length = rawLength(view.getUint32(0), view.getUint32(4), view.getUint8(8), colour, view.getUint8(12));
      this.want = 'header';
      this.rest = this.size - 13 + 4;
      return;
    }
    if (this.chunks++ >= PNG_MAX_CHUNKS) {
      this.result_ = 'unchecked';
      return;
    }
    this.size = view.getUint32(0);
    this.type = String.fromCharCode(...this.head.subarray(4, 8));
    if (this.type === 'IEND') {
      if (this.idat === 0) this.result_ = 'broken';
      else this.result_ = this.apple || this.length === 0 ? 'unchecked' : { length: this.length };
      return;
    }
    this.apple ||= this.type === 'CgBI';
    if (this.type === 'IDAT') this.idat++;
    if (this.type === 'IHDR' && this.size >= 13) this.want = 'ihdr';
    else this.rest = this.size + 4;
  }

  /** `broken` also while IEND has not been seen; `decided` tells whether feeding more can change it. */
  result(): PngResult {
    return this.result_ ?? 'broken';
  }

  get decided(): boolean {
    return this.result_ !== null;
  }
}
