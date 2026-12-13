/**
 * Proof photos without what the phone wrote into them (src/services/images.ts):
 * what the bytes are, whatever the client said, and each format walked by hand,
 * the metadata blocks left out and every byte of the picture kept. Plus the pass
 * at every start over the photos stored before any of this.
 */
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import zlib from 'node:zlib';
import { afterEach, describe, expect, it, vi } from 'vitest';
import { LIMITS } from '@koydum/shared';
import { MAX_PNG_CHUNKS, MAX_SCAN_STOPS, MAX_SEGMENTS, scrubUploadDir, sniffImage, stripMetadata } from '../src/services/images.js';
import { GPS_MARKER, JPEG_1X1, JPEG_WITH_GPS, authed, makeApp, multipart, registerUser } from './helpers.js';

/** A real 1×1 PNG: signature, IHDR, IDAT, IEND. */
const PNG_1X1 = Buffer.from(
  'iVBORw0KGgoAAAANSUhEUgAAAAEAAAABCAIAAACQd1PeAAAADElEQVR4nGM4UaEBAAN0AWnL+tDXAAAAAElFTkSuQmCC',
  'base64',
);

/** A real 1×1 lossy WebP in the extended format: VP8X (EXIF flag on), VP8, and an EXIF chunk naming the camera "KOYDUM". */
const WEBP_WITH_EXIF = Buffer.from(
  'UklGRnYAAABXRUJQVlA4WAoAAAAIAAAAAAAAAAAAVlA4IC4AAADQAQCdASoBAAEAAUAmJaACdLoB+AADsAD+pNf/TSPGkeNI+Yt/84ljqd3aAAAARVhJRiIAAABNTQAqAAAACAABAQ8AAgAAAAcAAAAaAAAAAEtPWURVTQAA',
  'base64',
);

/** The same picture in the simple format: VP8 and nothing else. */
const WEBP_SIMPLE = Buffer.from(
  'UklGRjoAAABXRUJQVlA4IC4AAADQAQCdASoBAAEAAUAmJaACdLoB+AADsAD+pNf/TSPGkeNI+Yt/84ljqd3aAAAA',
  'base64',
);

/**
 * JPEGs as libjpeg writes them (through Pillow), with nothing to drop: the walk must
 * give each one back byte for byte. A progressive one, six scans with a Huffman
 * table before each and a stuffed 0xFF in one; a baseline one with a restart
 * interval, RST0-RST6 between its blocks and a stuffed 0xFF among them.
 */
const JPEG_PROGRESSIVE = Buffer.from(
  '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAA0JCgsKCA0LCgsODg0PEyAVExISEyccHhcgLikxMC4pLSwzOko+MzZGNywtQFdBRkxOUlNSMj5aYVpQYEpRUk//wgALCAAQABABAREA/8QAFQABAQAAAAAAAAAAAAAAAAAAAQD/2gAIAQEAAAABhP/EABgQAQADAQAAAAAAAAAAAAAAAAEAAhEi/9oACAEBAAEFAs5ILSro/wD/xAAgEAABBAEEAwAAAAAAAAAAAAABAAIRMRIhIkGBodHh/9oACAEBAAY/AtzYaaB08crFzZIoH0FIENqQI+oQ3FtVfS//xAAeEAADAAIBBQAAAAAAAAAAAAABESEAQVExcYGRof/aAAgBAQABPyEQnFEfYyDWLpXa9yBvOXCxQF6W3zpiwxMMByinzzn/2gAIAQEAAAAQ3//EABoQAQEBAQEBAQAAAAAAAAAAAAERIQAxQVH/2gAIAQEAAT8QYj3QCCGzKnuV87UnbBoLgosFFvuQDgJTj9gVLaDj8N4NhSufkYzDUyiFnf/Z',
  'base64',
);
const JPEG_RESTARTS = Buffer.from(
  '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAA0JCgsKCA0LCgsODg0PEyAVExISEyccHhcgLikxMC4pLSwzOko+MzZGNywtQFdBRkxOUlNSMj5aYVpQYEpRUk//wAALCAAQACABAREA/8QAFwAAAwEAAAAAAAAAAAAAAAAAAAECA//EACQQAAICAgIBAwUAAAAAAAAAAAECAxEEEhMhACIxQRQjYXGh/90ABAAB/9oACAEBAAA/AFKIuY40hi+kNImgaOMyahxcaqXcD0EliKvqrF//0CZcgoY2i4jKoMcDiyVIJFQL10w6Z2I6F+f/0SeDKWeJZcaU5HKQoWNZpIgAtMI+o4yQACDd7WLq/P/SzikGRnxyFWk4V3mmjCZHGBbVu+qBPV7KOqPt7ef/06ghTHxRLHeMiUIniiOPEz9sbN8jdE+n51FD58//1FloUAx5Y448KYpxgwOqFlAuowORl/ZA2I/F/wD/1YaNeAQsdpY0X7ciqXB1YjWBOlbsU7dC6Iqj5//WoAZjvBxSHLSUUUAmaMXqwCVxo3Q2F/2j5//Z',
  'base64',
);

/**
 * An MPO as Pillow writes one: a picture with the MPF index in its APP2, and after
 * its EOI a second picture whose own Exif says where it was taken and with what
 * (GPS, "samsung", "SM-S918B-SECOND"). `JPEG_MPO_FIRST` is the first picture saved
 * on its own, without the index.
 */
