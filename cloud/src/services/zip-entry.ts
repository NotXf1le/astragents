import { ApiError } from "../http/errors.js";

const END_OF_CENTRAL_DIRECTORY = 0x06054b50;
const CENTRAL_DIRECTORY_ENTRY = 0x02014b50;
const LOCAL_FILE_HEADER = 0x04034b50;
const MAX_ZIP_COMMENT_BYTES = 65_535;
const MAX_ENTRIES = 1_000;

interface ZipEntry {
  filename: string;
  flags: number;
  compressionMethod: number;
  compressedSize: number;
  uncompressedSize: number;
  localHeaderOffset: number;
}

export interface BoundedZipEntry {
  filename: string;
  compressedSize: number;
  uncompressedSize: number;
}

export function validateBoundedZipArchive(
  archive: Uint8Array,
  options: {
    maximumEntries: number;
    maximumUncompressedBytes: number;
    allowFilename: (filename: string) => boolean;
  },
): BoundedZipEntry[] {
  if (!Number.isSafeInteger(options.maximumEntries) || options.maximumEntries < 1
    || !Number.isSafeInteger(options.maximumUncompressedBytes)
    || options.maximumUncompressedBytes < 1) throw invalidScientificArchive();
  const view = dataView(archive);
  const eocdOffset = findEndOfCentralDirectory(view);
  const disk = view.getUint16(eocdOffset + 4, true);
  const centralDisk = view.getUint16(eocdOffset + 6, true);
  const diskEntryCount = view.getUint16(eocdOffset + 8, true);
  const entryCount = view.getUint16(eocdOffset + 10, true);
  const centralSize = view.getUint32(eocdOffset + 12, true);
  const centralOffset = view.getUint32(eocdOffset + 16, true);
  const commentLength = view.getUint16(eocdOffset + 20, true);
  if (disk !== 0 || centralDisk !== 0 || diskEntryCount !== entryCount
    || entryCount < 1 || entryCount > options.maximumEntries || entryCount === 0xffff
    || centralSize === 0xffffffff || centralOffset === 0xffffffff
    || eocdOffset + 22 + commentLength !== archive.byteLength
    || centralOffset + centralSize > eocdOffset) throw invalidScientificArchive();

  const entries: BoundedZipEntry[] = [];
  const portableNames = new Set<string>();
  let totalUncompressed = 0;
  let offset = centralOffset;
  for (let index = 0; index < entryCount; index += 1) {
    if (offset + 46 > eocdOffset || view.getUint32(offset, true) !== CENTRAL_DIRECTORY_ENTRY) {
      throw invalidScientificArchive();
    }
    const versionMadeBy = view.getUint16(offset + 4, true);
    const flags = view.getUint16(offset + 8, true);
    const compressionMethod = view.getUint16(offset + 10, true);
    const compressedSize = view.getUint32(offset + 20, true);
    const uncompressedSize = view.getUint32(offset + 24, true);
    const filenameLength = view.getUint16(offset + 28, true);
    const extraLength = view.getUint16(offset + 30, true);
    const entryCommentLength = view.getUint16(offset + 32, true);
    const diskStart = view.getUint16(offset + 34, true);
    const externalAttributes = view.getUint32(offset + 38, true);
    const localHeaderOffset = view.getUint32(offset + 42, true);
    const nextOffset = offset + 46 + filenameLength + extraLength + entryCommentLength;
    const unixMode = externalAttributes >>> 16;
    const madeByUnix = (versionMadeBy >>> 8) === 3;
    if (nextOffset > eocdOffset || diskStart !== 0 || (flags & 0x1) !== 0
      || ![0, 8].includes(compressionMethod)
      || compressedSize === 0xffffffff || uncompressedSize === 0xffffffff
      || localHeaderOffset === 0xffffffff
      || (madeByUnix && (unixMode & 0o170000) === 0o120000)) throw invalidScientificArchive();
    const filename = decodeFilename(archive.subarray(offset + 46, offset + 46 + filenameLength));
    const portableName = filename.toLocaleLowerCase("en-US");
    if (!safeFilename(filename) || filename.endsWith("/")
      || !options.allowFilename(filename) || portableNames.has(portableName)) {
      throw invalidScientificArchive();
    }
    portableNames.add(portableName);
    totalUncompressed += uncompressedSize;
    if (!Number.isSafeInteger(totalUncompressed)
      || totalUncompressed > options.maximumUncompressedBytes) throw invalidScientificArchive();
    if (localHeaderOffset + 30 > archive.byteLength
      || view.getUint32(localHeaderOffset, true) !== LOCAL_FILE_HEADER) throw invalidScientificArchive();
    const localFlags = view.getUint16(localHeaderOffset + 6, true);
    const localMethod = view.getUint16(localHeaderOffset + 8, true);
    const localNameLength = view.getUint16(localHeaderOffset + 26, true);
    const localExtraLength = view.getUint16(localHeaderOffset + 28, true);
    const localNameStart = localHeaderOffset + 30;
    const dataStart = localNameStart + localNameLength + localExtraLength;
    if (localFlags !== flags || localMethod !== compressionMethod
      || decodeFilename(archive.subarray(localNameStart, localNameStart + localNameLength)) !== filename
      || dataStart + compressedSize > archive.byteLength) throw invalidScientificArchive();
    entries.push({ filename, compressedSize, uncompressedSize });
    offset = nextOffset;
  }
  if (offset !== centralOffset + centralSize) throw invalidScientificArchive();
  return entries;
}

