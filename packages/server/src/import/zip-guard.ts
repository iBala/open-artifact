/**
 * A look at a .docx file's table of contents before anything unpacks it.
 *
 * A .docx is a ZIP archive, and a small archive can claim gigabytes once
 * unpacked (a "zip bomb"). The central directory at the end of the file lists
 * every entry and its unpacked size, so an archive with too many entries, or
 * entries adding up to too much, is refused before the Word reader sees it.
 * Archives that need ZIP64 are refused too: no Word file this instance accepts
 * is large enough to need it.
 */

import { ApiError } from '../errors.js';

export const DOCX_MAX_ENTRIES = 5_000;
export const DOCX_MAX_UNPACKED_BYTES = 200 * 1024 * 1024;

const EOCD = 0x06054b50;
const CENTRAL = 0x02014b50;

export function checkDocxArchive(
  bytes: Uint8Array,
  limits: { maxEntries: number; maxUnpackedBytes: number } = { maxEntries: DOCX_MAX_ENTRIES, maxUnpackedBytes: DOCX_MAX_UNPACKED_BYTES },
): void {
  const damaged = () => new ApiError('validation_failed', 'That Word document could not be read. It may be damaged or password-protected.');
  const tooLarge = () =>
    new ApiError('payload_too_large', 'That Word document unpacks to more than this instance imports. Save it with smaller images, or split it.');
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
  let unpacked = 0;
  for (let i = 0; i < entries; i += 1) {
    if (at + 46 > end || view.getUint32(at, true) !== CENTRAL) throw damaged();
    const size = view.getUint32(at + 24, true);
    if (size === 0xffffffff) throw tooLarge();
    unpacked += size;
    if (unpacked > limits.maxUnpackedBytes) throw tooLarge();
    at += 46 + view.getUint16(at + 28, true) + view.getUint16(at + 30, true) + view.getUint16(at + 32, true);
  }
}