const JPEG_MPO = Buffer.from(
  '/9j/4AAQSkZJRgABAQAAAQABAAD/4gBoTVBGAElJKgAIAAAAAwAAsAcABAAAADAxMDABsAQAAQAAAAIAAAACsAcAIAAAADIAAAAAAAAAAAADACwBAAAAAAAAAAAAAAAAAACcAQAAEAEAAAAAAAAgICAgICAgICAgICAgICAg/9sAQwANCQoLCggNCwoLDg4NDxMgFRMSEhMnHB4XIC4pMTAuKS0sMzpKPjM2RjcsLUBXQUZMTlJTUjI+WmFaUGBKUVJP/8AACwgACAAIAQERAP/EABQAAQAAAAAAAAAAAAAAAAAAAAL/xAAdEAACAgIDAQAAAAAAAAAAAAABAgMREhMABCIy/9oACAEBAAA/ADIUVXSTqrqCZpBnpWQ3SkRD06kqCMiKN/IF8//Z/9j/4AAQSkZJRgABAQAAAQABAAD/4QDYRXhpZgAATU0AKgAAAAgABAEPAAIAAAAIAAAAPgEQAAIAAAAQAAAARgEyAAIAAAAUAAAAVoglAAQAAAABAAAAagAAAABzYW1zdW5nAFNNLVM5MThCLVNFQ09ORAAyMDI2OjExOjI4IDE4OjMwOjEyAAAEAAEAAgAAAAJOAAAAAAIABQAAAAMAAACgAAMAAgAAAAJFAAAAAAQABQAAAAMAAAC4AAAAAAAAACkAAAABAAAAAAAAAAEAAALiAAAAGQAAABwAAAABAAAAOgAAAAEAAAQgAAAAGf/bAEMADQkKCwoIDQsKCw4ODQ8TIBUTEhITJxweFyAuKTEwLiktLDM6Sj4zNkY3LC1AV0FGTE5SU1IyPlphWlBgSlFST//AAAsIAAgACAEBEQD/xAAUAAEAAAAAAAAAAAAAAAAAAAAC/8QAHRAAAgICAwEAAAAAAAAAAAAAAQIDERITAAQiMv/aAAgBAQAAPwAyFFV0k6q6gmaQZ6VkN0pEQ9OpKgjIijfyBfP/2Q==',
  'base64',
);
const JPEG_MPO_FIRST = Buffer.from(
  '/9j/4AAQSkZJRgABAQAAAQABAAD/2wBDAA0JCgsKCA0LCgsODg0PEyAVExISEyccHhcgLikxMC4pLSwzOko+MzZGNywtQFdBRkxOUlNSMj5aYVpQYEpRUk//wAALCAAIAAgBAREA/8QAFAABAAAAAAAAAAAAAAAAAAAAAv/EAB0QAAICAgMBAAAAAAAAAAAAAAECAxESEwAEIjL/2gAIAQEAAD8AMhRVdJOquoJmkGelZDdKREPTqSoIyIo38gXz/9k=',
  'base64',
);

/** A JPEG marker segment: FF, the marker, the length (which counts itself), the payload. */
function segment(marker: number, payload: Buffer | string): Buffer {
  const data = typeof payload === 'string' ? Buffer.from(payload, 'latin1') : payload;
  const head = Buffer.from([0xff, marker, 0, 0]);
  head.writeUInt16BE(data.length + 2, 2);
  return Buffer.concat([head, data]);
}

/** `JPEG_1X1` with these segments between its SOI and the rest. */
function jpegWith(...segments: Buffer[]): Buffer {
  return Buffer.concat([JPEG_1X1.subarray(0, 2), ...segments, JPEG_1X1.subarray(2)]);
}

/** Where the TIFF data starts in an Exif APP1: after FF E1, the length and "Exif\0\0". */
const TIFF = 10;

/**
 * An Exif APP1 as a camera writes one, in either byte order: IFD0 with Make
 * "KOYDUM", the Orientation entry given (type, count, value) and the GPS IFD's
 * offset, then the GPS IFD with `GPS_MARKER` as its processing method.
 */
function cameraExif(order: 'II' | 'MM', orientation?: { type: number; count: number; value: number }): Buffer {
  const tiff = Buffer.alloc(108 + GPS_MARKER.length);
  const u16 = (at: number, value: number) => (order === 'II' ? tiff.writeUInt16LE(value, at) : tiff.writeUInt16BE(value, at));
  const u32 = (at: number, value: number) => (order === 'II' ? tiff.writeUInt32LE(value, at) : tiff.writeUInt32BE(value, at));
  tiff.write(order, 0, 'latin1');
  u16(2, 42);
  u32(4, 8);
  const entries = [{ tag: 0x010f, type: 2, count: 7, value: 80 }];
  if (orientation) entries.push({ tag: 0x0112, ...orientation });
  entries.push({ tag: 0x8825, type: 4, count: 1, value: 90 });
  u16(8, entries.length);
  entries.forEach(({ tag, type, count, value }, i) => {
    u16(10 + 12 * i, tag);
    u16(12 + 12 * i, type);
    u32(14 + 12 * i, count);
    if (type === 3) u16(18 + 12 * i, value);
    else u32(18 + 12 * i, value);
  });
  tiff.write('KOYDUM\0', 80, 'latin1');
  // the GPS IFD: one entry pointing at the marker
  u16(90, 1);
  u16(92, 0x001b);
  u16(94, 7);
  u32(96, GPS_MARKER.length);
  u32(100, 108);
  tiff.write(GPS_MARKER, 108, 'latin1');
  return segment(0xe1, Buffer.concat([Buffer.from('Exif\0\0', 'latin1'), tiff]));
}

/** What the server writes back for Orientation 6: a little-endian Exif APP1 with that one entry. */
const ORIENTATION_6 = Buffer.from('ffe10022457869660000' + '49492a0008000000' + '0100' + '120103000100000006000000' + '00000000', 'hex');

/** An MP4 box: its size (which counts itself), its type, what it holds. */
function mp4Box(type: string, ...content: Buffer[]): Buffer {
  const body = Buffer.concat([Buffer.from(type, 'latin1'), ...content]);
  const size = Buffer.alloc(4);
  size.writeUInt32BE(body.length + 4);
  return Buffer.concat([size, body]);
}

/** The video a motion photo carries after its picture, the place it was shot in its `©xyz`. */
const MOTION_VIDEO = Buffer.concat([
  mp4Box('ftyp', Buffer.from('mp42\0\0\0\0isommp42', 'latin1')),
  mp4Box('moov', mp4Box('udta', mp4Box('\xa9xyz', Buffer.from('\0\x12\x15\xc7+41.0082+028.9784/', 'latin1')))),
  mp4Box('mdat', Buffer.alloc(256, 0x17)),
]);

