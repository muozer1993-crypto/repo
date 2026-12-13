/**
 * Proof photos on their way to the disk: only real images, and nothing the phone
 * wrote about where and when they were taken.
 *
 * An Android camera shot keeps its GPS: expo-image-picker re-encodes the photo and
 * then copies the EXIF over, location included, into a file the camera wrote for
 * the app, where Android's own location redaction never applies. A çelınc's
 * players are friends of its creator, not always of each other, and anybody with
 * the URL can open a photo: a "water glass at home" proof would hand a
 * friend-of-a-friend the kitchen's coordinates. The APKs already on phones keep
 * sending such files, so the server strips them.
 *
 * It walks the container by hand, with no image library: the pixels are never
 * decoded or re-encoded, only the metadata blocks around them, and whatever
 * follows the picture, are left out. When a JPEG (up to its first scan) or a WebP
 * does not read the way its format says, the answer is null and the upload is
 * refused; a photo stored half-understood could be a broken one, or one that
 * still says where somebody lives. (A PNG cut short goes as it came: past the cut
 * there is no chunk left to drop.)
 */
import fs from 'node:fs';
import path from 'node:path';

export type ImageKind = 'jpg' | 'png' | 'webp';

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

/** What the bytes are, whatever the client declared. */
export function sniffImage(buf: Buffer): ImageKind | null {
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) return 'jpg';
  if (buf.length >= 8 && buf.subarray(0, 8).equals(PNG_SIGNATURE)) return 'png';
  if (buf.length >= 12 && buf.toString('latin1', 0, 4) === 'RIFF' && buf.toString('latin1', 8, 12) === 'WEBP') return 'webp';
  return null;
}

/**
 * The same image without its EXIF/GPS (but for which way up it goes), XMP, IPTC
 * and text blocks, and without whatever follows it, or null when the file is
 * broken in a way that makes "the same image" a guess.
 */
export function stripMetadata(buf: Buffer, kind: ImageKind): Buffer | null {
  if (kind === 'jpg') return stripJpeg(buf);
  if (kind === 'png') return stripPng(buf);
  return stripWebp(buf);
}

const JPEG_SOI = 0xd8;
const JPEG_EOI = 0xd9;
const JPEG_SOS = 0xda;
const JPEG_APP1 = 0xe1;
const JPEG_APP2 = 0xe2;
/** APP1 (Exif, where the GPS is, and XMP), APP13 (Photoshop's IPTC) and COM. */
const JPEG_DROPPED = new Set([0xe1, 0xed, 0xfe]);

/**
 * The most segments a JPEG may have up to its first scan, and the most chunks a
 * WebP may have; past it the file is refused. A phone's JPEG has a few dozen
 * there, and even 5 MB of 64 KB APP segments is about 80. Each one is a step of
 * the walk and a piece kept: 5 MB of 2-byte markers held the event loop every
 * friend shares for half a second, and a refused photo costs no hour
 * (routes/uploads.ts), so nothing stopped the next one. A JPEG's walk stops
 * there after its first scan too, and the rest goes as it came.
 */
export const MAX_SEGMENTS = 1024;

/**
 * The most 0xFF bytes a JPEG's walk stops at in the coded data of its scans, all
 * of them together. A phone's 5 MB photo has about 20,000 there (about one byte in
 * 256 of coded data is a stuffed 0xFF), 120,000 with a restart after every block;
 * 5 MB of stuffed bytes made 2.6 million stops, 25 ms a file. Past it the rest
 * goes as it came, as every JPEG did before the walk looked for where a scan ends.
 */
export const MAX_SCAN_STOPS = 250_000;

/**
 * Segments are copied one by one, the dropped ones left out: APP0, the ICC
 * profile in APP2, Adobe's APP14, every table and every scan stay, a scan's
 * coded data byte for byte, as it is the picture. Between the scans of a
 * progressive JPEG the same blocks go. The file ends at the main image's EOI:
 * what a phone puts after it is no part of that picture, and can say more than
 * the Exif did. An MPF second image carries its own Exif, GPS included (the MPF
 * index in APP2 points at it and goes too), a motion photo its video with the
 * sound, Samsung's trailer the capture time to the millisecond.
 *
 * The first Exif's Orientation is all that comes back of it, in a fresh APP1
 * where the old one stood (`orientationApp1`): a phone that stores a portrait
 * shot lying down and says so only there would otherwise have it shown sideways.
 *
 * Up to the first scan, a file that does not read right is refused. From the
 * first scan on nothing is: a file cut short, or with a tail that makes no
 * sense, keeps what is left as it came, as every JPEG did before the walk went
 * past the first scan, so no photo that went up then is refused now.
 */
