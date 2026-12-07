// NumPy contiguous reduction order (pairwise blocks of 128, eight lanes).
export function sum(values, float32 = false, start = 0, length = values.length) {
  const add = float32 ? (a, b) => Math.fround(a + b) : (a, b) => a + b;
  if (length < 8) {
    let result = -0;
    for (let i = start; i < start + length; i++) result = add(result, values[i]);
    return result;
  }
  if (length > 128) {
    const half = Math.floor(Math.floor(length / 2) / 8) * 8;
    return add(sum(values, float32, start, half), sum(values, float32, start + half, length - half));
  }
  const lanes = values.slice(start, start + 8);
  let i = 8;
  for (; i <= length - 8; i += 8) for (let j = 0; j < 8; j++) lanes[j] = add(lanes[j], values[start + i + j]);
  let result = add(add(add(lanes[0], lanes[1]), add(lanes[2], lanes[3])), add(add(lanes[4], lanes[5]), add(lanes[6], lanes[7])));
  for (; i < length; i++) result = add(result, values[start + i]);
  return result;
}

const roundEven = x => x % 1 === 0.5 ? (Math.floor(x) % 2 === 0 ? Math.floor(x) : Math.ceil(x)) : Math.round(x);

export function imageMetrics({ width, height, pixels }) {
  const data = Float32Array.from(pixels);
  if (data.length !== width * height || !width || !height) throw new Error('Image shape does not match pixels');
  const finite = [...data].filter(Number.isFinite).sort((a, b) => a - b);
  const middle = Math.floor(finite.length / 2);
  const background = !finite.length ? 0 : finite.length % 2 ? finite[middle] : Math.fround(Math.fround(finite[middle - 1] + finite[middle]) / 2);
  const cx = (width - 1) / 2, cy = (height - 1) / 2;
  const x0 = Math.max(0, roundEven(cx) - 2), y0 = Math.max(0, roundEven(cy) - 2);
  const x1 = Math.min(width, x0 + 5), y1 = Math.min(height, y0 + 5);
  const weights = [], wx = [], wy = [], positive = [], negative = [];
  let bad = 0, centerBad = 0;
  for (let i = 0; i < data.length; i++) {
    const x = i % width, y = Math.floor(i / width), valid = Number.isFinite(data[i]);
    if (!valid) { bad++; if (x >= x0 && x < x1 && y >= y0 && y < y1) centerBad++; }
    const delta = valid ? Math.fround(data[i] - background) : 0;
    const weight = Math.abs(delta);
    weights.push(weight); wx.push(weight * x); wy.push(weight * y);
    positive.push(Math.max(delta, 0)); negative.push(Math.max(-delta, 0));
  }
  const total = sum(weights), pos = sum(positive, true), neg = sum(negative, true);
  const dx = total > 0 ? sum(wx) / total - cx : null;
  const dy = total > 0 ? sum(wy) / total - cy : null;
  return {
    centroid_dx_px: dx, centroid_dy_px: dy,
    centroid_offset_px: dx !== null && dy !== null ? Math.hypot(dx, dy) : null,
    dipole_score: pos + neg > 0 ? 2 * Math.min(pos, neg) / (pos + neg) : null,
    masked_fraction: bad / data.length, masked_fraction_stamp: bad / data.length,
    masked_fraction_center_5x5: centerBad / ((x1 - x0) * (y1 - y0)),
    bad_pixel_count_stamp: bad, bad_pixel_count_center_5x5: centerBad,
  };
}