/**
 * The trailer Samsung's camera puts after the picture: tagged blocks (here the
 * capture time to the millisecond and the mobile country code), their SEFH index,
 * its length and "SEFT".
 */
const SAMSUNG_TRAILER = ((): Buffer => {
  const blocks = (
    [
      [0x0a01, 'Image_UTC_Data', '1732816212345'],
      [0x0aa1, 'MCC_Data', '286'],
    ] as const
  ).map(([code, name, value]) => {
    const head = Buffer.alloc(8);
    head.writeUInt16LE(code, 2);
    head.writeUInt32LE(name.length, 4);
    return { code, bytes: Buffer.concat([head, Buffer.from(name + value, 'latin1')]) };
  });
  const index = Buffer.alloc(12 + 12 * blocks.length);
  index.write('SEFH', 0, 'latin1');
  index.writeUInt32LE(107, 4);
  index.writeUInt32LE(blocks.length, 8);
  // each entry: the block's code, how far before the index it starts, its length
  let back = blocks.reduce((sum, block) => sum + block.bytes.length, 0);
  blocks.forEach((block, i) => {
    index.writeUInt16LE(block.code, 14 + 12 * i);
    index.writeUInt32LE(back, 16 + 12 * i);
    index.writeUInt32LE(block.bytes.length, 20 + 12 * i);
    back -= block.bytes.length;
  });
  const end = Buffer.alloc(8);
  end.writeUInt32LE(index.length);
  end.write('SEFT', 4, 'latin1');
  return Buffer.concat([...blocks.map((block) => block.bytes), index, end]);
})();

/** Where `JPEG_PROGRESSIVE`'s second scan starts: the Huffman table after the first scan's coded data. */
const SECOND_SCAN = JPEG_PROGRESSIVE.indexOf(Buffer.from([0xff, 0xc4]), JPEG_PROGRESSIVE.indexOf(Buffer.from([0xff, 0xda])));

/** Whether `buf` holds the bytes of `expected`, for buffers of megabytes: `toEqual` compares them one by one, for seconds. */
const sameBytes = (buf: Buffer | null, expected: Buffer): boolean => buf !== null && buf.equals(expected);

/** `count` stuffed bytes, 0xFF 0x00 each, as a scan's coded data holds a 0xFF. */
const stuffing = (count: number): Buffer => Buffer.alloc(count * 2).fill(Buffer.from([0xff, 0x00]));

/** `jpeg` with `counts[i]` stuffed bytes at the start of its i-th scan's coded data. */
function stuffScans(jpeg: Buffer, counts: number[]): Buffer {
  const parts: Buffer[] = [];
  let from = 0;
  for (const count of counts) {
    const sos = jpeg.indexOf(Buffer.from([0xff, 0xda]), from);
    const coded = sos + 2 + jpeg.readUInt16BE(sos + 2);
    parts.push(jpeg.subarray(from, coded), stuffing(count));
    from = coded;
  }
  return Buffer.concat([...parts, jpeg.subarray(from)]);
}

/** A PNG chunk with a real CRC. */
function pngChunk(type: string, data: Buffer | string): Buffer {
  const body = Buffer.concat([Buffer.from(type, 'latin1'), typeof data === 'string' ? Buffer.from(data, 'latin1') : data]);
  const length = Buffer.alloc(4);
  length.writeUInt32BE(body.length - 4);
  const crc = Buffer.alloc(4);
  crc.writeUInt32BE(zlib.crc32(body));
  return Buffer.concat([length, body, crc]);
}

/** PNG_1X1's chunks: [IHDR, IDAT, IEND], each with its length and CRC. */
function pngChunks(): Buffer[] {
  const chunks: Buffer[] = [];
  for (let at = 8; at < PNG_1X1.length; ) {
    const end = at + 12 + PNG_1X1.readUInt32BE(at);
    chunks.push(PNG_1X1.subarray(at, end));
    at = end;
  }
  return chunks;
}

/** PNG_1X1 with empty private chunks after its IHDR, `count` chunks in all. */
function pngWithChunks(count: number): Buffer {
  const [ihdr, idat, iend] = pngChunks();
  return Buffer.concat([PNG_1X1.subarray(0, 8), ihdr, Buffer.alloc((count - 3) * 12).fill(pngChunk('juNk', '')), idat, iend]);
}

/** The fourccs of a WebP's chunks, walked the way a decoder would; throws when the sizes do not add up. */
function webpChunks(buf: Buffer): string[] {
  expect(buf.readUInt32LE(4)).toBe(buf.length - 8);
  const found: string[] = [];
  let at = 12;
  while (at < buf.length) {
    const size = buf.readUInt32LE(at + 4);
    found.push(buf.toString('latin1', at, at + 4));
    at += 8 + size + (size % 2);
  }
  expect(at).toBe(buf.length);
  return found;
}

describe('sniffImage', () => {
  it('goes by the bytes', () => {
    expect(sniffImage(JPEG_1X1)).toBe('jpg');
    expect(sniffImage(PNG_1X1)).toBe('png');
    expect(sniffImage(WEBP_WITH_EXIF)).toBe('webp');
    expect(sniffImage(Buffer.from('<html><script>alert(1)</script></html>'))).toBeNull();
    expect(sniffImage(Buffer.from('%PDF-1.7\n%âãÏÓ\n', 'latin1'))).toBeNull();
    expect(sniffImage(Buffer.from('RIFF\x24\x00\x00\x00WAVEfmt ', 'latin1'))).toBeNull();
    expect(sniffImage(Buffer.alloc(0))).toBeNull();
  });
});

