import { unpackCutout } from './cutout-bytes.mjs';
import {tanWcs} from './wcs.mjs';

function fitsSum(bytes){
  const view=new DataView(bytes.buffer,bytes.byteOffset,bytes.byteLength);let sum=0;
  for(let i=0;i<bytes.length;i+=4){sum+=view.getUint32(i);sum=(sum%4294967296)+Math.floor(sum/4294967296);}
  return sum>>>0;
}
function checksumText(value){
  const chars=new Uint8Array(16);
  const excluded=x=>(x>=58&&x<=64)||(x>=91&&x<=96);
  for(let i=0;i<4;i++){
    const byte=(value>>>((3-i)*8))&255,q=Math.floor(byte/4)+48;
    const lane=[q+byte%4,q,q,q];
    for(const j of [0,2])while(excluded(lane[j])||excluded(lane[j+1])){lane[j]++;lane[j+1]--;}
    for(let j=0;j<4;j++)chars[4*j+i]=lane[j];
  }
  return Array.from({length:16},(_,i)=>String.fromCharCode(chars[(i+15)%16])).join('');
}

function cardValue(text) {
  const input = text.trimStart();
  if (input.startsWith("'")) {
    let value = '';
    for (let i = 1; i < input.length; i++) {
      if (input[i] !== "'") value += input[i];
      else if (input[i + 1] === "'") { value += "'"; i++; }
      else return value.trimEnd();
    }
    throw new Error('Unterminated FITS string');
  }
  const value = input.split('/')[0].trim();
  if (value === 'T' || value === 'F') return value === 'T';
  if (!value) return null;
  const number = Number(value.replace(/[dD]/g, 'E'));
  if (!Number.isFinite(number)) throw new Error('Invalid FITS scalar');
  return number;
}

// Primary image path used by Python decode_cutout(hdul[0]). Tile-compressed
// extension decoding and complete FITS metadata semantics remain unported.
export async function decodeFitsImage(blob,{preservePrecision=false}={}) {
  const raw = await unpackCutout(blob);
  const decoder = new TextDecoder('ascii');
  const header = Object.create(null), cards = [];
  let offset = 0, ended = false;
  for (; offset + 80 <= raw.length; offset += 80) {
    const card = decoder.decode(raw.subarray(offset, offset + 80));
    cards.push(card);
    const key = card.slice(0, 8).trim();
    if (key === 'END') { offset += 80; ended = true; break; }
    if (card[8] === '=' && !Object.hasOwn(header, key)) header[key] = cardValue(card.slice(10));
  }
  if (!ended) throw new Error('FITS header has no END card');
  const axes = header.NAXIS ?? 0;
  if (axes === 0) throw new Error('FITS has no pixels');
  if (axes !== 2) throw new Error(`Unsafe FITS image axis count: ${axes}`);
  const width = header.NAXIS1, height = header.NAXIS2;
  if (!Number.isInteger(width) || !Number.isInteger(height)) throw new Error('Unsafe FITS image dimensions');
  if (width <= 0 || height <= 0 || width * height > 4000000) throw new Error(`Unsafe FITS image shape: (${height}, ${width})`);
  const bitpix = header.BITPIX;
  if (![8, 16, 32, 64, -32, -64].includes(bitpix)) throw new Error('Unsupported FITS BITPIX');
  offset = Math.ceil(offset / 2880) * 2880;
  const count = width * height, stride = Math.abs(bitpix) / 8;
  if (offset + count * stride > raw.length) throw new Error('Truncated FITS pixels');
  const view = new DataView(raw.buffer, raw.byteOffset, raw.byteLength);
  const pixels = preservePrecision ? new Float64Array(count) : new Float32Array(count);
  const scale = header.BSCALE ?? 1, zero = header.BZERO ?? 0;
  const pseudoUnsigned = [16, 32, 64].includes(bitpix) && scale === 1 && zero === 2 ** (bitpix - 1);
  const float32Arithmetic = bitpix === -32 || (bitpix > 0 && bitpix <= 16);
  for (let i = 0; i < count; i++) {
    const p = offset + i * stride;
    let value = bitpix === 8 ? view.getUint8(p) : bitpix === 16 ? view.getInt16(p) : bitpix === 32 ? view.getInt32(p) : bitpix === 64 ? Number(view.getBigInt64(p)) : bitpix === -32 ? view.getFloat32(p) : view.getFloat64(p);
    if (pseudoUnsigned) {
      value = bitpix === 64 ? Number(view.getBigInt64(p) + (1n << 63n)) : value + zero;
    // Astropy's pinned implementation tests BLANK truthiness; BLANK=0 is not
    // masked. Preserve reference behavior here rather than correcting it silently.
    } else if (bitpix > 0 && header.BLANK && value === header.BLANK) value = NaN;
    else if (float32Arithmetic) {
      value = Math.fround(value);
      if (scale !== 1) value = Math.fround(value * Math.fround(scale));
      if (zero !== 0) value = Math.fround(value + Math.fround(zero));
    } else value = value * scale + zero;
    pixels[i] = value;
    if (!Number.isFinite(pixels[i])) pixels[i] = NaN;
  }
  return { width, height, pixels, header, cards, raw };
}

