export function finite(value) {
  if (value === null || value === undefined || typeof value === 'boolean' || value === '') return null;
  if (typeof value !== 'string' && typeof value !== 'number') return null;
  if (typeof value === 'string' && !value.trim()) return null;
  const number = Number(value);
  return Number.isFinite(number) ? number : null;
}
const jdOf = row => finite(row.time) ?? finite(row.jd);
const bandOf = row => String(row.band || '').trim();

export function lastUpperLimit(rows, { band, triggerJd }) {
  let best = null;
  for (const row of rows) {
    const jd = jdOf(row), limit = finite(row.diffmaglim);
    if (jd === null || jd >= triggerJd || bandOf(row) !== band || limit === null) continue;
    if (!best || jd > best.jd || (jd === best.jd && limit > best.diffmaglim)) best = { jd, diffmaglim: limit };
  }
  return best ? { ...best, days_before_trigger: triggerJd - best.jd, interpretation: 'OBSERVATIONAL_LIMIT_NOT_A_DETECTION' } : null;
}

export function forcedContext(rows, { band, triggerJd }) {
  const selected = rows.filter(row => { const jd = jdOf(row); return jd !== null && jd <= triggerJd && bandOf(row) === band; });
  const signs = [];
  let signed = 0;
  const nativePairs = selected.filter(row => finite(row.forcediffimflux_dn) !== null && (finite(row.forcediffimfluxunc_dn) ?? 0) > 0);
  for (const row of selected) {
    const flux = finite(row.psfFlux);
    if (flux !== null) { signed++; signs.push(flux >= 0); continue; }
    const value = row.isdiffpos;
    if (value === true || value === 1) signs.push(true);
    else if (value === false || value === 0) signs.push(false);
    else if (typeof value === 'string') {
      const text = value.trim().toLowerCase();
      if (['true','t','1','+','positive'].includes(text)) signs.push(true);
      else if (['false','f','0','-','negative'].includes(text)) signs.push(false);
    }
  }
  const fields = ['field','ccdid','qid','rfid'];
  const present = (row, key) => row[key] !== undefined && row[key] !== null && row[key] !== '';
  const complete = selected.filter(row => fields.every(key => present(row,key)));
  const partial = selected.some(row => fields.some(key => present(row,key)));
  const groups = new Set(complete.map(row => JSON.stringify(fields.map(key => String(row[key])))));
  const quality = selected.filter(row => ['procstatus','infobitssci'].every(key => present(row,key)));
  return {
    same_band_measurement_count: selected.length,
    positive_difference_count: signs.length ? signs.filter(Boolean).length : null,
    negative_difference_count: signs.length ? signs.filter(x => !x).length : null,
    signed_flux_measurement_count: signed,
    ...(nativePairs.length ? {native_dn_flux_pair_count:nativePairs.length} : {}),
    sign_state: signs.length ? 'DERIVED_FROM_SIGNED_FLUX_OR_EXPLICIT_SIGN' : 'UNAVAILABLE',
    reference_group_state: selected.length && complete.length === selected.length ? 'COMPLETE' : partial ? 'PARTIAL' : 'UNAVAILABLE',
    reference_group_count: groups.size || null,
    quality_metadata_state: selected.length && quality.length === selected.length ? 'PRESENT_UNAPPLIED' : quality.length ? 'PARTIAL_UNAPPLIED' : 'UNAVAILABLE',
    quality_state: 'LIMITED_NO_VALIDATED_REFERENCE_AND_QUALITY_POLICY',
    scientific_use: 'CONTEXT_ONLY_UNTIL_REFERENCE_AND_QUALITY_QUALIFIED',
  };
}