describe('stripMetadata: JPEG', () => {
  it('drops the Exif APP1 with the GPS in it and keeps the picture, byte for byte', () => {
    const clean = stripMetadata(JPEG_WITH_GPS, 'jpg')!;
    expect(clean.includes('Exif')).toBe(false);
    expect(clean.includes(GPS_MARKER)).toBe(false);
    expect(clean.subarray(0, 2).toString('hex')).toBe('ffd8');
    expect(clean.subarray(-2).toString('hex')).toBe('ffd9');
    // the JFIF APP0 stays where it was
    expect(clean.subarray(2, 4).toString('hex')).toBe('ffe0');
    expect(clean.toString('latin1', 6, 10)).toBe('JFIF');
    expect(clean).toEqual(JPEG_1X1);
  });

  it('drops XMP, IPTC and comments, keeps the ICC profile and the fill bytes', () => {
    const icc = segment(0xe2, 'ICC_PROFILE\0\x01\x01profil');
    const filled = Buffer.concat([Buffer.from([0xff, 0xff]), segment(0xee, 'Adobe\0renk').subarray(1)]);
    const dirty = jpegWith(
      segment(0xe1, `http://ns.adobe.com/xap/1.0/\0<x:xmpmeta>${GPS_MARKER}</x:xmpmeta>`),
      icc,
      segment(0xed, `Photoshop 3.0\0${GPS_MARKER}`),
      filled,
      segment(0xfe, `kanit ${GPS_MARKER}`),
    );
    const clean = stripMetadata(dirty, 'jpg')!;
    expect(clean.includes(GPS_MARKER)).toBe(false);
    expect(clean).toEqual(jpegWith(icc, filled));
  });

  it('writes back which way up a shot goes, in a fresh Exif holding nothing else', () => {
    for (const order of ['II', 'MM'] as const) {
      const xmp = segment(0xe1, `http://ns.adobe.com/xap/1.0/\0<x:xmpmeta>${GPS_MARKER}</x:xmpmeta>`);
      // a second Exif after the first one changes nothing
      const later = cameraExif(order, { type: 3, count: 1, value: 3 });
      const shot = jpegWith(xmp, cameraExif(order, { type: 3, count: 1, value: 6 }), later);
      const clean = stripMetadata(shot, 'jpg')!;
      expect(clean).toEqual(jpegWith(ORIENTATION_6));
      expect(clean.includes(GPS_MARKER)).toBe(false);
      expect(clean.includes('KOYDUM')).toBe(false);
      // a stripped photo strips to itself, or the start's pass would rewrite it every time
      expect(stripMetadata(clean, 'jpg')).toEqual(clean);
    }
  });

  it('drops the Exif whole when its orientation is the plain one, missing or does not add up', () => {
    const exifs = [
      cameraExif('II', { type: 3, count: 1, value: 1 }),
      cameraExif('MM'),
      // a LONG instead of a SHORT, two of them, values out of range
      cameraExif('II', { type: 4, count: 1, value: 6 }),
      cameraExif('II', { type: 3, count: 2, value: 6 }),
      cameraExif('MM', { type: 3, count: 1, value: 0 }),
      cameraExif('MM', { type: 3, count: 1, value: 9 }),
      // the TIFF header cut short, and a byte order that is none
      segment(0xe1, 'Exif\0\0II*\0'),
      segment(0xe1, 'Exif\0\0XX*\0\x08\0\0\0\0\0'),
    ];
    // IFD0 past the end of the segment, and more entries than the segment holds
    const farIfd = cameraExif('II', { type: 3, count: 1, value: 6 });
    farIfd.writeUInt32LE(0xfff0, TIFF + 4);
    const manyEntries = cameraExif('MM', { type: 3, count: 1, value: 6 });
    manyEntries.writeUInt16BE(0xffff, TIFF + 8);
    for (const exif of [...exifs, farIfd, manyEntries]) expect(stripMetadata(jpegWith(exif), 'jpg')).toEqual(JPEG_1X1);
  });

  it('ends the file at the main picture: a second image, a video or a camera trailer after it goes', () => {
    // the MPF index and the second picture, with its own GPS
    const mpo = stripMetadata(JPEG_MPO, 'jpg')!;
    expect(mpo).toEqual(JPEG_MPO_FIRST);
    expect(mpo.includes('SM-S918B-SECOND')).toBe(false);
    // a motion photo: the XMP that says so, then the video with where it was shot
    const xmp = segment(0xe1, 'http://ns.adobe.com/xap/1.0/\0<x:xmpmeta GCamera:MotionPhoto="1"/>');
    expect(stripMetadata(Buffer.concat([jpegWith(xmp), MOTION_VIDEO]), 'jpg')).toEqual(JPEG_1X1);
    // Samsung's trailer behind a camera shot with GPS
    expect(stripMetadata(Buffer.concat([JPEG_WITH_GPS, SAMSUNG_TRAILER]), 'jpg')).toEqual(JPEG_1X1);
    // a second JPEG with GPS right behind the first
    expect(stripMetadata(Buffer.concat([JPEG_1X1, JPEG_WITH_GPS]), 'jpg')).toEqual(JPEG_1X1);
  });

  it('drops the MPF index and keeps the ICC profile beside it', () => {
    const icc = segment(0xe2, 'ICC_PROFILE\0\x01\x01profil');
    const mpf = segment(0xe2, 'MPF\0II*\0\x08\0\0\0\0\0');
    expect(stripMetadata(jpegWith(mpf, icc), 'jpg')).toEqual(jpegWith(icc));
  });

  it('keeps every scan byte for byte: progressive ones, restarts, stuffed and fill bytes', () => {
    expect(stripMetadata(JPEG_PROGRESSIVE, 'jpg')).toEqual(JPEG_PROGRESSIVE);
    expect(stripMetadata(JPEG_RESTARTS, 'jpg')).toEqual(JPEG_RESTARTS);
    expect(stripMetadata(Buffer.concat([JPEG_PROGRESSIVE, MOTION_VIDEO]), 'jpg')).toEqual(JPEG_PROGRESSIVE);
    expect(stripMetadata(Buffer.concat([JPEG_RESTARTS, SAMSUNG_TRAILER]), 'jpg')).toEqual(JPEG_RESTARTS);

    // between two scans the same blocks go as before the first one
    const between = Buffer.concat([
      JPEG_PROGRESSIVE.subarray(0, SECOND_SCAN),
      segment(0xfe, `kanit ${GPS_MARKER}`),
      segment(0xe1, `Exif\0\0${GPS_MARKER}`),
      JPEG_PROGRESSIVE.subarray(SECOND_SCAN),
    ]);
    expect(stripMetadata(between, 'jpg')).toEqual(JPEG_PROGRESSIVE);

    // coded data with a stuffed 0xFF, restarts, fill bytes before them, and fill before the EOI
    const scan = Buffer.concat([JPEG_1X1.subarray(0, -10), Buffer.from('12ff0034ffd056ffffd178ffff009affd7bcffffd9', 'hex')]);
    expect(stripMetadata(Buffer.concat([scan, SAMSUNG_TRAILER]), 'jpg')).toEqual(scan);
  });

  it('keeps what a file cut short or odd after its first scan has, as it came', () => {
    // cut inside the coded data, and with no EOI
    expect(stripMetadata(JPEG_RESTARTS.subarray(0, 300), 'jpg')).toEqual(JPEG_RESTARTS.subarray(0, 300));
    expect(stripMetadata(JPEG_WITH_GPS.subarray(0, -2), 'jpg')).toEqual(JPEG_1X1.subarray(0, -2));
    // a table running past the end after the first scan, and a byte where a marker should be
    const overlong = Buffer.concat([JPEG_PROGRESSIVE.subarray(0, SECOND_SCAN), Buffer.from('ffc4ffff', 'hex'), Buffer.from('bozuk')]);
    expect(stripMetadata(overlong, 'jpg')).toEqual(overlong);
    const tableEnd = SECOND_SCAN + 2 + JPEG_PROGRESSIVE.readUInt16BE(SECOND_SCAN + 2);
    const stray = Buffer.concat([JPEG_PROGRESSIVE.subarray(0, tableEnd), Buffer.from('bozuk'), JPEG_PROGRESSIVE.subarray(tableEnd)]);
    expect(stripMetadata(stray, 'jpg')).toEqual(stray);
  });

  it('refuses a file that does not read like a JPEG up to its first scan', () => {
    // a segment whose length runs past the end
    expect(stripMetadata(JPEG_WITH_GPS.subarray(0, 40), 'jpg')).toBeNull();
    // a length shorter than the length field itself
    expect(stripMetadata(jpegWith(Buffer.from([0xff, 0xe1, 0x00, 0x01])), 'jpg')).toBeNull();
    // a byte where a marker should be
    expect(stripMetadata(jpegWith(Buffer.from([0x12, 0x34])), 'jpg')).toBeNull();
    // tables and an end, but no scan: no picture
    expect(stripMetadata(Buffer.from('ffd8ffe000104a46494600010100000100010000ffd9', 'hex'), 'jpg')).toBeNull();
    // cut inside the fill bytes
    expect(stripMetadata(Buffer.from('ffd8ffffff', 'hex'), 'jpg')).toBeNull();
  });

  it('refuses a JPEG with more segments before its first scan than any photo has', () => {
    const repeated = (count: number, bytes: number[]): Buffer => Buffer.alloc(count * bytes.length).fill(Buffer.from(bytes));
    // standalone RST markers, and empty APP0 segments, in front of a real picture
    expect(stripMetadata(jpegWith(repeated(MAX_SEGMENTS, [0xff, 0xd0])), 'jpg')).toBeNull();
    expect(stripMetadata(jpegWith(repeated(MAX_SEGMENTS, [0xff, 0xe0, 0x00, 0x02])), 'jpg')).toBeNull();
    // a thousand pieces of ICC profile still go through
    const icc = Array.from({ length: 1000 }, () => segment(0xe2, 'ICC_PROFILE\0\x01\x01profil'));
    expect(stripMetadata(jpegWith(...icc), 'jpg')).toEqual(jpegWith(...icc));
  });

  it('stops at no more 0xFF bytes in the coded data than any photo has, every scan together, and keeps the rest as it came', () => {
    /** JPEG_1X1 with `count` stuffed bytes at the end of its coded data, and Samsung's trailer after its EOI. */
    const stuffed = (count: number): Buffer =>
      Buffer.concat([JPEG_1X1.subarray(0, -2), stuffing(count), JPEG_1X1.subarray(-2), SAMSUNG_TRAILER]);
    const picture = (file: Buffer): Buffer => file.subarray(0, -SAMSUNG_TRAILER.length);
    // 5 MB of them: each one was a stop of the walk, 25 ms a file, and the trailer went
    const flood = stuffed(LIMITS.UPLOAD_MAX_BYTES / 2 - 1024);
    expect(sameBytes(stripMetadata(flood, 'jpg'), flood)).toBe(true);
    // the EOI is the last stop the walk may make, so the trailer still goes; one more and it stays
    const last = stuffed(MAX_SCAN_STOPS - 1);
    expect(sameBytes(stripMetadata(last, 'jpg'), picture(last))).toBe(true);
    const past = stuffed(MAX_SCAN_STOPS);
    expect(sameBytes(stripMetadata(past, 'jpg'), past)).toBe(true);
    // fill bytes are stops too: 5 MB of them before the EOI were walked twice
    const filled = Buffer.concat([JPEG_1X1.subarray(0, -2), Buffer.alloc(LIMITS.UPLOAD_MAX_BYTES, 0xff), JPEG_1X1.subarray(-2), SAMSUNG_TRAILER]);
    expect(sameBytes(stripMetadata(filled, 'jpg'), filled)).toBe(true);

    // half of them in one scan leaves a motion photo's video out, half in each of two keeps it
    const half = MAX_SCAN_STOPS / 2;
    const oneScan = stuffScans(JPEG_PROGRESSIVE, [half]);
    expect(sameBytes(stripMetadata(Buffer.concat([oneScan, MOTION_VIDEO]), 'jpg'), oneScan)).toBe(true);
    const twoScans = Buffer.concat([stuffScans(JPEG_PROGRESSIVE, [half, half]), MOTION_VIDEO]);
    expect(sameBytes(stripMetadata(twoScans, 'jpg'), twoScans)).toBe(true);
  });
});