// Whitelisted public image output. Only validated TAN WCS is currently
// supported; distortion terms are rejected rather than silently discarded.
export function encodeSanitizedFits(image,{epoch,plane,mask=false,preserveCelestialWcs=false}){
  if(preserveCelestialWcs)tanWcs(image.header);
  const {width,height,pixels}=image;
  if(!Number.isInteger(width)||!Number.isInteger(height)||width<=0||height<=0||width*height>4000000||pixels.length!==width*height)throw new Error('Unsafe FITS image dimensions');
  const card=(key,value)=>{
    const formatted=typeof value==='string'?`'${value.replaceAll("'","''")}'`:typeof value==='boolean'?(value?'T':'F'):String(value);
    const text=key.padEnd(8)+'= '+(typeof value==='string'?formatted:formatted.padStart(20));
    if(text.length>80||/[^\x20-\x7e]/u.test(text))throw new Error('Invalid FITS header card');
    return text.padEnd(80);
  };
  const cards=[card('SIMPLE',true),card('BITPIX',mask?8:-32),card('NAXIS',2),card('NAXIS1',width),card('NAXIS2',height),card('EXTEND',true),card('AGVER','1.0'),card('AGEPOCH',epoch),card('AGPLANE',plane)];
  if(mask)cards.push(card('MASKVAL',1));
  else if(image.header.BUNIT)cards.push(card('BUNIT',String(image.header.BUNIT).slice(0,60)));
  if(preserveCelestialWcs&&!mask){
    const keys=['WCSAXES','CRPIX1','CRPIX2','CRVAL1','CRVAL2','CTYPE1','CTYPE2','CUNIT1','CUNIT2','CDELT1','CDELT2','PC1_1','PC1_2','PC2_1','PC2_2','CD1_1','CD1_2','CD2_1','CD2_2','LONPOLE','LATPOLE','RADESYS','EQUINOX'];
    for(const key of keys)if(Object.hasOwn(image.header,key))cards.push(card(key,image.header[key]));
  }
  const dataSumIndex=cards.length;
  cards.push(card('DATASUM','0'));
  const checksumIndex=cards.length;
  cards.push(card('CHECKSUM','0000000000000000'));
  cards.push('END'.padEnd(80));
  const headerLength=Math.ceil(cards.length*80/2880)*2880;
  const size=width*height*(mask?1:4);
  const output=new Uint8Array(headerLength+Math.ceil(size/2880)*2880);
  output.fill(32,0,headerLength);output.set(new TextEncoder().encode(cards.join('')));
  const view=new DataView(output.buffer);
  for(let i=0;i<pixels.length;i++){
    if(mask)output[headerLength+i]=Number(!Number.isFinite(pixels[i]));
    else view.setFloat32(headerLength+4*i,Number.isFinite(pixels[i])?pixels[i]:NaN);
  }
  const encoder=new TextEncoder();
  output.set(encoder.encode(card('DATASUM',String(fitsSum(output.subarray(headerLength))))),dataSumIndex*80);
  output.set(encoder.encode(card('CHECKSUM',checksumText((~fitsSum(output))>>>0))),checksumIndex*80);
  return output;
}
