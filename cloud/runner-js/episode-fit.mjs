import { finite } from './episode-context.mjs';

function solve(matrix, vector) {
  const n = vector.length;
  const a = matrix.map((row, i) => [...row, vector[i]]);
  for (let column = 0; column < n; column++) {
    let pivot = column;
    for (let row = column + 1; row < n; row++) if (Math.abs(a[row][column]) > Math.abs(a[pivot][column])) pivot = row;
    if (Math.abs(a[pivot][column]) < 1e-15) return null;
    [a[column], a[pivot]] = [a[pivot], a[column]];
    const scale = a[column][column];
    a[column] = a[column].map(value => value / scale);
    for (let row = 0; row < n; row++) {
      if (row === column) continue;
      const factor = a[row][column];
      a[row] = a[row].map((value, j) => value - factor * a[column][j]);
    }
  }
  return a.map(row => row[n]);
}

export function temporalModelComparison(samples) {
  const usable = [...samples].sort((a,b) => Number(a.jd)-Number(b.jd) || (String(a.candid)<String(b.candid)?-1:String(a.candid)>String(b.candid)?1:0))
    .filter(row => finite(row.psfFlux) !== null && (finite(row.psfFluxErr) ?? 0) > 0);
  const limitations = ['PARAMETER_ERRORS_CONDITIONED_ON_REPORTED_PIPELINE_UNCERTAINTIES'];
  if (usable.length < 2) return { state:'INSUFFICIENT_SIGNED_FLUX_POINTS',point_count:usable.length,models:[],selection_policy:'NO_AUTOMATIC_MODEL_SELECTION',limitation_codes:limitations };
  const origin = Number(usable.at(-1).jd);
  const xs = usable.map(row=>Number(row.jd)-origin), ys=usable.map(row=>Number(row.psfFlux)), sigmas=usable.map(row=>Number(row.psfFluxErr));
  const models = [];
  const constant = weightedFit(ys,sigmas,xs.map(()=>[1]),{model:'CONSTANT',parameterCount:1});
  if (constant) models.push({...constant,parameter_names:['flux']});
  if (usable.length >= 3 && Math.max(...xs)>Math.min(...xs)) {
    const linear = weightedFit(ys,sigmas,xs.map(x=>[1,x]),{model:'LINEAR',parameterCount:2});
    if (linear) models.push({...linear,parameter_names:['flux_at_trigger_epoch','slope_flux_per_day']});
  }
  const candidates = [];
  if (usable.length >= 5) {
    const unique = [...new Set(xs)].sort((a,b)=>a-b);
    for (let i=1;i<unique.length-2;i++) {
      const split=(unique[i]+unique[i+1])/2;
      const fit=weightedFit(ys,sigmas,xs.map(x=>[1,x,Math.max(0,x-split)]),{model:'CONTINUOUS_ONE_BREAK',parameterCount:4,extra:{break_jd:origin+split,break_offset_days_from_trigger:split}});
      if(fit) candidates.push({...fit,parameter_names:['flux_at_trigger_epoch','pre_break_slope','slope_change']});
    }
    if(candidates.length) {
      const best=candidates.reduce((a,b)=>b.bic<a.bic?b:a);
      models.push({...best,evaluated_break_candidate_count:candidates.length,break_jd_uncertainty:null,breakpoint_uncertainty_scope:'NOT_ESTIMATED; GRID_SELECTED_BREAK_LOCATION'});
      limitations.push('BREAKPOINT_LOCATION_UNCERTAINTY_NOT_ESTIMATED');
    }
  }
  return {state:'AVAILABLE',point_count:usable.length,first_jd:Number(usable[0].jd),last_jd:origin,baseline_days:origin-Number(usable[0].jd),input_scope:'ALL_QUALITY_SAME_BAND_SIGNED_FLUX_POINTS_THROUGH_TRIGGER',uncertainty_scope:'REPORTED_PIPELINE_ERRORS_ONLY',models,selection_policy:'NO_AUTOMATIC_MODEL_SELECTION; LOWER_BIC_IS_DESCRIPTIVE_ONLY',limitation_codes:limitations};
}

// Python 3.12 float sum compensates cancellation; ordinary JS reduce does not.
function sum(values) {
  let high = 0, low = 0;
  for (const value of values) {
    const next = high + value;
    low += Math.abs(high) >= Math.abs(value) ? (high - next) + value : (value - next) + high;
    high = next;
  }
  return high + low;
}

export function weightedFit(ys, sigmas, design, { model, parameterCount, extra = {} }) {
  const columns = design[0].length;
  const normal = Array.from({length:columns}, () => Array(columns).fill(0));
  const rhs = Array(columns).fill(0);
  for (let r = 0; r < design.length; r++) {
    const row = design[r], weight = 1 / sigmas[r] ** 2;
    for (let i = 0; i < columns; i++) {
      rhs[i] += weight * row[i] * ys[r];
      for (let j = 0; j < columns; j++) normal[i][j] += weight * row[i] * row[j];
    }
  }
  const parameters = solve(normal, rhs);
  if (parameters === null) return null;
  const inverse = Array.from({length:columns}, (_, i) => solve(normal, Array.from({length:columns}, (_, j) => Number(i === j))));
  const errors = inverse.map((column, i) => column && column[i] >= 0 ? Math.sqrt(column[i]) : null);
  const predictions = design.map(row => sum(row.map((value, i) => parameters[i] * value)));
  const residuals = ys.map((y, i) => (y - predictions[i]) ** 2);
  const chi = sum(ys.map((y, i) => ((y - predictions[i]) / sigmas[i]) ** 2));
  const likelihood = -0.5 * sum(ys.map((y, i) => ((y - predictions[i]) / sigmas[i]) ** 2 + Math.log(2 * Math.PI * sigmas[i] ** 2)));
  const dof = ys.length - parameterCount;
  return {
    model, parameter_count:parameterCount, parameters, parameter_standard_errors:errors,
    parameter_uncertainty_scope:'CONDITIONAL_ON_MODEL_FORM_AND_REPORTED_PIPELINE_ERRORS',
    chi_square:chi, degrees_of_freedom:dof, reduced_chi_square:dof > 0 ? chi / dof : null,
    log_likelihood:likelihood, bic:parameterCount * Math.log(ys.length) - 2 * likelihood,
    residual_rms_flux:Math.sqrt(sum(residuals) / ys.length), ...extra,
  };
}
