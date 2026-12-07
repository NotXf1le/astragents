import {decodeFitsImage} from './fits-image.mjs';
import {imageMetrics} from './image-metrics.mjs';
import {encodePreviewPng} from './png.mjs';
const roundEven = x => x % 1 === 0.5 ? (Math.floor(x) % 2 ? Math.ceil(x) : Math.floor(x)) : Math.round(x);
function percentile(sorted, q) {
  const index = (sorted.length - 1) * q;
  const low = Math.floor(index), fraction = index - low;
  const a = sorted[low], b = sorted[Math.min(low + 1, sorted.length - 1)];
  const delta = Math.fround(b - a);
  return fraction >= 0.5 ? b - delta * (1 - fraction) : a + delta * fraction;
}

// Packet-builder image stage. Source/header stay private until FITS/header
// sanitization is implemented; only derived preview bytes are public candidates.
export async function renderCutout(blob,{difference=false}={}){
  const image=await decodeFitsImage(blob);
  const preview=previewPixels(image,{difference});
  const annotated=previewPixels(image,{difference,annotated:true});
  const maskPixels=new Uint8Array(image.width*image.height*25);
  for(let y=0;y<image.height;y++)for(let x=0;x<image.width;x++){
    const value=Number.isFinite(image.pixels[(image.height-1-y)*image.width+x])?0:255;
    for(let dy=0;dy<5;dy++)for(let dx=0;dx<5;dx++)maskPixels[(y*5+dy)*image.width*5+x*5+dx]=value;
  }
  const mask={width:preview.width,height:preview.height,channels:1,pixels:maskPixels};
  return {image,metrics:imageMetrics(image),preview,annotated,mask,
    previewPng:await encodePreviewPng(preview),annotatedPng:await encodePreviewPng(annotated),maskPng:await encodePreviewPng(mask)};
}

// Pixel buffer only; PNG encoding and byte-level provenance remain separate.
export function previewPixels({ width, height, pixels }, { difference = false, annotated = false } = {}) {
  const data = Float32Array.from(pixels);
  const finite = [...data].filter(Number.isFinite).sort((a, b) => a - b);
  const lo = finite.length ? percentile(finite, 0.01) : 0;
  const hi = finite.length ? Math.max(percentile(finite, 0.995), lo + 1e-12) : 1;
  const scale = finite.length ? Math.max(percentile(finite.map(Math.abs).sort((a, b) => a - b), 0.99), 1e-12) : 1;
  const channels = annotated ? 3 : 1;
  const output = new Uint8Array(width * height * 25 * channels);
  for (let y = 0; y < height; y++) for (let x = 0; x < width; x++) {
    const value = data[(height - 1 - y) * width + x];
    let gray = 0;
    if (finite.length) {
      let normalized;
      if (difference) {
        normalized = Math.fround(Math.fround(Math.fround(value / Math.fround(scale)) + 1) * 0.5);
        normalized = Number.isNaN(normalized) ? 0.5 : Math.max(0, Math.min(1, normalized));
        gray = roundEven(Math.fround(normalized * 255));
      } else {
        normalized = Math.max(0, Math.min(1, (value - lo) / (hi - lo)));
        normalized = Math.asinh(8 * normalized) / Math.asinh(8);
        gray = Number.isNaN(normalized) ? 0 : roundEven(normalized * 255);
      }
    }
    for (let dy = 0; dy < 5; dy++) for (let dx = 0; dx < 5; dx++) {
      const offset = ((y * 5 + dy) * width * 5 + x * 5 + dx) * channels;
      if (annotated && !Number.isFinite(value)) output.set([255, 0, 255], offset);
      else for (let c = 0; c < channels; c++) output[offset + c] = gray;
    }
  }
  return { width: width * 5, height: height * 5, channels, pixels: output };
}
