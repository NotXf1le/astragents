import {Matrix,SingularValueDecomposition} from 'ml-matrix';
import {sum} from './image-metrics.mjs';
import {tanWcs} from './wcs.mjs';
import {decodeFitsImage} from './fits-image.mjs';
import defaultPolicy from '../../resources/pipeline/config/native_astrometry.json' with {type:'json'};

// NumPy lstsq(rcond=None): cutoff scales with max(shape), not library defaults.
export function nativeLeastSquares(rows,values){
  const a=new Matrix(rows),svd=new SingularValueDecomposition(a,{autoTranspose:true});
  const singular=svd.diagonal,u=svd.leftSingularVectors,v=svd.rightSingularVectors;
  const threshold=Number.EPSILON*Math.max(a.rows,a.columns)*singular[0];
  const coefficients=Array(a.columns).fill(0);let rank=0;
  for(let k=0;k<singular.length;k++){
    if(singular[k]<=threshold)continue;rank++;
    let projection=0;for(let i=0;i<a.rows;i++)projection+=u.get(i,k)*values[i];
    for(let j=0;j<a.columns;j++)coefficients[j]+=v.get(j,k)*projection/singular[k];
  }
  return {coefficients,rank};
}

// NumPy pinv default relative singular-value cutoff is 1e-15.
export function nativePseudoInverse(rows){
  const a=new Matrix(rows),svd=new SingularValueDecomposition(a,{autoTranspose:true});
  const singular=svd.diagonal,u=svd.leftSingularVectors,v=svd.rightSingularVectors;
  const out=Matrix.zeros(a.columns,a.rows);
  for(let k=0;k<singular.length;k++)if(singular[k]>1e-15*singular[0]){
    for(let i=0;i<a.columns;i++)for(let j=0;j<a.rows;j++)out.set(i,j,out.get(i,j)+v.get(i,k)*u.get(j,k)/singular[k]);
  }
  return out.to2DArray();
}

