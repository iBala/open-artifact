/**
 * A look at a .docx file's table of contents before anything unpacks it.
 *
 * A .docx is a ZIP archive, and a small archive can claim gigabytes once
 * unpacked (a "zip bomb"). The central directory at the end of the file lists
 * every entry and its unpacked size, so an archive with too many entries, or
 * entries adding up to too much, is refused before the Word reader sees it.
 * Archives that need ZIP64 are refused too: no Word file this instance accepts
 * is large enough to need it.
 *
 * The sizes in the directory are the archive's own claim, so each entry is
 * also unpacked here under a hard cap: an archive that lies about its sizes is
 * caught by what actually comes out, not by what it says will.
 */

import { inflateRawSync } from 'node:zlib';
import { ApiError } from '../errors.js';

export const DOCX_MAX_ENTRIES = 5_000;
export const DOCX_MAX_UNPACKED_BYTES = 200 * 1024 * 1024;

const EOCD = 0x06054b50;
const CENTRAL = 0x02014b50;
const LOCAL = 0x04034b50;
const STORED = 0;
const DEFLATED = 8;

export function checkDocxArchive(bytes: Uint8Array, limits?: { maxEntries: number; maxUnpackedBytes: number }): void {
  checkOfficeArchive(bytes, 'Word document', limits);
}

/** The same check for any Office file; `what` names it in the errors. */
export function checkOfficeArchive(
  bytes: Uint8Array,
  what: string,
  limits: { maxEntries: number; maxUnpackedBytes: number } = { maxEntries: DOCX_MAX_ENTRIES, maxUnpackedBytes: DOCX_MAX_UNPACKED_BYTES },
): void {
  const damaged = () => new ApiError('validation_failed', `That ${what} could not be read. It may be damaged or password-protected.`);
  const tooLarge = () =>
    new ApiError('payload_too_large', `That ${what} unpacks to more than this instance imports. Save it with smaller images, or split it.`);
  const view = new DataView(bytes.buffer, bytes.byteOffset, bytes.byteLength);

  // The end record sits in the last 22 bytes, plus a comment of up to 64 KB.
  let end = -1;
  for (let at = bytes.length - 22; at >= Math.max(0, bytes.length - 22 - 0xffff); at -= 1) {
    if (view.getUint32(at, true) === EOCD) {
      end = at;
      break;
    }
  }
  if (end < 0) throw damaged();
  const entries = view.getUint16(end + 10, true);
  const directorySize = view.getUint32(end + 12, true);
  const directoryOffset = view.getUint32(end + 16, true);
  if (entries === 0xffff || directorySize === 0xffffffff || directoryOffset === 0xffffffff) throw tooLarge();
  if (entries > limits.maxEntries) throw tooLarge();
  if (directoryOffset + directorySize > end) throw damaged();

  let at = directoryOffset;
  let claimed = 0;
  let unpacked = 0;
  for (let i = 0; i < entries; i += 1) {
    if (at + 46 > end || view.getUint32(at, true) !== CENTRAL) throw damaged();
    const method = view.getUint16(at + 10, true);
    const packedSize = view.getUint32(at + 20, true);
    const size = view.getUint32(at + 24, true);
    const localOffset = view.getUint32(at + 42, true);
    if (size === 0xffffffff || packedSize === 0xffffffff) throw tooLarge();
    claimed += size;
    if (claimed > limits.maxUnpackedBytes) throw tooLarge();

    // What the entry really unpacks to, never more than what is left.
    if (localOffset + 30 > bytes.length || view.getUint32(localOffset, true) !== LOCAL) throw damaged();
    const dataStart = localOffset + 30 + view.getUint16(localOffset + 26, true) + view.getUint16(localOffset + 28, true);
    if (dataStart + packedSize > bytes.length) throw damaged();
    const remaining = limits.maxUnpackedBytes - unpacked;
    if (method === STORED) {
      unpacked += packedSize;
    } else if (method === DEFLATED) {
      try {
        unpacked += inflateRawSync(bytes.subarray(dataStart, dataStart + packedSize), {
          maxOutputLength: Math.max(1, remaining + 1),
        }).byteLength;
      } catch (error) {
        if (error instanceof RangeError || (error as { code?: string }).code === 'ERR_BUFFER_TOO_LARGE') throw tooLarge();
        throw damaged();
      }
    } else {
      throw damaged();
    }
    if (unpacked > limits.maxUnpackedBytes) throw tooLarge();
    at += 46 + view.getUint16(at + 28, true) + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
  }
}