export async function readBoundedZipEntry(
  archive: Uint8Array,
  filename: string,
  maximumBytes: number,
): Promise<Uint8Array> {
  if (!safeFilename(filename) || !Number.isSafeInteger(maximumBytes) || maximumBytes < 1) {
    throw invalidArchive();
  }
  const entry = findEntry(archive, filename);
  if (!entry) {
    throw new ApiError(503, "PUBLIC_IMAGE_INTEGRITY_FAILURE", "Published image is missing from its packet archive");
  }
  if (entry.uncompressedSize < 1 || entry.uncompressedSize > maximumBytes) {
    throw invalidArchive();
  }

  const view = dataView(archive);
  if (entry.localHeaderOffset + 30 > archive.byteLength
    || view.getUint32(entry.localHeaderOffset, true) !== LOCAL_FILE_HEADER) {
    throw invalidArchive();
  }
  const localFlags = view.getUint16(entry.localHeaderOffset + 6, true);
  const localMethod = view.getUint16(entry.localHeaderOffset + 8, true);
  const filenameLength = view.getUint16(entry.localHeaderOffset + 26, true);
  const extraLength = view.getUint16(entry.localHeaderOffset + 28, true);
  const filenameStart = entry.localHeaderOffset + 30;
  const dataStart = filenameStart + filenameLength + extraLength;
  const dataEnd = dataStart + entry.compressedSize;
  if (dataEnd > archive.byteLength
    || localFlags !== entry.flags
    || localMethod !== entry.compressionMethod
    || decodeFilename(archive.subarray(filenameStart, filenameStart + filenameLength)) !== filename) {
    throw invalidArchive();
  }

  const compressed = archive.subarray(dataStart, dataEnd);
  let output: Uint8Array;
  if (entry.compressionMethod === 0) {
    output = compressed.slice();
  } else if (entry.compressionMethod === 8) {
    output = await inflateRaw(compressed, maximumBytes);
  } else {
    throw invalidArchive();
  }
  if (output.byteLength !== entry.uncompressedSize || output.byteLength > maximumBytes) {
    throw invalidArchive();
  }
  return output;
}