describe('stripMetadata: PNG', () => {
  it('drops eXIf, the text chunks and tIME and keeps IHDR, IDAT and IEND untouched', () => {
    const [ihdr, idat, iend] = pngChunks();
    const dirty = Buffer.concat([
      PNG_1X1.subarray(0, 8),
      ihdr,
      pngChunk('eXIf', Buffer.concat([Buffer.from('4d4d002a00000008', 'hex'), Buffer.from(GPS_MARKER, 'latin1')])),
      pngChunk('tEXt', `Comment\0${GPS_MARKER}`),
      pngChunk('iTXt', `XML:com.adobe.xmp\0\0\0\0\0${GPS_MARKER}`),
      pngChunk('zTXt', Buffer.concat([Buffer.from('Raw profile type exif\0\0', 'latin1'), zlib.deflateSync(GPS_MARKER)])),
      idat,
      pngChunk('tIME', Buffer.from('07ea0b0f0c0000', 'hex')),
      iend,
    ]);
    const clean = stripMetadata(dirty, 'png')!;
    expect(clean.includes(GPS_MARKER)).toBe(false);
    expect(clean).toEqual(PNG_1X1);
  });

  it('gives back a PNG cut short as it came', () => {
    const truncated = Buffer.from('89504e470d0a1a0a0000000d49484452', 'hex');
    expect(stripMetadata(truncated, 'png')).toEqual(truncated);
    const cutInIdat = PNG_1X1.subarray(0, 45);
    expect(stripMetadata(cutInIdat, 'png')).toEqual(cutInIdat);
  });

  it('ends the file at IEND', () => {
    const exifAfter = pngChunk('eXIf', Buffer.concat([Buffer.from('4d4d002a00000008', 'hex'), Buffer.from(GPS_MARKER, 'latin1')]));
    expect(stripMetadata(Buffer.concat([PNG_1X1, exifAfter]), 'png')).toEqual(PNG_1X1);
    expect(stripMetadata(Buffer.concat([PNG_1X1, MOTION_VIDEO]), 'png')).toEqual(PNG_1X1);
  });

  it('keeps a picture written in hundreds of IDATs as it was, and drops the text between them', () => {
    // libpng writes its picture in IDATs of 8 KB, about 640 for a 5 MB one
    const [ihdr, , iend] = pngChunks();
    const idats = Array.from({ length: 640 }, (_, i) => pngChunk('IDAT', Buffer.alloc(64, i)));
    const picture = Buffer.concat([PNG_1X1.subarray(0, 8), ihdr, ...idats, iend]);
    expect(stripMetadata(picture, 'png')).toEqual(picture);
    const text = pngChunk('tEXt', `Comment\0${GPS_MARKER}`);
    const withText = Buffer.concat([PNG_1X1.subarray(0, 8), ihdr, text, ...idats.slice(0, 320), text, ...idats.slice(320), iend, text]);
    expect(stripMetadata(withText, 'png')).toEqual(picture);
  });

  it('refuses a PNG with more chunks than any picture has', () => {
    // 5 MB of empty chunks, 437,000 steps of the walk
    expect(stripMetadata(pngWithChunks(Math.floor(LIMITS.UPLOAD_MAX_BYTES / 12)), 'png')).toBeNull();
    expect(stripMetadata(pngWithChunks(MAX_PNG_CHUNKS + 1), 'png')).toBeNull();
    expect(stripMetadata(pngWithChunks(MAX_PNG_CHUNKS), 'png')).toEqual(pngWithChunks(MAX_PNG_CHUNKS));
    // one cut short below the limit still goes as it came
    const cut = pngWithChunks(MAX_PNG_CHUNKS).subarray(0, -20);
    expect(stripMetadata(cut, 'png')).toEqual(cut);
  });

  it('turns such a PNG away at upload and stores nothing', async () => {
    const harness = await makeApp();
    try {
      const ali = await registerUser(harness.app, 'ali');
      const content = pngWithChunks(Math.floor((LIMITS.UPLOAD_MAX_BYTES - 1024) / 12));
      const crafted = multipart({ filename: 'kanit.png', contentType: 'image/png', content });
      const response = await authed(harness.app, ali.token)({ method: 'POST', url: '/uploads', ...crafted });
      expect(response.statusCode).toBe(400);
      expect((response.json() as { error: unknown }).error).toEqual({
        code: 'invalid_file_type',
        message: 'Bu fotoğraf bozuk görünüyor, başka bir tane seç.',
      });
      expect(fs.readdirSync(harness.config.uploadDir)).toEqual([]);
    } finally {
      await harness.close();
    }
  });
});

