import path from 'node:path';
import { IMAGE_LIMITS, type AllowedImageMimeType } from '@synclayer/shared';
import { AppError } from './AppError.js';

export interface ValidatedImageInfo {
  mimeType: AllowedImageMimeType;
  width: number;
  height: number;
  byteSize: number;
}

const PNG_SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);
const PNG_COLOR_TYPES = new Set([0, 2, 3, 4, 6]);
const PNG_BIT_DEPTHS = new Set([1, 2, 4, 8, 16]);
const JPEG_SUPPORTED_SOF_MARKERS = new Set([0xc0, 0xc1, 0xc2]); // Baseline, extended sequential, progressive
const MAX_JPEG_SEGMENTS = 2048;

function normalizeDeclaredMime(raw: string | undefined): string {
  const normalized = (raw ?? '').trim().toLowerCase().split(';')[0] ?? '';
  if (normalized === 'image/jpg') return 'image/jpeg';
  return normalized;
}

function rejectInvalid(code: string, message: string): never {
  throw new AppError(400, code, message);
}

function assertDimensions(width: number, height: number): void {
  if (
    !Number.isInteger(width) ||
    !Number.isInteger(height) ||
    width < 1 ||
    height < 1 ||
    width > IMAGE_LIMITS.MAX_DIMENSION ||
    height > IMAGE_LIMITS.MAX_DIMENSION
  ) {
    rejectInvalid(
      'INVALID_IMAGE_DIMENSIONS',
      `Image dimensions must be between 1×1 and ${IMAGE_LIMITS.MAX_DIMENSION}×${IMAGE_LIMITS.MAX_DIMENSION} pixels.`,
    );
  }
}

/**
 * Structural PNG check (IHDR + chunk-length walk through IEND).
 * NOTE: Does not inflate IDAT deflate streams or strip text/EXIF metadata chunks.
 */
function parsePng(buf: Buffer): { width: number; height: number } {
  if (buf.length < 33) {
    rejectInvalid('INVALID_IMAGE_DATA', 'Truncated PNG file.');
  }
  const ihdrLen = buf.readUInt32BE(8);
  const ihdrType = buf.toString('ascii', 12, 16);
  if (ihdrLen !== 13 || ihdrType !== 'IHDR') {
    rejectInvalid('INVALID_IMAGE_DATA', 'Malformed PNG IHDR header.');
  }
  const width = buf.readUInt32BE(16);
  const height = buf.readUInt32BE(20);
  const bitDepth = buf[24] ?? 0;
  const colorType = buf[25] ?? 255;
  if (!PNG_BIT_DEPTHS.has(bitDepth) || !PNG_COLOR_TYPES.has(colorType)) {
    rejectInvalid('INVALID_IMAGE_DATA', 'Unsupported PNG bit depth or color type.');
  }
  assertDimensions(width, height);

  let offset = 8;
  let sawIend = false;
  while (offset + 12 <= buf.length) {
    const chunkLen = buf.readUInt32BE(offset);
    const chunkType = buf.toString('ascii', offset + 4, offset + 8);
    const nextOffset = offset + 12 + chunkLen;
    if (nextOffset > buf.length) {
      rejectInvalid('INVALID_IMAGE_DATA', 'Truncated PNG chunk structure.');
    }
    if (chunkType === 'IEND') {
      sawIend = true;
      break;
    }
    offset = nextOffset;
  }
  if (!sawIend) {
    rejectInvalid('INVALID_IMAGE_DATA', 'PNG file is missing terminating IEND chunk.');
  }

  return { width, height };
}

/**
 * Structural JPEG check (SOI -> SOF0/SOF1/SOF2 bounded segment walk + trailing EOI).
 * NOTE: Does not decode entropy-coded scan bitstreams or strip EXIF metadata/orientation.
 */
