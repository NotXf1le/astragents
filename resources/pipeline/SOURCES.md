# Primary scientific sources

- Babamul API implementation:
  https://raw.githubusercontent.com/boom-astro/babamul/main/src/babamul/api.py
- ZTF `candidate` schema:
  https://raw.githubusercontent.com/ZwickyTransientFacility/ztf-avro-alert/master/schema/candidate.avsc
- ZTF `prv_candidate` schema:
  https://raw.githubusercontent.com/ZwickyTransientFacility/ztf-avro-alert/master/schema/prv_candidate.avsc
- ZTF extended cautionary notes:
  https://irsa.ipac.caltech.edu/data/ZTF/docs/ztf_extended_cautionary_notes.pdf
- IRSA ZTF image API and cutout contract:
  https://irsa.ipac.caltech.edu/docs/program_interface/ztf_api.html
- IRSA native ZTF science-product path and suffix contract:
  https://irsa.ipac.caltech.edu/docs/program_interface/ztf_metadata.html
- ZTF Science Data System explanatory supplement (including science mask bits):
  https://irsa.ipac.caltech.edu/data/ZTF/docs/ztf_explanatory_supplement.pdf
- SCAMP astrometric output documentation (world-coordinate RMS values are in degrees):
  https://scamp.readthedocs.io/en/latest/Output.html
- IMCCE SkyBoT cone-search contract:
  https://ssp.imcce.fr/webservices/skybot/api/conesearch/
- IMCCE SkyBoT status contract:
  https://ssp.imcce.fr/webservices/skybot/api/status/
- IMCCE SkyBoT release notes:
  https://ssp.imcce.fr/webservices/skybot/release_notes/
- IAU observer-code source used for Palomar/ZTF code `I41`:
  https://ssp.imcce.fr/webservices/data/displayIAUObsCodes.php

The ZTF schema defines `isdiffpos`, provenance identifiers, astrometry, PSF and
quality metrics. The cautionary notes explain that NaNs mark unusable cutout
pixels and that `ndethist` is not the count of `prv_candidates`.

Native position covariance uses only the fixed-host IRSA products documented
above: `scimrefdiffimg.fits.fz`, `diffimgpsf.fits`, and `mskimg.fits`. The mask
gate uses ZTF's documented value 6141, which rejects bits 0, 2--10, and 12 while
allowing the two clean source-presence bits 1 and 11. SCAMP `ASTRRMS1/2` values
are converted from degrees and added in quadrature to the local PSF-centroid
covariance after both are expressed in the tangent-plane east/north basis.

When those products are not yet deposited, the versioned alert-derived fallback
uses ZTF candidate-schema measurements (`aimage`, `bimage`, `fwhm`, `chipsf`,
and PSF S/N) and the documented 1.01 arcsec/pixel ZTF scale. The local centroid
term is width/S/N with reduced-chi-square inflation and is combined in quadrature
with a conservative 0.085 arcsec frame floor. This is a deterministic fallback,
not a claim of population calibration.

Task 5B's exact reviewed endpoints, parameters, VOTable/status shapes, observer,
ZTF time provenance, review date, scoped source digests, and sanitized fixture
digests are pinned in `config/sso_provider_contract.json`. Its source digests
bind normalized review records rather than claiming byte-identical immutable
copies of mutable web pages; this limitation is explicit in `hash_scope`.

The HTTP 200 complete-empty contract is additionally grounded in a preserved
official fixed-host SkyBoT response captured on 2026-07-21. It contains outer
`QUERY_STATUS=OK`, result-resource `QUERY_STATUS=ERROR`, the provider's exact
no-object message, and a declared/actual zero-row result table. The sanitized
shape, captured raw SHA-256, target/radius/epoch request echoes, and exact
`Num="-"` unnumbered-object sentinel are pinned in the provider contract. All
other `ERROR` tuples or mismatched request echoes remain fail-closed; the
release-note HTTP 204 behavior remains accepted independently.