function findEntry(archive: Uint8Array, target: string): ZipEntry | null {
  const view = dataView(archive);
  const eocdOffset = findEndOfCentralDirectory(view);
  const disk = view.getUint16(eocdOffset + 4, true);
  const centralDisk = view.getUint16(eocdOffset + 6, true);
  const diskEntryCount = view.getUint16(eocdOffset + 8, true);
  const entryCount = view.getUint16(eocdOffset + 10, true);
  const centralSize = view.getUint32(eocdOffset + 12, true);
  const centralOffset = view.getUint32(eocdOffset + 16, true);
  const commentLength = view.getUint16(eocdOffset + 20, true);
  if (disk !== 0
    || centralDisk !== 0
    || diskEntryCount !== entryCount
    || entryCount > MAX_ENTRIES
    || entryCount === 0xffff
    || centralSize === 0xffffffff
    || centralOffset === 0xffffffff
    || eocdOffset + 22 + commentLength !== archive.byteLength
    || centralOffset + centralSize > eocdOffset) {
    throw invalidArchive();
  }

  let offset = centralOffset;
  let match: ZipEntry | null = null;
  const portableNames = new Set<string>();
  for (let index = 0; index < entryCount; index += 1) {
    if (offset + 46 > eocdOffset || view.getUint32(offset, true) !== CENTRAL_DIRECTORY_ENTRY) {
      throw invalidArchive();
    }
    const flags = view.getUint16(offset + 8, true);
    const compressionMethod = view.getUint16(offset + 10, true);
    const compressedSize = view.getUint32(offset + 20, true);
    const uncompressedSize = view.getUint32(offset + 24, true);
    const filenameLength = view.getUint16(offset + 28, true);
    const extraLength = view.getUint16(offset + 30, true);
    const entryCommentLength = view.getUint16(offset + 32, true);
    const diskStart = view.getUint16(offset + 34, true);
    const localHeaderOffset = view.getUint32(offset + 42, true);
    const nextOffset = offset + 46 + filenameLength + extraLength + entryCommentLength;
    if (nextOffset > eocdOffset
      || diskStart !== 0
      || (flags & 0x1) !== 0
      || compressedSize === 0xffffffff
      || uncompressedSize === 0xffffffff
      || localHeaderOffset === 0xffffffff) {
      throw invalidArchive();
    }
    const filename = decodeFilename(archive.subarray(offset + 46, offset + 46 + filenameLength));
    if (!safeFilename(filename)) throw invalidArchive();
    const portableName = filename.toLocaleLowerCase("en-US");
    if (portableNames.has(portableName)) throw invalidArchive();
    portableNames.add(portableName);
    if (filename === target) {
      if (match) throw invalidArchive();
      match = {
        filename,
        flags,
        compressionMethod,
        compressedSize,
        uncompressedSize,
        localHeaderOffset,
      };
    }
    offset = nextOffset;
  }
  if (offset !== centralOffset + centralSize) throw invalidArchive();
  return match;
}

function findEndOfCentralDirectory(view: DataView): number {
  const minimum = Math.max(0, view.byteLength - (22 + MAX_ZIP_COMMENT_BYTES));
  for (let offset = view.byteLength - 22; offset >= minimum; offset -= 1) {
    if (view.getUint32(offset, true) === END_OF_CENTRAL_DIRECTORY) return offset;
  }
  throw invalidArchive();
}

async function inflateRaw(compressed: Uint8Array, maximumBytes: number): Promise<Uint8Array> {
  try {
    const copy = new Uint8Array(compressed.byteLength);
    copy.set(compressed);
    const stream = new Blob([copy.buffer]).stream().pipeThrough(new DecompressionStream("deflate-raw"));
    const reader = stream.getReader();
    const chunks: Uint8Array[] = [];
    let total = 0;
    while (true) {
      const { done, value } = await reader.read();
      if (done) break;
      total += value.byteLength;
      if (total > maximumBytes) {
        await reader.cancel();
        throw invalidArchive();
      }
      chunks.push(value);
    }
    const output = new Uint8Array(total);
    let offset = 0;
    for (const chunk of chunks) {
      output.set(chunk, offset);
      offset += chunk.byteLength;
    }
    return output;
  } catch {
    throw invalidArchive();
  }
}

function safeFilename(value: string): boolean {
  return value.length > 0
    && value.length <= 256
    && !value.startsWith("/")
    && !value.includes("\\")
    && !value.includes("\0")
    && !value.split("/").includes("..");
}

function decodeFilename(value: Uint8Array): string {
  try {
    return new TextDecoder("utf-8", { fatal: true }).decode(value);
  } catch {
    throw invalidArchive();
  }
}

function dataView(value: Uint8Array): DataView {
  return new DataView(value.buffer, value.byteOffset, value.byteLength);
}

function invalidArchive(): ApiError {
  return new ApiError(503, "PUBLIC_IMAGE_INTEGRITY_FAILURE", "Published image packet is invalid");
}

function invalidScientificArchive(): ApiError {
  return new ApiError(400, "SCIENTIST_SESSION_ARCHIVE_INVALID", "Scientist session archive is invalid");
}
