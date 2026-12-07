const radians=Math.PI/180;

// TAN first; reject distortion terms rather than silently dropping them.
export function tanWcs(header){
  if(header.CTYPE1!=='RA---TAN'||header.CTYPE2!=='DEC--TAN'
    ||Object.keys(header).some(k=>/^(PV|A_|B_|AP_|BP_|CROTA)/u.test(k))
    ||(header.LONPOLE??180)!==180
    ||[header.CUNIT1??'deg',header.CUNIT2??'deg'].some(x=>x!=='deg'))throw new Error('Unsupported celestial WCS');
  const crpix=[header.CRPIX1??0,header.CRPIX2??0],ra=(header.CRVAL1??0)*radians,dec=(header.CRVAL2??0)*radians;
  const cd=Object.keys(header).some(k=>/^CD[12]_[12]$/u.test(k))?
    [header.CD1_1??0,header.CD1_2??0,header.CD2_1??0,header.CD2_2??0]:
    [(header.CDELT1??1)*(header.PC1_1??1),(header.CDELT1??1)*(header.PC1_2??0),(header.CDELT2??1)*(header.PC2_1??0),(header.CDELT2??1)*(header.PC2_2??1)];
  const determinant=cd[0]*cd[3]-cd[1]*cd[2];
  if(![...crpix,ra,dec,...cd,determinant].every(Number.isFinite)||determinant===0)throw new Error('Invalid celestial WCS');
  const sin=Math.sin(dec),cos=Math.cos(dec);
  return {
    pixelToWorld(x,y){
      const dx=x+1-crpix[0],dy=y+1-crpix[1];
      const xi=(cd[0]*dx+cd[1]*dy)*radians,eta=(cd[2]*dx+cd[3]*dy)*radians;
      const denominator=cos-eta*sin;
      return [((ra+Math.atan2(xi,denominator))/radians%360+360)%360,Math.atan2(sin+eta*cos,Math.hypot(denominator,xi))/radians];
    },
    worldToPixel(raDegrees,decDegrees){
      const delta=raDegrees*radians-ra,d=decDegrees*radians;
      const denominator=Math.sin(d)*sin+Math.cos(d)*cos*Math.cos(delta);
      if(denominator<=0)return [NaN,NaN];
      const xi=Math.cos(d)*Math.sin(delta)/denominator/radians;
      const eta=(Math.sin(d)*cos-Math.cos(d)*sin*Math.cos(delta))/denominator/radians;
      return [(cd[3]*xi-cd[1]*eta)/determinant+crpix[0]-1,(-cd[2]*xi+cd[0]*eta)/determinant+crpix[1]-1];
    },
  };
}
