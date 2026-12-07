import assert from "node:assert/strict";
import test from "node:test";
import AdmZip from "adm-zip";
import { readBoundedZipEntry } from "../dist/services/zip-entry.js";

const IMAGE_PATH = "observations/epoch_001/difference.png";
const PNG = new Uint8Array([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a, 1, 2, 3, 4]);

function zip(entries) {
  const archive = new AdmZip();
  for (const [name, bytes] of entries) archive.addFile(name, Buffer.from(bytes));
  return new Uint8Array(archive.toBuffer());
}

async function rejectsWithIntegrityFailure(operation) {
  await assert.rejects(operation, (error) => {
    assert.equal(error?.status, 503);
    assert.equal(error?.code, "PUBLIC_IMAGE_INTEGRITY_FAILURE");
    return true;
  });
}

test("bounded ZIP reader returns the exact deflated packet entry", async () => {
  const bytes = await readBoundedZipEntry(zip([[IMAGE_PATH, PNG]]), IMAGE_PATH, 1024);
  assert.deepEqual(bytes, PNG);
});

test("bounded ZIP reader rejects missing and unsafe packet paths with a typed integrity failure", async () => {
  const archive = zip([[IMAGE_PATH, PNG]]);
  await rejectsWithIntegrityFailure(() => readBoundedZipEntry(archive, "observations/epoch_002/difference.png", 1024));
  await rejectsWithIntegrityFailure(() => readBoundedZipEntry(archive, "../difference.png", 1024));
});

test("bounded ZIP reader rejects malformed and truncated archives without leaking RangeError", async () => {
  await rejectsWithIntegrityFailure(() => readBoundedZipEntry(new Uint8Array([0x50, 0x4b]), IMAGE_PATH, 1024));
  const archive = zip([[IMAGE_PATH, PNG]]);
  await rejectsWithIntegrityFailure(() => readBoundedZipEntry(archive.subarray(0, archive.byteLength - 7), IMAGE_PATH, 1024));
});

test("bounded ZIP reader rejects an entry whose declared output exceeds the image bound", async () => {
  const oversized = new Uint8Array(33);
  oversized.fill(7);
  await rejectsWithIntegrityFailure(() => readBoundedZipEntry(zip([[IMAGE_PATH, oversized]]), IMAGE_PATH, 32));
});

test("bounded ZIP reader stops deflate output that exceeds the bound even when the central size is forged", async () => {
  const oversized = new Uint8Array(4_096);
  oversized.fill(7);
  const archive = zip([[IMAGE_PATH, oversized]]);
  const view = new DataView(archive.buffer, archive.byteOffset, archive.byteLength);
  let centralOffset = -1;
  for (let offset = 0; offset <= archive.byteLength - 46; offset += 1) {
    if (view.getUint32(offset, true) === 0x02014b50) {
      centralOffset = offset;
      break;
    }
  }
  assert.notEqual(centralOffset, -1);
  assert.equal(view.getUint16(centralOffset + 10, true), 8, "fixture must use deflate");
  view.setUint32(centralOffset + 24, 16, true);

  await rejectsWithIntegrityFailure(() => readBoundedZipEntry(archive, IMAGE_PATH, 32));
});