export function fitNativePsf(difference,psfImage,mask,{ra,dec,policy=defaultPolicy}){
  if(difference.width!==mask.width||difference.height!==mask.height)throw new Error('NATIVE_MASK_SHAPE_MISMATCH');
  if(psfImage.width<9||psfImage.height<9||psfImage.width%2===0||psfImage.height%2===0)throw new Error('NATIVE_PSF_SHAPE_INVALID');
  if(!Array.from(psfImage.pixels).every(Number.isFinite))throw new Error('NATIVE_PSF_NONFINITE');
  const psfTotal=sum(Array.from(psfImage.pixels));
  if(!Number.isFinite(psfTotal)||psfTotal<=0)throw new Error('NATIVE_PSF_NORMALIZATION_INVALID');
  const psf=Array.from(psfImage.pixels,x=>x/psfTotal);
  const wcs=tanWcs(difference.header),[expectedX,expectedY]=wcs.worldToPixel(ra,dec);
  if(!Number.isFinite(expectedX)||!Number.isFinite(expectedY))throw new Error('NATIVE_WCS_POSITION_NONFINITE');
  const round=x=>x%1===0.5?(Math.floor(x)%2?Math.ceil(x):Math.floor(x)):Math.round(x);
  const half=policy.fit_half_size_pixels,xmin=round(expectedX)-half,ymin=round(expectedY)-half;
  if(xmin<0||ymin<0||xmin+half*2+1>difference.width||ymin+half*2+1>difference.height)throw new Error('NATIVE_FIT_WINDOW_OUTSIDE_CUTOUT');
  const points=[];let fatalCount=0;
  for(let y=ymin;y<=ymin+2*half;y++)for(let x=xmin;x<=xmin+2*half;x++){
    const i=y*difference.width+x;
    if(mask.pixels[i]&policy.fatal_mask_bits)fatalCount++;
    if(Number.isFinite(difference.pixels[i])&&!(mask.pixels[i]&policy.fatal_mask_bits))points.push({x,y,value:difference.pixels[i]});
  }
  const sample=(x,y)=>{
    const x0=Math.floor(x),y0=Math.floor(y),fx=x-x0,fy=y-y0,w=psfImage.width;
    if(x0<0||y0<0||x0+1>=w||y0+1>=psfImage.height)return null;
    return psf[y0*w+x0]*(1-fx)*(1-fy)+psf[y0*w+x0+1]*fx*(1-fy)+psf[(y0+1)*w+x0]*(1-fx)*fy+psf[(y0+1)*w+x0+1]*fx*fy;
  };
  const solveAt=(x,y)=>{
    const design=[],values=[];
    for(const point of points){
      const template=sample(point.x-x+(psfImage.width-1)/2,point.y-y+(psfImage.height-1)/2);
      if(template===null)continue;
      design.push([template,1,(point.x-expectedX)/Math.max(half,1),(point.y-expectedY)/Math.max(half,1)]);values.push(point.value);
    }
    if(values.length<policy.minimum_valid_fit_pixels)throw new Error('NATIVE_FIT_VALID_PIXELS_INSUFFICIENT');
    const fit=nativeLeastSquares(design,values);
    if(fit.rank!==4||!fit.coefficients.every(Number.isFinite))throw new Error('NATIVE_PSF_FIT_SINGULAR');
    const residuals=values.map((value,i)=>value-design[i].reduce((s,t,j)=>s+t*fit.coefficients[j],0));
    return {x,y,objective:sum(residuals.map(x=>x*x)),parameters:fit.coefficients,residuals,validPixels:values.length};
  };
  let best=null;
  for(const [step,radius] of [[0.25,policy.search_radius_pixels],[0.05,0.30],[0.01,0.06]]){
    const bx=best?.x??expectedX,by=best?.y??expectedY,start=-radius;
    const count=Math.ceil((radius+step/2-start)/step),increment=(start+step)-start;
    for(let i=0;i<count;i++)for(let j=0;j<count;j++){
      const fit=solveAt(bx+start+i*increment,by+start+j*increment);
      if(!best||fit.objective<best.objective||(fit.objective===best.objective&&(fit.x<best.x||(fit.x===best.x&&fit.y<best.y))))best=fit;
    }
  }
  const amplitude=best.parameters[0];
  if(amplitude<=0)throw new Error('NATIVE_PSF_AMPLITUDE_SIGN_MISMATCH');
  const median=values=>{const s=[...values].sort((a,b)=>a-b),i=Math.floor(s.length/2);return s.length%2?s[i]:(s[i-1]+s[i])/2;};
  const centerResidual=median(best.residuals);
  const residualSigma=1.4826*median(best.residuals.map(x=>Math.abs(x-centerResidual)));
  if(!Number.isFinite(residualSigma)||residualSigma<=0)throw new Error('NATIVE_RESIDUAL_NOISE_INVALID');
  const jacobian=[];
  for(const point of points){
    const x=point.x-best.x+(psfImage.width-1)/2,y=point.y-best.y+(psfImage.height-1)/2;
    const template=sample(x,y);if(template===null)continue;
    const dx=amplitude*((sample(x-0.01,y)??0)-(sample(x+0.01,y)??0))/0.02;
    const dy=amplitude*((sample(x,y-0.01)??0)-(sample(x,y+0.01)??0))/0.02;
    jacobian.push([dx,dy,template,1,(point.x-expectedX)/Math.max(half,1),(point.y-expectedY)/Math.max(half,1)]);
  }
  const j=new Matrix(jacobian),svd=new SingularValueDecomposition(j,{autoTranspose:true});
  const cutoff=Number.EPSILON*Math.max(j.rows,j.columns)*svd.diagonal[0];
  if(svd.diagonal.filter(x=>x>cutoff).length!==6)throw new Error('NATIVE_COVARIANCE_FIT_SINGULAR');
  const covariance=nativePseudoInverse(j.transpose().mmul(j).to2DArray()).map(row=>row.map(x=>x*residualSigma**2));
  const pixelCovariance=[[covariance[0][0],(covariance[0][1]+covariance[1][0])/2],[(covariance[0][1]+covariance[1][0])/2,covariance[1][1]]];
  if(!pixelCovariance.flat().every(Number.isFinite)||pixelCovariance[0][0]<=0||pixelCovariance[0][0]*pixelCovariance[1][1]-pixelCovariance[0][1]**2<=0)throw new Error('NATIVE_PIXEL_COVARIANCE_INVALID');
  const amplitudeSigma=Math.sqrt(Math.max(covariance[2][2],0)),fitSnr=amplitudeSigma>0?amplitude/amplitudeSigma:Infinity;
  if(!Number.isFinite(fitSnr)||fitSnr<policy.minimum_fit_snr)throw new Error('NATIVE_PSF_FIT_SNR_INSUFFICIENT');
  const centroidResidual=Math.hypot(best.x-expectedX,best.y-expectedY);
  if(centroidResidual>policy.maximum_centroid_residual_pixels)throw new Error('NATIVE_CENTROID_RESIDUAL_TOO_LARGE');
  const world=wcs.pixelToWorld(best.x,best.y),rad=Math.PI/180;
  const offsets=other=>{
    const delta=(other[0]-world[0])*rad,d=other[1]*rad,d0=world[1]*rad;
    const east=Math.cos(d)*Math.sin(delta),north=Math.sin(d)*Math.cos(d0)-Math.cos(d)*Math.sin(d0)*Math.cos(delta);
    const forward=Math.sin(d)*Math.sin(d0)+Math.cos(d)*Math.cos(d0)*Math.cos(delta);
    return [Math.atan2(east,forward)/rad*3600,Math.atan2(north,Math.hypot(east,forward))/rad*3600];
  };
  const xOffset=offsets(wcs.pixelToWorld(best.x+0.001,best.y)),yOffset=offsets(wcs.pixelToWorld(best.x,best.y+0.001));
  const skyJacobian=[[xOffset[0]/0.001,yOffset[0]/0.001],[xOffset[1]/0.001,yOffset[1]/0.001]];
  if(!skyJacobian.flat().every(Number.isFinite))throw new Error('NATIVE_WCS_JACOBIAN_INVALID');
  const rmsRa=difference.header.ASTRRMS1,rmsDec=difference.header.ASTRRMS2;
  if(!Number.isFinite(rmsRa)||!Number.isFinite(rmsDec)||rmsRa<=0||rmsDec<=0)throw new Error('NATIVE_FRAME_ASTROMETRIC_RMS_MISSING');
  const frameEast=rmsRa*3600*Math.cos(world[1]*rad),frameNorth=rmsDec*3600;
  const transform=new Matrix(skyJacobian);
  const sky=transform.mmul(new Matrix(pixelCovariance)).mmul(transform.transpose()).to2DArray();
  sky[0][0]+=frameEast**2;sky[1][1]+=frameNorth**2;
  sky[0][1]=sky[1][0]=(sky[0][1]+sky[1][0])/2;
  if(!sky.flat().every(Number.isFinite)||sky[0][0]<=0||sky[0][0]*sky[1][1]-sky[0][1]**2<=0)throw new Error('NATIVE_SKY_COVARIANCE_INVALID');
  const sigmaRa=Math.sqrt(sky[0][0]),sigmaDec=Math.sqrt(sky[1][1]);
  const scalar=Math.sqrt((sky[0][0]+sky[1][1]+Math.hypot(sky[0][0]-sky[1][1],2*sky[0][1]))/2);
  if(!(scalar>=policy.minimum_position_uncertainty_arcsec&&scalar<=policy.maximum_position_uncertainty_arcsec))throw new Error('NATIVE_POSITION_UNCERTAINTY_OUT_OF_RANGE');
  const measurement={position_uncertainty_arcsec:scalar,position_uncertainty_origin:'MEASURED',position_uncertainty_provenance:'ztf-native-psf-wcs-covariance-v1',position_sigma_ra_cosdec_arcsec:sigmaRa,position_sigma_dec_arcsec:sigmaDec,position_correlation:sky[0][1]/(sigmaRa*sigmaDec),position_covariance_arcsec2:sky};
  const diagnostics={fit_x_px:best.x,fit_y_px:best.y,expected_x_px:expectedX,expected_y_px:expectedY,centroid_residual_px:centroidResidual,fit_snr:fitSnr,amplitude_dn:amplitude,residual_sigma_dn:residualSigma,chi2:sum(best.residuals.map(x=>(x/residualSigma)**2)),degrees_of_freedom:Math.max(0,best.validPixels-6),valid_fit_pixels:best.validPixels,fatal_masked_fraction_fit:fatalCount/(2*half+1)**2,pixel_covariance_px2:pixelCovariance,pixel_to_sky_jacobian_arcsec_per_px:skyJacobian,frame_astrometric_rms_ra_coordinate_deg:rmsRa,frame_astrometric_rms_dec_coordinate_deg:rmsDec,frame_astrometric_sigma_ra_cosdec_arcsec:frameEast,frame_astrometric_sigma_dec_arcsec:frameNorth,fitted_ra_deg:world[0],fitted_dec_deg:world[1]};
  return {...best,expectedX,expectedY,residualSigma,pixelCovariance,fitSnr,centroidResidual,skyJacobian,measurement,diagnostics};
}

export async function measureNativePositionCovariance(differenceFits,psfFits,maskFits,options){
  const images=await Promise.all([differenceFits,psfFits,maskFits].map(bytes=>decodeFitsImage(bytes,{preservePrecision:true})));
  if(![8,16,32,64].includes(images[2].header.BITPIX))throw new Error('NATIVE_MASK_TYPE_INVALID');
  const {measurement,diagnostics}=fitNativePsf(...images,options);
  return {status:'AVAILABLE',limitation_codes:[],measurement,diagnostics};
}