function parseJpeg(buf: Buffer): { width: number; height: number } {
  if (buf.length < 4 || buf[0] !== 0xff || buf[1] !== 0xd8 || buf[2] !== 0xff) {
    rejectInvalid('INVALID_IMAGE_DATA', 'Invalid JPEG signature.');
  }

  let offset = 2;
  let width = 0;
  let height = 0;
  let segments = 0;

  while (offset < buf.length && segments < MAX_JPEG_SEGMENTS) {
    segments += 1;
    // Skip any 0xFF fill bytes before marker byte.
    while (offset < buf.length && buf[offset] === 0xff) {
      offset += 1;
    }
    if (offset >= buf.length) break;
    const marker = buf[offset]!;
    offset += 1;

    // Standalone markers with no payload length.
    if (marker === 0x01 || (marker >= 0xd0 && marker <= 0xd8)) {
      continue;
    }
    if (marker === 0xd9) {
      break; // EOI reached before SOF
    }
    if (marker === 0xda) {
      // SOS reached before finding a supported SOF frame.
      rejectInvalid('INVALID_IMAGE_DATA', 'JPEG is missing a supported start-of-frame header.');
    }
    if (offset + 2 > buf.length) {
      rejectInvalid('INVALID_IMAGE_DATA', 'Truncated JPEG segment header.');
    }
    const segLen = buf.readUInt16BE(offset);
    if (segLen < 2 || offset + segLen > buf.length) {
      rejectInvalid('INVALID_IMAGE_DATA', 'Malformed JPEG segment length.');
    }

    if (JPEG_SUPPORTED_SOF_MARKERS.has(marker)) {
      if (segLen < 8 || offset + 7 > buf.length) {
        rejectInvalid('INVALID_IMAGE_DATA', 'Truncated JPEG SOF header.');
      }
      height = buf.readUInt16BE(offset + 3);
      width = buf.readUInt16BE(offset + 5);
      assertDimensions(width, height);
      break;
    }

    // Reject unsupported SOF variants explicitly (arithmetic, lossless, hierarchical).
    if (marker >= 0xc3 && marker <= 0xcf && marker !== 0xc4 && marker !== 0xc8 && marker !== 0xcc) {
      rejectInvalid('UNSUPPORTED_IMAGE_FORMAT', 'Unsupported JPEG encoding variant.');
    }

    offset += segLen;
  }

  if (width < 1 || height < 1) {
    rejectInvalid('INVALID_IMAGE_DATA', 'Could not locate supported JPEG frame dimensions.');
  }

  // Confirm terminating EOI marker exists near the end of the file (allows up to 0 trailing fill check).
  let hasEoi = false;
  for (let i = buf.length - 2; i >= Math.max(0, buf.length - 64); i -= 1) {
    if (buf[i] === 0xff && buf[i + 1] === 0xd9) {
      hasEoi = true;
      break;
    }
  }
  if (!hasEoi) {
    rejectInvalid('INVALID_IMAGE_DATA', 'Truncated JPEG file (missing EOI marker).');
  }

  return { width, height };
}

/**
 * Structural WebP check (RIFF size check + VP8X/VP8L/VP8 chunk header bounds).
 * NOTE: Does not decode VP8/VP8L pixel frames or strip EXIF/XMP metadata chunks.
 */
function parseWebp(buf: Buffer): { width: number; height: number } {
  if (buf.length < 25) {
    rejectInvalid('INVALID_IMAGE_DATA', 'Truncated WebP file.');
  }
  const riffSize = buf.readUInt32LE(4);
  if (riffSize + 8 !== buf.length) {
    rejectInvalid('INVALID_IMAGE_DATA', 'Truncated or malformed WebP RIFF container size.');
  }
  const chunk = buf.toString('ascii', 12, 16);
  const chunkSize = buf.readUInt32LE(16);
  if (20 + chunkSize > buf.length) {
    rejectInvalid('INVALID_IMAGE_DATA', 'Truncated WebP chunk payload.');
  }

  let width = 0;
  let height = 0;

  if (chunk === 'VP8X') {
    if (chunkSize < 10 || buf.length < 30) {
      rejectInvalid('INVALID_IMAGE_DATA', 'Malformed WebP VP8X header.');
    }
    width = 1 + (buf[24]! | (buf[25]! << 8) | (buf[26]! << 16));
    height = 1 + (buf[27]! | (buf[28]! << 8) | (buf[29]! << 16));
  } else if (chunk === 'VP8L') {
    if (chunkSize < 5 || buf.length < 25 || buf[20] !== 0x2f) {
      rejectInvalid('INVALID_IMAGE_DATA', 'Malformed WebP VP8L header.');
    }
    const b1 = buf[21]!;
    const b2 = buf[22]!;
    const b3 = buf[23]!;
    const b4 = buf[24]!;
    width = 1 + (((b2 & 0x3f) << 8) | b1);
    height = 1 + (((b4 & 0x0f) << 10) | (b3 << 2) | ((b2 & 0xc0) >> 6));
  } else if (chunk === 'VP8 ') {
    if (
      chunkSize < 10 ||
      buf.length < 30 ||
      (buf[20]! & 0x01) !== 0 || // Must be a keyframe
      buf[23] !== 0x9d ||
      buf[24] !== 0x01 ||
      buf[25] !== 0x2a
    ) {
      rejectInvalid('INVALID_IMAGE_DATA', 'Malformed WebP VP8 keyframe header.');
    }
    width = buf.readUInt16LE(26) & 0x3fff;
    height = buf.readUInt16LE(28) & 0x3fff;
  } else {
    rejectInvalid('UNSUPPORTED_IMAGE_FORMAT', 'Unsupported WebP chunk format.');
  }

  assertDimensions(width, height);
  return { width, height };
}