function stripJpeg(buf: Buffer): Buffer | null {
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== JPEG_SOI) return null;
  const kept: Buffer[] = [buf.subarray(0, 2)];
  let at = 2;
  let segments = 0;
  let scanned = false;
  let exifSeen = false;
  /** What the scans have left of `MAX_SCAN_STOPS`. */
  const stops = { left: MAX_SCAN_STOPS };
  /** Where the walk cannot go on: no picture before the first scan, the rest as it came after it. */
  const rest = (): Buffer | null => (scanned ? Buffer.concat([...kept, buf.subarray(at)]) : null);
  while (at < buf.length) {
    if (buf[at] !== 0xff) return rest();
    if (++segments > MAX_SEGMENTS) return rest();
    // a marker may be preceded by any number of 0xFF fill bytes; they go along with it
    let code = at + 1;
    while (code < buf.length && buf[code] === 0xff) code += 1;
    if (code >= buf.length) return rest();
    const marker = buf[code];
    if (marker === JPEG_SOS) scanned = true;
    // the main image ends here, and so does the file
    if (marker === JPEG_EOI && scanned) {
      kept.push(buf.subarray(at, code + 1));
      return Buffer.concat(kept);
    }
    // RST0-7 and TEM stand alone, without a length
    if ((marker >= 0xd0 && marker <= 0xd7) || marker === 0x01) {
      kept.push(buf.subarray(at, code + 1));
      at = code + 1;
      continue;
    }
    // an end before any scan (no picture to keep), a second start or a stuffed byte
    if (marker === JPEG_EOI || marker === JPEG_SOI || marker === 0x00) return rest();
    if (code + 3 > buf.length) return rest();
    const end = code + 1 + buf.readUInt16BE(code + 1);
    if (end < code + 3 || end > buf.length) return rest();
    if (marker === JPEG_SOS) {
      const coded = scanEnd(buf, end, stops);
      kept.push(buf.subarray(at, coded));
      at = coded;
      continue;
    }
    const mpfIndex = marker === JPEG_APP2 && payloadStarts(buf, code, end, 'MPF\0');
    if (!JPEG_DROPPED.has(marker) && !mpfIndex) {
      kept.push(buf.subarray(at, end));
    } else if (marker === JPEG_APP1 && !scanned && !exifSeen && payloadStarts(buf, code, end, 'Exif\0\0')) {
      exifSeen = true;
      const orientation = exifOrientation(buf, code + 9, end);
      if (orientation >= 2 && orientation <= 8) kept.push(orientationApp1(orientation));
    }
    at = end;
  }
  return rest();
}

/** Whether the payload of the segment whose marker is at `code` and that ends at `end` starts with `id`. */
function payloadStarts(buf: Buffer, code: number, end: number, id: string): boolean {
  return end - (code + 3) >= id.length && buf.toString('latin1', code + 3, code + 3 + id.length) === id;
}

/**
 * IFD0's Orientation (1-8 when sane) in the Exif whose TIFF data runs from
 * `tiff` to `end`, or 0 when it holds none a viewer would go by: a SHORT, one of
 * it. Every read is checked against `end` first, so Exif that does not add up is
 * no orientation, never an error, and the photo is not refused for it.
 */
function exifOrientation(buf: Buffer, tiff: number, end: number): number {
  if (tiff + 8 > end) return 0;
  const order = buf.toString('latin1', tiff, tiff + 2);
  if (order !== 'II' && order !== 'MM') return 0;
  const u16 = (at: number): number => (order === 'II' ? buf.readUInt16LE(at) : buf.readUInt16BE(at));
  const u32 = (at: number): number => (order === 'II' ? buf.readUInt32LE(at) : buf.readUInt32BE(at));
  if (u16(tiff + 2) !== 42) return 0;
  const ifd = tiff + u32(tiff + 4);
  if (ifd + 2 > end) return 0;
  const count = u16(ifd);
  if (ifd + 2 + count * 12 > end) return 0;
  for (let entry = ifd + 2; entry < ifd + 2 + count * 12; entry += 12) {
    if (u16(entry) === 0x0112) return u16(entry + 2) === 3 && u32(entry + 4) === 1 ? u16(entry + 8) : 0;
  }
  return 0;
}

/**
 * A fresh Exif APP1 holding IFD0's Orientation and nothing else, no place, no
 * phone, no time: little-endian, one entry, no next IFD. It never copies a byte of
 * the photo's own Exif, and the same value always gives the same bytes, so a
 * stripped photo strips to itself and the start's pass leaves it alone.
 */
