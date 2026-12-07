import { canonicalCandid } from './provider-boundaries.mjs';

// Input is a normalized provider wire record (candid already lossless text).
export function validateAlertIdentity(alert, requestedObjectId) {
  const objectId = Object.hasOwn(alert, 'objectId') ? alert.objectId : (alert.object_id ?? '');
  if (objectId !== requestedObjectId) throw new Error('Full alert object ID scope does not match the requested object ID');
  let candid, nested;
  try {
    candid = canonicalCandid(alert.candid);
    nested = canonicalCandid(alert.candidate?.candid);
  } catch {
    throw new Error('Full alert candid is not a canonical decimal value');
  }
  if (candid !== nested) throw new Error('Full alert candid identity does not match candidate.candid');
  return candid;
}