describe('stripMetadata: WebP', () => {
  it('drops the EXIF chunk, clears its flag in VP8X and rewrites the RIFF size', () => {
    expect(webpChunks(WEBP_WITH_EXIF)).toEqual(['VP8X', 'VP8 ', 'EXIF']);
    const clean = stripMetadata(WEBP_WITH_EXIF, 'webp')!;
    expect(webpChunks(clean)).toEqual(['VP8X', 'VP8 ']);
    expect(clean.includes('KOYDUM')).toBe(false);
    expect(clean[20] & 0x08).toBe(0);
    // the picture itself, unchanged
    expect(clean.subarray(30)).toEqual(WEBP_SIMPLE.subarray(12));
  });

  it('drops an odd-sized XMP chunk with its padding byte', () => {
    const xmp = Buffer.concat([Buffer.from('XMP ', 'latin1'), Buffer.from([7, 0, 0, 0]), Buffer.from('<x:gps>'), Buffer.from([0])]);
    const vp8x = Buffer.from(WEBP_WITH_EXIF.subarray(12, 30));
    vp8x[8] = 0x04;
    const body = Buffer.concat([Buffer.from('WEBP', 'latin1'), vp8x, xmp, WEBP_SIMPLE.subarray(12)]);
    const size = Buffer.alloc(4);
    size.writeUInt32LE(body.length);
    const dirty = Buffer.concat([Buffer.from('RIFF', 'latin1'), size, body]);
    expect(webpChunks(dirty)).toEqual(['VP8X', 'XMP ', 'VP8 ']);

    const clean = stripMetadata(dirty, 'webp')!;
    expect(webpChunks(clean)).toEqual(['VP8X', 'VP8 ']);
    expect(clean[20]).toBe(0);
  });

  it('leaves a simple WebP as it is and refuses one whose sizes do not add up', () => {
    expect(stripMetadata(WEBP_SIMPLE, 'webp')).toEqual(WEBP_SIMPLE);
    // the RIFF says it is longer than the file
    expect(stripMetadata(WEBP_SIMPLE.subarray(0, 40), 'webp')).toBeNull();
    // a chunk longer than the RIFF around it
    const overlong = Buffer.from(WEBP_SIMPLE);
    overlong.writeUInt32LE(0x1000, 16);
    expect(stripMetadata(overlong, 'webp')).toBeNull();
  });

  it('refuses a WebP with more chunks than any photo has', () => {
    /** WEBP_SIMPLE with `count` empty chunks after the picture, the RIFF size counting them. */
    const withChunks = (count: number): Buffer => {
      const body = Buffer.concat([WEBP_SIMPLE.subarray(8), Buffer.alloc(count * 8).fill(Buffer.from('JUNK\0\0\0\0', 'latin1'))]);
      const size = Buffer.alloc(4);
      size.writeUInt32LE(body.length);
      return Buffer.concat([Buffer.from('RIFF', 'latin1'), size, body]);
    };
    expect(stripMetadata(withChunks(MAX_SEGMENTS), 'webp')).toBeNull();
    expect(stripMetadata(withChunks(1000), 'webp')).toEqual(withChunks(1000));
  });
});