function orientationApp1(orientation: number): Buffer {
  const app1 = Buffer.from('ffe10022457869660000' + '49492a0008000000' + '0100' + '120103000100000000000000' + '00000000', 'hex');
  app1[28] = orientation;
  return app1;
}

/**
 * Where the coded data of a scan starting at `from` ends: at the first marker
 * that is no part of it (its fill bytes included), or at the end of the file.
 * Inside the data a 0xFF is followed by 0x00 (a stuffed byte), by RST0-7 (a
 * restart) or by more 0xFF. Each 0xFF, a fill byte too, is a stop taken from
 * `stops`; once they run out, the data is taken to go on to the end of the file.
 */
function scanEnd(buf: Buffer, from: number, stops: { left: number }): number {
  let at = buf.indexOf(0xff, from);
  while (at !== -1) {
    let code = at;
    while (code < buf.length && buf[code] === 0xff) {
      if (--stops.left < 0) return buf.length;
      code += 1;
    }
    if (code >= buf.length) return at;
    const next = buf[code];
    if (next !== 0x00 && (next < 0xd0 || next > 0xd7)) return at;
    at = buf.indexOf(0xff, code + 1);
  }
  return buf.length;
}

/** eXIf is EXIF itself; the text chunks hold whatever an app wrote, GPS included; tIME is when. */
const PNG_DROPPED = new Set(['eXIf', 'tEXt', 'zTXt', 'iTXt', 'tIME']);

/**
 * The most chunks a PNG may have; past it the file is refused. libpng writes the
 * picture in IDATs of 8 KB, about 640 for a 5 MB one, other encoders in bigger
 * ones. 5 MB of empty chunks, 437,000 steps of the walk, held the event loop
 * 100 ms an upload, and the start's pass, which reads every PNG whole, as long
 * again for each one stored.
 */
export const MAX_PNG_CHUNKS = 10_000;

/**
 * Whole chunks are copied or left out, so every kept chunk keeps its own CRC,
 * and the file ends at IEND: what an app put after it is no part of the image.
 * A chunk whose length runs past the end goes out with the rest of the file as
 * it came: there is no chunk after it to drop, and the bytes stay the client's.
 * Chunks kept side by side are copied as one piece.
 */
function stripPng(buf: Buffer): Buffer | null {
  if (buf.length < 8 || !buf.subarray(0, 8).equals(PNG_SIGNATURE)) return null;
  const kept: Buffer[] = [];
  /** Where the piece being kept starts: the signature, or the end of the last chunk left out. */
  let from = 0;
  let at = 8;
  let chunks = 0;
  while (at + 8 <= buf.length) {
    const end = at + 12 + buf.readUInt32BE(at);
    if (end > buf.length) break;
    if (++chunks > MAX_PNG_CHUNKS) return null;
    const type = buf.toString('latin1', at + 4, at + 8);
    if (PNG_DROPPED.has(type)) {
      kept.push(buf.subarray(from, at));
      from = end;
    }
    at = end;
    if (type === 'IEND') return Buffer.concat([...kept, buf.subarray(from, at)]);
  }
  kept.push(buf.subarray(from));
  return Buffer.concat(kept);
}

/** VP8X's flags for "there is an EXIF chunk" and "there is an XMP chunk". */
const VP8X_EXIF = 0x08;
const VP8X_XMP = 0x04;

/**
 * A RIFF file: 'RIFF', the size of what follows, 'WEBP', then chunks padded to
 * an even length. EXIF and XMP chunks are left out, VP8X stops announcing them,
 * and the RIFF size is written for what is left. Anything past the RIFF's own
 * end is not part of the image and is not kept.
 */
function stripWebp(buf: Buffer): Buffer | null {
  if (sniffImage(buf) !== 'webp') return null;
  const riffEnd = 8 + buf.readUInt32LE(4);
  if (riffEnd < 12 || riffEnd > buf.length) return null;
  const kept: Buffer[] = [];
  let at = 12;
  let chunks = 0;
  while (at < riffEnd) {
    if (at + 8 > riffEnd) return null;
    if (++chunks > MAX_SEGMENTS) return null;
    const fourcc = buf.toString('latin1', at, at + 4);
    const size = buf.readUInt32LE(at + 4);
    const end = at + 8 + size + (size % 2);
    if (end > riffEnd) return null;
    if (fourcc !== 'EXIF' && fourcc !== 'XMP ') {
      let chunk = buf.subarray(at, end);
      if (fourcc === 'VP8X') {
        if (size < 10) return null;
        chunk = Buffer.from(chunk);
        chunk[8] &= ~(VP8X_EXIF | VP8X_XMP);
      }
      kept.push(chunk);
    }
    at = end;
  }
  const header = Buffer.from(buf.subarray(0, 12));
  const body = Buffer.concat(kept);
  header.writeUInt32LE(4 + body.length, 4);
  return Buffer.concat([header, body]);
}