function detectMimeFromMagicBytes(buf: Buffer): AllowedImageMimeType | null {
  if (buf.length >= 8 && buf.subarray(0, 8).equals(PNG_SIGNATURE)) {
    return 'image/png';
  }
  if (buf.length >= 3 && buf[0] === 0xff && buf[1] === 0xd8 && buf[2] === 0xff) {
    return 'image/jpeg';
  }
  if (
    buf.length >= 12 &&
    buf.toString('ascii', 0, 4) === 'RIFF' &&
    buf.toString('ascii', 8, 12) === 'WEBP'
  ) {
    return 'image/webp';
  }
  return null;
}

export function validateImageBuffer(
  buf: Buffer,
  declaredMimeRaw: string | undefined,
): ValidatedImageInfo {
  if (!buf || buf.length === 0) {
    rejectInvalid('EMPTY_IMAGE_FILE', 'Image file is empty.');
  }
  if (buf.length > IMAGE_LIMITS.MAX_BYTES) {
    throw new AppError(413, 'PAYLOAD_TOO_LARGE', 'Image file exceeds the 5 MB limit.');
  }

  const headUtf8 = buf.subarray(0, Math.min(256, buf.length)).toString('utf8').trimStart().toLowerCase();
  if (
    headUtf8.startsWith('<svg') ||
    headUtf8.startsWith('<?xml') ||
    headUtf8.startsWith('<!doctype') ||
    headUtf8.startsWith('<html') ||
    headUtf8.startsWith('<script')
  ) {
    rejectInvalid('UNSUPPORTED_IMAGE_FORMAT', 'SVG, XML, and HTML uploads are not allowed.');
  }

  const sniffed = detectMimeFromMagicBytes(buf);
  if (!sniffed) {
    rejectInvalid(
      'UNSUPPORTED_IMAGE_FORMAT',
      'Only valid PNG, JPEG, and WebP images are supported.',
    );
  }

  const declared = normalizeDeclaredMime(declaredMimeRaw);
  if (declared && declared !== sniffed) {
    rejectInvalid(
      'MIME_MISMATCH',
      'Uploaded Content-Type does not match the detected image format.',
    );
  }

  const dims =
    sniffed === 'image/png'
      ? parsePng(buf)
      : sniffed === 'image/jpeg'
        ? parseJpeg(buf)
        : parseWebp(buf);

  return {
    mimeType: sniffed,
    width: dims.width,
    height: dims.height,
    byteSize: buf.length,
  };
}

/**
 * Strips path segments, control/CR/LF/quote characters, and truncates safely for DB display metadata.
 */
export function sanitizeOriginalFilename(raw: string | undefined): string {
  const normalized = (raw ?? 'image').replace(/\\/g, '/');
  const base = path.posix.basename(normalized);
  const cleaned = base
    .replace(/[\u0000-\u001f\u007f"<>|:*?]/g, '')
    .trim()
    .slice(0, 255);
  return cleaned.length > 0 ? cleaned : 'image';
}

export function formatSafeContentDisposition(originalName: string): string {
  const ascii = sanitizeOriginalFilename(originalName)
    .replace(/[^\x20-\x7e]/g, '_')
    .replace(/["\\]/g, '_');
  const encoded = encodeURIComponent(sanitizeOriginalFilename(originalName));
  return `inline; filename="${ascii}"; filename*=UTF-8''${encoded}`;
}