describe('scrubUploadDir', () => {
  let dir: string | null = null;

  afterEach(() => {
    vi.restoreAllMocks();
    if (dir) fs.rmSync(dir, { recursive: true, force: true });
    dir = null;
  });

  function folder(files: Record<string, Buffer>): string {
    dir = fs.mkdtempSync(path.join(os.tmpdir(), 'koydum-scrub-'));
    for (const [name, content] of Object.entries(files)) fs.writeFileSync(path.join(dir, name), content);
    return dir;
  }

  const read = (name: string): Buffer => fs.readFileSync(path.join(dir!, name));

  it('cleans the photo with GPS in it and leaves the clean one byte-identical', async () => {
    const uploads = folder({ 'konumlu.jpg': JPEG_WITH_GPS, 'temiz.png': PNG_1X1 });
    expect(await scrubUploadDir(uploads)).toEqual({ checked: 2, cleaned: 1, failed: 0 });
    expect(read('konumlu.jpg')).toEqual(JPEG_1X1);
    expect(read('temiz.png')).toEqual(PNG_1X1);
    // and the mark of a pass that read every JPEG whole
    expect(fs.readdirSync(uploads).sort()).toEqual(['.koydum-temizlendi', 'konumlu.jpg', 'temiz.png']);

    // the next start finds nothing to do
    expect(await scrubUploadDir(uploads)).toEqual({ checked: 2, cleaned: 0, failed: 0 });
  });

  it('never touches what it cannot read as an image', async () => {
    const broken = JPEG_WITH_GPS.subarray(0, 40);
    const uploads = folder({ 'yazi.jpg': Buffer.from('koydum'), 'bozuk.jpg': broken, 'not.txt': JPEG_WITH_GPS });
    expect(await scrubUploadDir(uploads)).toEqual({ checked: 2, cleaned: 0, failed: 0 });
    expect(read('yazi.jpg').toString()).toBe('koydum');
    expect(read('bozuk.jpg')).toEqual(broken);
    expect(read('not.txt')).toEqual(JPEG_WITH_GPS);
  });

  it('reads every big JPEG whole once, then past the head only when the head cannot settle it', async () => {
    // a scan bigger than the head the pass reads first
    const scan = Buffer.alloc(200 * 1024, 0x5a);
    const bigClean = Buffer.concat([JPEG_1X1.subarray(0, -2), scan, JPEG_1X1.subarray(-2)]);
    const bigWithGps = Buffer.concat([JPEG_WITH_GPS.subarray(0, -2), scan, JPEG_WITH_GPS.subarray(-2)]);
    // GPS behind 70 KB of ICC profile: the first scan is past the head
    const icc = Buffer.concat([0, 1].map(() => segment(0xe2, Buffer.alloc(35_000, 0x11))));
    const lateGps = jpegWith(icc, segment(0xe1, `Exif\0\0${GPS_MARKER}`));
    const uploads = folder({ 'buyuk-temiz.jpg': bigClean, 'buyuk-konumlu.jpg': bigWithGps, 'gec.jpg': lateGps });

    const readFile = vi.spyOn(fs.promises, 'readFile');
    const readWhole = (): string[] => readFile.mock.calls.map(([file]) => path.basename(String(file))).sort();
    expect(await scrubUploadDir(uploads)).toEqual({ checked: 3, cleaned: 2, failed: 0 });
    expect(readWhole()).toEqual(['buyuk-konumlu.jpg', 'buyuk-temiz.jpg', 'gec.jpg']);
    expect(read('buyuk-temiz.jpg')).toEqual(bigClean);
    expect(read('buyuk-konumlu.jpg')).toEqual(Buffer.concat([JPEG_1X1.subarray(0, -2), scan, JPEG_1X1.subarray(-2)]));
    expect(read('gec.jpg')).toEqual(jpegWith(icc));

    // every photo now ends at its picture: a clean head stands for the rest
    readFile.mockClear();
    expect(await scrubUploadDir(uploads)).toEqual({ checked: 3, cleaned: 0, failed: 0 });
    expect(readWhole()).toEqual(['gec.jpg']);
  });

  it("keeps an old photo's orientation, loses its GPS, and leaves it alone after that", async () => {
    const scan = Buffer.alloc(200 * 1024, 0x5a);
    const shot = jpegWith(cameraExif('II', { type: 3, count: 1, value: 6 }));
    const uploads = folder({ 'dik.jpg': Buffer.concat([shot.subarray(0, -2), scan, shot.subarray(-2)]) });
    const upright = Buffer.concat([jpegWith(ORIENTATION_6).subarray(0, -2), scan, JPEG_1X1.subarray(-2)]);

    expect(await scrubUploadDir(uploads)).toEqual({ checked: 1, cleaned: 1, failed: 0 });
    expect(read('dik.jpg')).toEqual(upright);
    // read whole the first time, by its head after that: both find nothing more to do
    expect(await scrubUploadDir(uploads)).toEqual({ checked: 1, cleaned: 0, failed: 0 });
    expect(read('dik.jpg')).toEqual(upright);
  });

  it('cuts what a big photo carries after its picture, though its head is clean', async () => {
    const scan = Buffer.alloc(200 * 1024, 0x5a);
    const picture = Buffer.concat([JPEG_1X1.subarray(0, -2), scan, JPEG_1X1.subarray(-2)]);
    // stored by a server that copied everything from the first scan on
    const uploads = folder({
      'hareketli.jpg': Buffer.concat([picture, MOTION_VIDEO]),
      'mpo.jpg': Buffer.concat([picture, JPEG_WITH_GPS]),
      'samsung.jpg': Buffer.concat([picture, SAMSUNG_TRAILER]),
    });
    expect(await scrubUploadDir(uploads)).toEqual({ checked: 3, cleaned: 3, failed: 0 });
    for (const name of ['hareketli.jpg', 'mpo.jpg', 'samsung.jpg']) expect(read(name)).toEqual(picture);
    expect(await scrubUploadDir(uploads)).toEqual({ checked: 3, cleaned: 0, failed: 0 });
  });

  it("leaves no mark from a pass that read no JPEG, so the old PC's photos copied in after it are read whole", async () => {
    // a new install's first start, in the empty folder buildApp made
    const uploads = folder({});
    expect(await scrubUploadDir(uploads)).toEqual({ checked: 0, cleaned: 0, failed: 0 });
    expect(fs.readdirSync(uploads)).toEqual([]);

    // then the old data/uploads is copied in: a big photo whose head is clean, stored
    // by a server that copied everything from the first scan on
    const scan = Buffer.alloc(200 * 1024, 0x5a);
    const picture = Buffer.concat([JPEG_1X1.subarray(0, -2), scan, JPEG_1X1.subarray(-2)]);
    fs.writeFileSync(path.join(uploads, 'eski.jpg'), Buffer.concat([picture, MOTION_VIDEO]));
    expect(await scrubUploadDir(uploads)).toEqual({ checked: 1, cleaned: 1, failed: 0 });
    expect(read('eski.jpg')).toEqual(picture);
    expect(fs.readdirSync(uploads).sort()).toEqual(['.koydum-temizlendi', 'eski.jpg']);
  });

  it('leaves a crafted photo an older server stored as it was, without holding the start up', async () => {
    // 5 MB of empty PNG chunks, and a JPEG whose ICC profile hides its first scan from the
    // head the pass reads first, then 5 MB of stuffed bytes: 140 ms a pass, at every start
    const flood = pngWithChunks(Math.floor(LIMITS.UPLOAD_MAX_BYTES / 12));
    const icc = segment(0xe2, Buffer.concat([Buffer.from('ICC_PROFILE\0\x01\x01', 'latin1'), Buffer.alloc(65_519, 0x11)]));
    const stuffed = Buffer.concat([jpegWith(icc).subarray(0, -2), stuffing(LIMITS.UPLOAD_MAX_BYTES / 2 - 40_000), JPEG_1X1.subarray(-2)]);
    const uploads = folder({ 'kalabalik.png': flood, 'dolgulu.jpg': stuffed, '.koydum-temizlendi': Buffer.alloc(0) });

    /** One pass, in ms. */
    const pass = async (): Promise<number> => {
      const started = process.hrtime.bigint();
      expect(await scrubUploadDir(uploads)).toEqual({ checked: 2, cleaned: 0, failed: 0 });
      return Number(process.hrtime.bigint() - started) / 1e6;
    };
    // the best of three, so a busy machine cannot decide it
    expect(Math.min(await pass(), await pass(), await pass())).toBeLessThan(60);
    expect(sameBytes(read('kalabalik.png'), flood)).toBe(true);
    expect(sameBytes(read('dolgulu.jpg'), stuffed)).toBe(true);
  });

  it('leaves the photo as it was when the rewrite fails, and no temp file behind', async () => {
    const uploads = folder({ 'konumlu.jpg': JPEG_WITH_GPS });
    vi.spyOn(fs.promises, 'rename').mockRejectedValueOnce(Object.assign(new Error('EPERM'), { code: 'EPERM' }));
    expect(await scrubUploadDir(uploads)).toEqual({ checked: 1, cleaned: 0, failed: 1 });
    expect(read('konumlu.jpg')).toEqual(JPEG_WITH_GPS);
    expect(fs.readdirSync(uploads)).toEqual(['konumlu.jpg']);

    // and the next start does it
    expect(await scrubUploadDir(uploads)).toEqual({ checked: 1, cleaned: 1, failed: 0 });
    expect(read('konumlu.jpg')).toEqual(JPEG_1X1);
  });

  it('has nothing to do in a folder that does not exist yet', async () => {
    expect(await scrubUploadDir(path.join(os.tmpdir(), 'koydum-yok', 'uploads'))).toEqual({ checked: 0, cleaned: 0, failed: 0 });
  });
});