export interface ScrubResult {
  /** image files looked at */
  checked: number;
  /** files that carried metadata and were rewritten without it */
  cleaned: number;
  /** files that could not be read or rewritten; left as they were, tried again at the next start */
  failed: number;
}

const SCRUBBED = /\.(jpe?g|png|webp)$/i;

/**
 * A phone's JPEG has every block before its first scan in the first few KB. The
 * pass runs at every start, so a clean JPEG costs this much reading, not the
 * whole photo, once the folder has been read whole (`WHOLE_PASS_DONE`).
 */
const JPEG_HEAD_BYTES = 64 * 1024;

/**
 * Left in the uploads folder by a pass that read every JPEG whole, at least one,
 * and failed on none. A server from before the strip stopped at the main image's
 * end stored whatever followed it, a second image's GPS or a video, and a clean
 * head says nothing about that; a photo stored since ends at its picture. The
 * mark stands for every JPEG in the folder, the ones copied in after it too, so a
 * pass that read none leaves none: a new install's first start finds its folder
 * empty, and the old PC's photos are often copied in after that (README, "Yeni
 * bilgisayarda"). A stricter strip needs a new name here, so every photo is read
 * whole once more.
 */
const WHOLE_PASS_DONE = '.koydum-temizlendi';

async function readHead(file: string, bytes: number): Promise<Buffer> {
  const handle = await fs.promises.open(file, 'r');
  try {
    const head = Buffer.alloc(bytes);
    const { bytesRead } = await handle.read(head, 0, bytes, 0);
    return head.subarray(0, bytesRead);
  } finally {
    await handle.close();
  }
}

/**
 * One pass over the uploads folder for the photos stored before the server
 * stripped them, or before it cut what follows a picture. Each one is rewritten
 * only when stripping changed it, and only through a temp file renamed over it,
 * so a crash or a full disk leaves either the old file or the clean one, never
 * half of one. The temp name carries the pid: a second server started by mistake
 * in the same folder never writes into this one's temp file. A file that is not
 * an image, or not one the walker understands, is left exactly as it is: nothing
 * here ever deletes a photo.
 */
export async function scrubUploadDir(dir: string): Promise<ScrubResult> {
  const result: ScrubResult = { checked: 0, cleaned: 0, failed: 0 };
  let names: string[];
  try {
    names = await fs.promises.readdir(dir);
  } catch (err) {
    // no photo was ever uploaded, or no folder to hold one (app.ts already said so)
    const code = (err as NodeJS.ErrnoException).code;
    if (code === 'ENOENT' || code === 'ENOTDIR') return result;
    throw err;
  }
  const readWhole = !names.includes(WHOLE_PASS_DONE);
  let jpegsReadWhole = 0;
  for (const name of names) {
    if (!SCRUBBED.test(name)) continue;
    const file = path.join(dir, name);
    const temp = `${file}.${process.pid}.tmp`;
    try {
      if (!(await fs.promises.lstat(file)).isFile()) continue;
      result.checked += 1;
      const head = await readHead(file, JPEG_HEAD_BYTES);
      const kind = sniffImage(head);
      if (!kind) continue;
      // Once every photo in the folder ends at its picture, a JPEG head that holds
      // the first scan and nothing to drop stands for the whole file: the walker
      // keeps a scan cut short as it came. A PNG or WebP may carry its text after
      // the pixels: those are read whole.
      const whole = head.length < JPEG_HEAD_BYTES;
      if (kind === 'jpg' && !whole && !readWhole && stripMetadata(head, kind)?.equals(head)) continue;
      const original = whole ? head : await fs.promises.readFile(file);
      if (kind === 'jpg') jpegsReadWhole += 1;
      const clean = stripMetadata(original, kind);
      if (!clean || clean.equals(original)) continue;
      await fs.promises.writeFile(temp, clean, { flush: true });
      await fs.promises.rename(temp, file);
      result.cleaned += 1;
    } catch {
      result.failed += 1;
      // only ever our own temp file; the photo itself was not touched
      await fs.promises.rm(temp, { force: true }).catch(() => undefined);
    }
  }
  // without it the next start reads every JPEG whole again, which costs time and nothing else
  if (readWhole && jpegsReadWhole > 0 && result.failed === 0) {
    await fs.promises.writeFile(path.join(dir, WHOLE_PASS_DONE), '').catch(() => undefined);
  }
  return result;
}
