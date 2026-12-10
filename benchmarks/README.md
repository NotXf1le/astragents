# Benchmark reproduction

This directory contains data acquisition, calibration and evaluation code.
Historical pilot outputs and downloaded data are omitted from this source snapshot.
Retrieve the inputs from their original providers using the pinned provenance and
instructions below.
Respect the data providers' terms and licenses. Do not use labeled holdout data for
prompt tuning. The local automated test suite does not require these downloads.

## Offline paired scientific acceptance benchmark

2026-12-03. This is a deterministic regression check, not an astrophysical accuracy benchmark or an LLM quality comparison. No provider or model API requests were made.

## Reproduce

From the repository root:

```sh
node --experimental-sqlite --test cloud/tests/web-science-policy-benchmark.test.mjs
node --experimental-sqlite --test cloud/tests/web-research-real-verifier.test.mjs cloud/tests/web-research-turn.test.mjs cloud/tests/web-research-worker.test.mjs cloud/tests/web-mw-verified-context.test.mjs cloud/tests/web-mw-receipts.test.mjs
```

Both paths use the same synthetic recorded ZTF fixture (`ZTF_JS_PORT_FIXTURE`, packet `agpkt_9d0f77f932c690bd`, trigger JD 2460000.5). The legacy comparison rebuilds its deterministic evidence and reads the intact archived scripted Scientist report; the web path runs the actual Cloud bundle verifier and controller, not mocked scientific evidence. A separate neutral stub test covers controller policy mechanics only. Source records deliberately contain future observations to test the cutoff. The fixture's deliberately defective image stamp is an engineering test oracle, not a known astrophysical class.

## Findings

| Check | Legacy 0.4 | 0.5 before correction (observed) | 0.5 after correction (test) |
| --- | --- | --- | --- |
| Deterministic trigger artifact | 24 packet evidence items; two valid terminal stamp claims; archived scripted action `LIKELY_ARTIFACT` | Four complete projections returned `OTHER`; `LIKELY_ARTIFACT` unavailable | Each of four possible first tools preserves both terminal claims with provenance. `LIKELY_ARTIFACT` accepted, conflicting `WATCH` and `KNOWN_OBJECT` rejected. |
| Motion | Limited evidence | Two-epoch fit, zero H1 residual degrees of freedom; `COMPLETE` retrieval could contribute to follow-up | Limited motion cannot satisfy scientific follow-up eligibility. |
| Solar-system catalog | No physical exclusion established | `INDETERMINATE`, query unavailable; `COMPLETE` retrieval could contribute to follow-up | Unavailability is not negative evidence; no qualified negative catalog flag. |
| Follow-up | A qualifying deterministic positive signal and no terminal veto required; selected trigger triplets present | Four retrieved results alone allowed the model to recommend follow-up even on this defective packet | Actual terminal veto blocks follow-up, and neutral synthetic four-result control independently proves completion count alone is insufficient. |
| Temporal cutoff | Original packet includes only eligible observations | Two eligible epochs | Both retained epochs at or before cutoff; future rows excluded. |
| Incomplete work | Legacy sealed result | `PARTIAL` acceptable | `PARTIAL` remains available and retains completed evidence; exhausted budget has an explicit limitation. |

The original archived report and regenerated packet had the same packet ID and trigger but a different archive SHA-256. The benchmark verifies rejection of that historical mismatch and independently verifies successful full sealed replay of `scientist-session-v3-current.json`, separately regenerated with the offline scripted legacy producer on the exact current packet. The historical archive was never rewritten.

The corrected web tools reuse the existing deterministic claim policy and project the exact claims, measurements, provenance and triplet availability into the evidence payload. They do not claim visual image inspection. A terminal fact takes precedence over conflicting actions. A multiwavelength-only result cannot close a complete report without the primary packet assessment. Exact SSO corroboration, when provided by the verified SSO adapter, uses the existing strict identity predicate; an unavailable query is neutral. Follow-up now requires a deterministic positive trigger, available trigger triplet, reliable stationary fit and a qualified negative known-SSO catalog result (which still cannot exclude all physical moving objects), as well as the four cited scientific tests. This is intentionally stricter than receipt of four tool responses. The provider may not support such a qualified negative conclusion, so follow-up recall must be measured before wider rollout; WATCH or PARTIAL are safer than fabricating a negative.

## Results and remaining work

Initial run after correction: **4/4** new benchmark checks passed; the five targeted existing regression files passed **11/11** tests (including real-verifier, durable-turn, mock-provider request-shape, multiwavelength receipt and replay checks).

The initial experimental suite passed 35/38; the three original setup failures were subsequently resolved. The tests now exercise the compiled cloud implementation and canonical migrations via the standard cloud test command.

No real class precision, recall, false-follow-up rate, calibration, matched model costs or latency can be inferred from this one object. Scripted model decisions are not a factual measurement of Terra's decisions. Numeric morphology is not independent visual inspection; selected epoch photometry is not a complete light curve. Catalog association coverage remains incomplete. The protocol's broader hypothesis ledger and independent reviewer are unvalidated. Legacy public-result semantics and web reports still differ.

Next benchmark: freeze independently labelled object groups and as-of cutoffs (BTS positives, verified artifacts, moving objects, known variables, ambiguous events), extract the exact per-object packet once, and run frozen 0.4 vs 0.5 adapters against it. Score scientific action and evidence integrity separately from class labels; report abstention, false follow-up, recall, latency and cost under matched limits. Use model-free scripted acceptance tests first; defer paid matched-model runs until an approved provider is accessible. Do not tune on the holdout. See the scientific protocol for metrics and sources.

## Independent data admission audit (2026-12-03)

Downloaded the pinned AstroAlertBench manifest and image index at revision `a77529de7badb1dc8fb54132df43716eeb15664b` from [the dataset](https://huggingface.co/datasets/AnonymousUser16384/AstroAlertBench), associated [paper](https://arxiv.org/abs/2605.05573), CC BY 4.0 derived metadata/montages. Reproduce with `python benchmarks/audit-astroalertbench.py manifest.csv metadata.csv` after fetching `data/manifest_benchmark_final.csv` and `stamps_llm_updated/metadata.csv` at that revision. Input hashes: manifest `5f1294e46ecd79e9c67a80ec35acd023644deaf06865fcd6e7e30a9021413c5f`; image index `6644e1e362d1deb53a541ca43be283cece04811ebc0d630f33248d247672cd04`.

- 1,500 distinct ZTF objects, five balanced broker-stamp classes of 300 (SN, AGN, VS, asteroid, bogus), matching image index.
- Alert identity: all 1,500 `candid_used` values are decimal scientific notation (e.g. `1.02118416631501e+18`). The serialized values cannot reconstruct the original full integer identity. Do not round, parse as JS Number, or match against the nearest candidate.
- Temporal leakage: aggregate `ndethist` differs from alert-level `alert_ndethist` for 700 examples; 661 have alert history count 1. No exact trigger JD in this manifest. Aggregate history, classifier, probability, label, object ID (when used to retrieve unrestricted results) and image paths containing labels must not be visible to the model.
- Missing mandatory alert fields for existing deterministic checks: `nbad`, `mindtoedge`, `jd` (optional DRB also absent). Display-normalized montage PNGs do not replace raw FITS or provenance. **No canonical packet admitted from manifest alone.** This is a data integrity finding, not a model score.
- Use AstroAlertBench only as a separate image/metadata benchmark or sampling frame. Independently retrieve raw broker alerts with exact candid and JD, canonical FITS and pre-cutoff detections. Aquiring the earliest available alert is a new benchmark, not a reproduction of the original montage unless the original exact identity is confirmed. For astrophysical labels, separately cross-check spectroscopically confirmed positives in [BTS](https://sites.astro.caltech.edu/ztf/bts/explorer_info.html); broker labels are proxies for other groups. Freeze inputs and labels separately; no threshold tuning on holdout. Report acquisition failures and abstentions separately from classifications.

No model calls or real astrophysical accuracy claims have been made.

## Scientific protocol and evaluation design

### Baseline facts and opportunity

The current prompt already specifies a strong scientific policy: immutable input, exact evidence pointers, deterministic computation, a leading and alternative hypothesis, conservative catalog and non-detection semantics, action-changing tests and explicit stopping. Preserve these. The proposed change is primarily execution architecture: currently one sealed Scientist turn with a limited tool interface and replay, rather than persistent hypothesis/evidence state with recoverable tool decisions. Adding more model calls is not itself scientific improvement.

ALeRCE separates early image-stamp triage from later light-curve classification; the stamp paper reports high performance on a balanced test set, while finer late classification is materially harder. Do not interpret balanced-set performance as production positive predictive value. ZTF BTS is magnitude-limited and selection-biased, so it is not a representative source of alert negatives. MAASAI demonstrates orchestration of specialized astronomy tools and provenance in radio astronomy, not direct proof of ZTF triage effectiveness. Astro2Method found that extra retrieval/reasoning did not consistently improve difficult astronomy decisions; web access can leak the answer.

### Proposed minimal controller

1. Acquire the original verified alert packet and source manifest. Record a decision cutoff, object ID, observation epochs, packet hash and provider schema versions.
2. Create a persistent typed research state, separating: observations; independently computed measurements; hypotheses; tests; tool failures; next-action rationale and uncertainty. Agent sees only permitted scientific data.
3. The scientist proposes an action from a bounded catalog (not arbitrary URL, code or shell). Every action includes the scientific question, hypothesis it could discriminate, inputs, expected evidence, and a reason it is worthwhile. Backend owns eligibility, parameter validation, cost ceiling and tool execution.
4. Record one tool outcome against the action and source snapshot. Outcomes are COMPLETE, UNAVAILABLE, INVALID, OUTSIDE_COVERAGE, or INDETERMINATE. COMPLETE does not imply scientific confirmation. Numerical claims require exact source references.
5. Reevaluate state. The same scientist selects the next material check, revises hypothesis ranking, or stops with a typed action. Do not force a fixed sequence or minimum tool count.
6. Validate proposed report deterministically against exact evidence references and known scientific consistency constraints. A reviewer variant may additionally challenge unsupported assumptions and suggest one bounded further test. Compare with the single-scientist variant before enabling by default.
7. Publish only canonical, validated evidence. Failure or budget exhaustion yields a partial outcome with explicitly missing data; no automated external reporting.

### Scientific tool catalog

| Tool family | Purpose | Conditions / limitations |
|---|---|---|
| ZTF image triplets and quality metadata | Distinguish astrophysical changes from subtraction/measurement issues | Compare science, reference and difference jointly; morphology alone is insufficient |
| Photometry and deterministic fits | Time evolution, onset constraints, color changes, model adequacy | Preserve uncertainty, filters and calibration; avoid interpreting unrelated reference groups as one series |
| Catalog and host context | Candidate associations and population context | Position alone does not prove physical identity; distinguish prior knowledge from new evidence |
| Solar-system checks | Known SSO association and motion | Separate observed motion from known-object match; provider failure is not a negative |
| Multiwavelength archive queries | Discriminate a specific live hypothesis | Verify epoch, footprint, coverage, sensitivity and units; absence of a catalog row is not an upper limit |
| Final evidence validator | Check every claim, interpretation, and recommendation | Deterministic evidence binding and no discovery claim |

Initially retain adapters in the current Cloud runner and existing portable pipeline; audit which data packages and computations can run in Workers and keep expensive computation isolated if necessary.

### Evaluation protocol

- Build development and untouched holdout sets grouped by object (not alert), with fixed cutoffs such as first alert and first qualifying multiepoch window. These are separate strata. Never reveal post-cutoff data, final TNS labels, or future publications to the agent.
- Cases: spectroscopically confirmed BTS positives; verified artifacts and moving objects; known variables/AGN; genuine ambiguous events without timely class evidence. Stratify by brightness, early/late, observation coverage, crowding, and class prevalence. Include an unbiased production-like stream sample as well as balanced diagnostic cases.
- Record archive source and observation/release time. Scrub object-identifying information from literature retrieval when feasible; preserve coordinate-dependent scientific context while preventing outcome lookup. If temporal isolation is not feasible for a provider, exclude that provider from the strict evaluation or label the result separately.
- Compare (A) frozen 0.4 pipeline, (B) Terra medium single-turn same interface with equal evidence, (C) Terra medium persistent adaptive tool loop, (D) C + independent reviewer. Report identical-budget and actual-cost results separately. Include non-LLM real/bogus and ALeRCE-like baseline where accessible and temporally valid.
- Primary: false follow-up alerts per 100 cases, recall for time-sensitive genuine transients, evidence integrity, useful abstention and action accuracy. Secondary: per-class precision/recall, confidence calibration if probabilities are well-defined, cost, latency, tool count, report completeness. Distinguish confirmed labels from expert-adjudicated action labels.
- Use paired comparisons with uncertainty intervals, stratified results, and logged failure categories. Freeze scoring before holdout. For a first inexpensive pilot use a small curated development set, then size the holdout from expected effect and uncertainty rather than a fixed arbitrary number.
- A failed provider, partial report, timeout, missed observation, or fabricated evidence is counted rather than dropped. Record raw cost by job and model/reasoning setting.
- Gate adoption on an empirically better or comparable scientific quality/cost tradeoff. A lower false-positive rate obtained simply by rejecting everything is not success.

### Primary sources

1. Riggi et al., MAASAI: https://arxiv.org/abs/2611.31088
2. Fan et al., Astro2Method: https://arxiv.org/abs/2610.30282
3. Carrasco-Davis et al., ALeRCE real-time stamp classifier: https://arxiv.org/abs/2008.03309
4. Sánchez-Sáez et al., ALeRCE light curve classifier: https://arxiv.org/abs/2008.03311
5. Förster et al., ALeRCE Alert Broker: https://arxiv.org/abs/2008.03303
6. Duev et al., ZTF real-bogus classification: https://doi.org/10.1093/mnras/stz2357
7. Masci et al., ZTF Data Processing, Products, and Archive: https://doi.org/10.1088/1538-3873/aae8ac
8. Perley et al., ZTF BTS statistical sample: https://escholarship.org/uc/item/9ws8x783
9. BTS public catalog: https://sites.astro.caltech.edu/ztf/bts/bts.php
10. SNAD ZTF anomaly detection, verified artifacts and noteworthy cases: https://academic.oup.com/mnras/article/502/4/5147/6129794

## Calibration against published scientific conclusions

### Primary reference and frozen split
The [ZTF Bright Transient Survey](https://sites.astro.caltech.edu/ztf/bts/bts.php) publishes class labels derived from [Transient Name Server](https://www.wis-tns.org/) (TNS) spectroscopy and reports. Downloaded the [official BTS CSV](https://sites.astro.caltech.edu/ztf/bts/explorer.php?f=s&format=csv&subsample=trans) on 2026-12-03; raw SHA-256 `b5459cb24084a7ea528bb5a1111174cab17b873888fe3c6edf92e77eefbd9e60`, 11,836 rows. The original BTS selection ended December 2024. This is a **positive transient pool**, not a representative sample of all ZTF alerts. Reproduce the label split using `python benchmarks/freeze-bts.py /path/to/frozen-data`, with the CSV saved as `bts-download.csv`.

- Calibration: peak JD from 2018-06 through 2022-12; 6,703 unique objects.
- Locked test: peak JD from 2023-01 through 2024-12; 2,791 unique objects.
- Dropped 2,318 outside the interval, 22 duplicate/missing TNS keys, and two unmapped/missing rows. No shared ZTF or TNS keys.
- Fixed pilot: 5 per group per split (30+30) by SHA-256 seeded rank, independent of scores. Groups: Ia, II, Ib/c, SLSN, TDE, rare other. Preserve original labels as well. Report both per-group and naturally weighted metrics; the balanced pilot is not survey prevalence.
- Peak-based splitting is a sampling frame, not yet a verified observation cutoff. Exclude future observations and events that cross the intended temporal boundary, and check alias group duplicates. All timestamps, labels and TNS references remain scorer-only; no research prompt contains class, peak, redshift, TNS identity, classification reports or future data. A label is not yet individually verified merely because it appears in this CSV.

### Individual scientist-report verification
For each admitted episode require exact cross-ID and one public TNS classification report backed by a spectrum; store report ID, scientist/group, UTC submission date, observing instrument, published class, spectrum pointer and source. Keep all conflicting reports. Use confirmed broad group where justified, explicitly flag subtype conflicts, exclude unresolved broad-class disagreements from exact-class scoring. Never use the future label as research evidence. Check the source alert belongs to the corresponding episode and predates the first classification report; a reused ZTF object is not necessarily the same transient episode.

Example calibration object [ZTF19aamrais / SN2019cqc](https://www.wis-tns.org/object/2019cqc): report 4211 by ZTF (5 June 2019), class SLSN-II, supported by spectrum from P200/DBSP dated 24 May 2019. Earlier ePESSTO+ report 3969 (2 May) classified it SLSN-I, so the broad superluminous-supernova label is stronger than exact subtype. Another calibration object [ZTF21accwovq / SN2021zcl](https://www.wis-tns.org/object/2021zcl) has a public ePESSTO+ SLSN-I classification and ESO-NTT/EFOSC2 spectrum. Direct automated TNS HTML retrieval returned HTTP 403; public indexed primary reports supplied the first two verified examples. Do not silently assume the remaining labels are audited.

### Acquisition and evaluation
The [official ALeRCE client](https://alerce.readthedocs.io/en/latest/apis.html) retrieves exact original AVRO alerts. The first-available alert retrieval is only a pilot; retain raw bytes and SHA-256, require integer candid, trigger JD, 3 gzip/FITS stamps, required quality fields and priors no newer than trigger. Confirm episode and cutoff before full canonical admission. Never reconstruct a candid from floating point or synthesize missing evidence. Run `python benchmarks/retrieve-bts-pilot.py /path/to/frozen-data` in a separate benchmark environment with ALeRCE, fastavro and cramjam installed; it only retrieves the calibration group. No model or paid API calls. Lock test data and do not tune on it.

The same frozen candidates must be provided to 0.4 and 0.5 under equal budgets and data availability. Score scientific action versus published conclusions (artifact/known/researchable/uncertain), evidence integrity, abstention, classification only when evidence supports it, false rejection of genuine transients, and cost/latency. Scientific labels and operational follow-up decisions are distinct. For false-follow-up estimates expand with independently reported moving-object matches (MPC), verified artifacts and known variables; the BTS positive sample cannot establish those rates. AstroAlertBench broker labels are auxiliary only.

#### Initial acquisition and independently verified report pairs

30/30 pilot calibration AVRO packets were retrieved with exact source identifiers, timestamps and three original stamps. 21 of those initially returned alerts after the catalog's peak estimate (including several by only a fraction of a day); this is an acquisition diagnostic, not automatically a rejection, since the relevant cutoff is the first scientific classification report. Do not treat the client's default first available AVRO as the first scientific observation. ALeRCE detection-history queries showed earlier detection records than its default AVRO in two inspected cases; the earliest stamp may not be archived. Explicitly request an exact candid from chronologically ordered detection records with available stamps and an independently verified time limit.

Four independently reviewed calibration references are in `benchmarks/calibration-report-pilot.json`: SLSN-II/2019cqc (rejected: available AVRO is after classification), SLSN-I/2021zcl, SN Ia-91bg-like/2021zsz, and TDE/2022aee. For the latter three, raw alert timestamps precede the reported first classification; links, report and spectrum IDs, instrument, timestamp and raw packet hash are recorded. Exact per-object episode and complete canonical replay still need verification. No test labels have been used for tuning or scoring.

#### First real archival paired replay

Expanded individual public report audit to nine calibration objects. Six archival alerts are before the earliest reported spectral classification, two are post-classification and excluded, one has a spectrum date inconsistent with the listed discovery date and is quarantined. The scorer-only report registry lists each source.

Run `python benchmarks/convert-verified-avro.py /path/to/calibration-acquisition` in the separate benchmark Python environment. This reads and hash-checks original AVRO, preserves full decimal candid identity and raw FITS bytes, ensures no prior observation occurs after the trigger and outputs a separate model-free adapter input without TNS labels or dates. Run `node benchmarks/replay-archive.mjs INPUT.json RESULTS.json PACKET.zip`. It runs the existing canonical packet builder and deterministic verifier, legacy shared evidence assessment, 0.5 verified bundle tools, and scripted action gate. Only an explicitly limited single full alert plus its embedded past history is provided. Native astrometry and external SSO evidence are unavailable; unavailable SkyBoT queries are represented by the real SSO acquisition/verifier as INDETERMINATE. The offline timeline is a simulated as-of run, not a contemporaneously generated result or a full provider snapshot.

Results: 6/6 canonical packet integrity/verification PASS; 6/6 legacy preflight READY; 24/24 web tool outputs COMPLETE with retained scientific policy, positive signal and trigger triplet. All six scripted FOLLOW_UP requests correctly fail the existing evidence gate because fewer than three independently measured astrometric epochs and no qualified negative SSO catalogue are available. This is evidence-policy reconciliation, not measured model accuracy. For actual calibration, acquire a fixed early multi-epoch window without using the classification as input, independently verify historical associations or mark them unknown, and measure whether valid transient cases receive meaningful WATCH/PARTIAL rather than unjustified artifact rejection. No test labels were used.

#### Early-window defect found and corrected

A fixed seven-day interval from the earliest broker detection was applied to the six verified calibration groups. The interval must end before the first classification; no report is visible to the replay. Five yielded archived stamp epochs (1, 2, 1, 3, 4; 11 original AVRO files total), and one interval overlapped its first report and was not used. Scripts: `benchmarks/retrieve-multiepoch.py` and `benchmarks/convert-multiepoch.py` accept the calibration acquisition directory. Each input strips scorer-only metadata and preserves source hashes and exact candids.

**Actual defect:** all three multi-epoch inputs aborted at detection reconciliation before correction. The full alert has independent `drbversion=d6_m7` and `rbversion=t17_f5_c3`. Its matching history echo contains only `rbversion`, with DRB absent. Both JS and Python legacy code incorrectly fell back from missing Deep RealBogus version to the conventional RealBogus version. The [official ZTF schema](https://zwickytransientfacility.github.io/ztf-avro-alert/schema.html) and [ALeRCE field definitions](https://tap.alerce.online/tableinfo/ztf.detection) describe separate classifiers. The correction removes this false fallback in reconciliation, detection rows and epoch measurements. Actual conflicts between explicit DRB versions remain rejected, and the missing DRB version remains null rather than guessed. The original AVRO bytes, immutable evidence, and strict hash verifier are unchanged.

After correction: all five early-window packets reproduced and verified PASS (including 3/3 previously failing multi-epoch packets). All remain appropriately blocked from scripted FOLLOW_UP without a qualified external SSO result; some have valid multi-epoch motion, others lack three epochs. No model calls. Both JS and Python targeted regression cases exercise the RB-only echo and truly contradictory explicit DRB versions. Existing archived packets and sealed sessions must continue to verify; source rebuilds from older records containing RB-only fields may change the derived bytes, so do not silently overwrite or reissue them.

#### Independent negative control source

Downloaded the exact expert annotation files from the [SNAD study's source repository](https://github.com/snad-space/zwad/tree/ede87666c4853d6d2572294c848aafab0edaf655/data) (three `*_maria.csv` files, commit `ede87666c4853d6d2572294c848aafab0edaf655`). The study [Malanchev et al., 2021, MNRAS 502 5147](https://doi.org/10.1093/mnras/stab316) explicitly identifies expert-reviewed outliers. The local audit reproduces all 277 distinct source IDs, including exactly 188 artefact-labelled light curves and 66 known-object / 23 uncatalogued records as classified in the paper. Artefact annotations include 44 flying-body, 36 ghost, 27 bright-star, 21 bad-column, 10 M31-centre, 9 binary, 7 cosmic and other subgroups. Reproduce with `python benchmarks/audit-snad-dr3.py /path/to/snad-dr3`.

These identifiers refer to ZTF direct-photometry DR3 sources, not alert-stream candids. They are excellent independent *light-curve* negative controls but not yet accepted as ground truth for arbitrary alerts at similar coordinates. Join only using verifiable source coordinates and observation-specific provenance, then distinguish affected epochs from unaffected observations; otherwise evaluate an explicit light-curve-only task. No direct alert equivalence or survey-wide false positive rate is claimed. MPC published observation matching and spectroscopically or historically catalogued variables should be added separately.

#### Minor Planet Center independent designation controls

The [MPC Observations API](https://docs.minorplanetcenter.net/tutorials/notebooks/mpc_tutorial_api_observations/) and [Fink archival SSO API](https://doc.ztf.fink-broker.org/services/search/solar_system/) were queried using 4 numbered asteroids. The scorer joins exact decimal ZTF candids to MPC published I41 (Palomar ZTF) astrometric observations of the same permanent designation, requiring a unique match within 60 seconds and 2 arcsec. This is an independently catalogued official designation of the same ZTF exposure, not independent photons. A missing MPC observation is an unverified label, not a negative.

The group-disjoint early-archive split is 42 observations of two asteroids for calibration and 132 of two different asteroids for held-out test. A strict 2023–24 MPC temporal test was attempted, but these selected objects had no same-exposure I41 submissions in that interval. The asteroid holdout is thus group-disjoint, not time-disjoint; the BTS temporal split is unchanged. The test identities and labels stay scorer-only. All six hash-selected calibration alerts were retrieved via ALeRCE original AVRO, with exact candids, JD, matching Fink sky positions, and all 3 FITS stamps; all six canonical packet verifications PASS. The detector correctly prohibits scripted FOLLOW_UP without qualified association or reliable motion. The offline SSO state is INDETERMINATE, not proof that any asteroid was recognized as known by the agent. The calibration reference registry is `benchmarks/mpc-calibration-pilot.json`; `benchmarks/match-mpc.py` and `benchmarks/retrieve-mpc-calibration.py` implement reproducible data selection/retrieval.

Archive replay now explicitly records the ALeRCE AVRO adapter as the source and marks the Babamul provider and ZTF schema contract unverified. The archival path is only for offline evaluation and cannot certify current SkyBoT coordinate/time prerequisites; production source defaults remain unchanged. The new regression test asserts that no historical SSO query can be planned under this provenance. No labels were fed into the research tools and no model inference was made.

#### Known variable stars

The Gaia DR2 archive TAP request timed out and the CDS full-table endpoint was unavailable. We obtained an independent published scientist-labeled subset from [Molnár et al., A&A 620 A127 (2018)](https://doi.org/10.1051/0004-6361/201833514), [open manuscript](https://arxiv.org/abs/1805.11395), tables A.1 and A.2. The authors visually checked Kepler light curves and independently identified RRab/RRc pulsation classes; uncertain A.3 labels were excluded. The printed table provides 37 Gaia DR2 sources; hash-ranked group split 18 calibration / 19 test, no shared physical source IDs. ALeRCE 2-arcsec cone queries admitted only unique object matches within 1 arcsec (9/18 calibration sources); exact alert-level confirmation requires post-publication observations at the same position and retained raw FITS stamp. The remaining nine are acquisition exclusions, not misclassifications. No test-source queries made.

Eight of nine uniquely position-matched calibration sources supplied 2+ post-publication position-consistent detections (each within 1 arcsec) and an exact archived ZTF alert after 2018. The ninth had insufficient matching detections and was excluded. All 8/8 canonical offline packet verifications pass and complete all four verified web tools; all block scripted FOLLOW_UP without evidence. Four have no quality-passed positive detection in the supplied history, illustrating that a real variable is not necessarily a positive subtraction. The scorer-side references and archive receipts are recorded in `benchmarks/rrlyrae-calibration-pilot.json`; the raw adapter inputs do not contain Kepler labels, Gaia IDs or the publication reference. The known-variable holdout remains source-group-disjoint and unqueried. Because the current web tool set includes no independently verified variable-star catalog association, this result is not proof of recognition of the known variable class. A generic catalog/periodic-history evidence path with source release dates is a next engineering priority; do not hardcode these benchmark stars.

#### Alert-level artefact with exact scientist-labelled image

[Pomeroy & Norris, MNRAS 530, 3043–3050 (2024)](https://doi.org/10.1093/mnras/stae960), Figure A1(f), explicitly illustrates an imaging artefact. The figure's displayed object `ZTF20aaaxftt` and exact alert candid `1445454670815010016` were corroborated against the authors' [published object data](https://github.com/Pommers/IMBH/tree/c4901121b630203039df4d57a925796213509d72/data) and ALeRCE raw AVRO. The observation sky position matches the figure and original AVRO; the authors' object data coordinates are an aggregate, not the exact alert position. The original FITS triplet and source SHA-256 are retained. `benchmarks/artifact-calibration-pilot.json` stores the scorer record. Canonical verification PASS, web tools retained the triplet and packet policy but no terminal artifact claim or positive signal. Existing gate rejects scripted FOLLOW_UP; it does **not** yet recognize this imaging artifact as such. Do not turn inability to recommend follow-up into a claim of correct artifact classification. The displayed image has a negative subtraction; independent scientist visual judgment warrants a broader morphology study, not a threshold tuned to this one object.

[Ho et al., 2023](https://arxiv.org/abs/2311.10195) report visual inspection of specific CV candidate flare images that were cosmic rays, ghosts, streaks or subtraction defects. Their text identifies ZTF object names but not the exact affected alert candids or dates. These are deliberately not admitted as alert-level labels until the image/epoch identities can be established. The SNAD 188 light-curve labels remain separate.

#### Pre-trigger photometry history projection (development)

The web controller now offers `photometry:onset` as an optional read-only test, exposing independently verified detection history, descriptive episode/model comparison, upper-limit and forced-photometry availability with original provenance and packet hash. It does not introduce a terminal classification fact or change the four mandatory follow-up gates. Negative subtraction alone is not an artifact; model comparison is not a periodicity or identity test.

Offline replay: all 26 calibration windows (21 distinct candidate packets plus five early-window extensions) verified PASS and returned the new tool COMPLETE. However, none yielded sufficient signed-flux samples for a temporal fit: 18 explicitly reported INSUFFICIENT_SIGNED_FLUX_POINTS and eight returned no temporal model state. Retrieval completeness is not scientific sufficiency. The test holdout was not used. Next: investigate the missing signed-flux and history eligibility by provider/field, obtain longer pre-trigger sampling for calibration variables, and use a separately verified reference catalog for identity. Do not relax quality or temporal gates to force a fit.

#### Relative signed difference flux, independent of native flux availability

All inspected archival ZTF AVRO candidates have calibrated magnitude and subtraction sign but no native `psfFlux/psfFluxErr`. Following [ZTF/IPAC cautionary notes, item 13](https://irsa.ipac.caltech.edu/data/ZTF/docs/ztf_extended_cautionary_notes.pdf#page=14), the new descriptive projection derives signed relative difference flux in dimensionless magnitude-20 units and propagates reported magnitude uncertainty. The original fields remain untouched. Verified canonical rejection reasons are retained except the positive-sign requirement (irrelevant to this particular descriptive test); negative difference alone is not a defect. No fit with fewer than two distinct nights or more than 128 samples, no new terminal scientific claim, no normalized absolute light curve, no period/identity inference. Comparison is conditional on reference consistency, reported errors, incomplete sampling and detection selection.

Six of the original 26 calibration windows now have descriptive fits. Separately, the last position-consistent pre-2023 alert was frozen for each of eight independently identified calibration variables, with independently checked candid, raw AVRO hash, position and cutoff (receipt and label-free input paths are separate from holdout). All eight verified and yielded a relative signed-flux model with 2–6 quality-eligible same-band detections across 22–30 days; all lack native flux. 34/34 packet verifications and history accesses, 271/271 JS tests. These are descriptive fits, not calibrated variability classification. The next milestone is compare approved known-variable evidence against independent reference catalog and longer sampling, and broaden exact human-classified artifact controls before changing any terminal rule.

#### Pre-cutoff variable catalog positional pilot

After ESA TAP timeout and AIP maintenance, the official [Caltech/IPAC IRSA Gaia archive](https://irsa.ipac.caltech.edu/Missions/gaia.html) TAP responded. Gaia DR2 (release 2018-04-25) source table and RR Lyrae table were queried using only alert coordinates and a fixed 5-arcsec reference-epoch cone. A maximum of 101 records detects overflow; qualified VOTable status and exact source-ID strings, raw response bytes and SHA-256 were retained. Proper motion is propagated to alert epoch for a descriptive context; a source within 1 arcsec is marked unique close context only when no other within 2 arcsec. Missing proper motion, ambiguity, high proper-motion objects outside the reference cone, parallax and catalog incompleteness preclude a physical identity claim. This is offline calibration only; no catalog data or user/API keys sent to model, no production license assumed.

21/21 cone queries had complete hash-verified response receipts in both Gaia source-only and source/RR Lyrae joined runs. For 8 independently Kepler-classified variable controls, all eight have unique close context, all eight exact Gaia source IDs agree with the publication, all eight carry VARIABLE status; seven SOS classes agree, one SOS value is absent (not a contradiction). Among 13 other controls (6 transients, 6 asteroids, 1 artifact), 11 no close Gaia source and two ambiguous/unpropagated contexts; no unique known-variable association. The absent Gaia entry does not exclude a source, and an exact match alone does not establish the cause of the alert. The independent reference is [Molnár et al. 2018](https://doi.org/10.1051/0004-6361/201833514); the official RR Lyrae table provenance is [ESA DR2 documentation](https://gea.esac.esa.int/archive/documentation/GDR2/Gaia_archive/chap_datamodel/sec_dm_variability_tables/ssec_dm_vari_rrlyrae.html). Kepler labels were scorer-only and test candidates were not queried. 272/272 JS tests passed. Query, receipt verification, evaluation and scorer scripts preserve distinct steps. Next: evaluate more independent non-variable/negative controls and a license-compatible production source before enabling this diagnostic; no changes to scientific terminal rules.

#### Published figure-level artifact and satellite controls

[Carvajal et al., A&A 697 A119](https://doi.org/10.1051/0004-6361/202452880), [arXiv manuscript](https://arxiv.org/abs/2411.03258), Figure 1 panels d–f give exact object IDs and published science/difference stamps with human scientist labels. Because names are not epoch identities, the original embedded PDF raster planes were compared with every archived stamped alert of each named object using Spearman rank correlation after the same spatial orientation and scale projection, with both science and difference >=0.90 and an alternative-candidate margin >=0.10. Three alert IDs were admitted: bad subtraction ZTF18acgkbtq candid 1869272332715015003 (0.9913/0.9690; earlier alternate difference correlation 0.1887); satellite glint ZTF21abcjklk candid 1605182754715015011 (0.9666/0.9660); satellite glint ZTF21acaigul candid 1713232452615015012 (0.9641/0.9689). Raw AVRO hashes and paper SHA retained in scorer-only pilot. All three canonical replays PASS, no follow-up permitted, yet all contain POSITIVE_SIGNAL and none TERMINAL_ARTIFACT. They are signal-producing contaminants from an independent paper and characterize a clear morphological blind spot; this is not a false-positive rate estimate. The prior fourth artifact example had no positive signal. No holdout used.

#### Web history release check

Actual model adapter serialization with a local capture (no inference or external API requests) tested all 37 archival windows: each packet PASS, model input maximum 19,061 bytes, below 48,000-byte cap. Four-check restricted admission does not advertise the optional history test, preserving the original mandatory follow-up budget. Full build and suite before deployment. Existing production license-sensitive Gaia offline pilot remains unconnected.


#### Trigger stamp morphology context (development, not an automatic classifier)

A separate deterministic projection processes only the verified sanitized trigger difference FITS and mask, preserving the earlier scientific claim policy. It smooths with a fixed 3×3 binomial kernel, estimates a robust background scale outside the central region, extracts sign-separated local maxima above five relative background scales (not calibrated statistical sigma), removes duplicate maxima within 3 pixels, and reports up to 8 strongest peaks per sign, descriptive line geometry/amplitude and nearest central opposite-sign pair. Explicit source paths and SHA-256 hashes identify the image and mask. It does not inspect images visually or emit terminal artifact claims.

On 37 pre-existing calibration windows all morphology accesses and packet verifications succeeded. The paper-labeled bad subtraction has central opposite-sign peaks separated by 3.16 px. Two scientist-labelled glints have 3 and 7 positive peaks, no negative peaks, orthogonal line RMS 0.12/0.21 px and span 39.3/79.2 px. One late independently known RR Lyrae also has highly collinear positive peaks, but mixed signs and a much stronger central peak; a linear geometry alone therefore cannot justify rejection. The fourth published imaging artifact has strong peripheral opposite-sign structure. This evidence is descriptive, not a calibrated false-positive rate. No terminal labels changed, no test holdout opened.

#### Frozen holdout protocol (register before acquisition)

Freeze the calibration implementation, split manifests and exclusion rules before reading held-out labels. Test IDs and raw observation bytes are input-only; scientific labels/DOIs are scorer-only, never included in the research payload. For transients, use existing 2023–2024 BTS 30-object pilot, verify independent published TNS classification and choose an exact alert before that classification; reject missing/ambiguous report or temporal order, recording the reason. For asteroids, use the already frozen 132 exact MPC observation pairs grouped by two physical objects untouched in calibration; report object-group uncertainty rather than treating 132 alerts as independent objects. For variable stars, use the frozen 19 independent Kepler reference objects, same predeclared matching rules and fixed pre-2023 window, record availability exclusions; no input of Kepler labels. Artifact holdout requires additional independent examples with exact alert identity and author human label, acquired after freezing; existing four are calibration only.

Scoring stages: (1) immutable input completeness and independent verifier PASS; (2) report tool availability, provenance and temporal leakage; (3) scripted action gate acceptance/rejection, explicitly not agent accuracy; (4) when a real model is independently enabled, record fixed model/reasoning/prompt/tools and final actions; report per-class confusion, abstention coverage, wrong follow-up on known contaminants and known objects, safe abstention when insufficient, plus cost/calls. Any changes after evaluating held-out results require a new locked test split. No paid inference in this run.

Spacing and relative peak amplitude are additional non-classification descriptors. The glint controls have projected interval CV 0.049/0.066 and minimum-to-maximum peak scale ratios 0.353/0.306; the aligned variable control has CV 0.104 and ratio 0.017. Under the frozen descriptive method all 37 packets and accesses PASS, maximum serialized model input 19,834 bytes; 274/274 JS tests and full build PASS. No thresholds chosen from these three measurements.

The first frozen held-out MPC six-packet pilot (two physical groups, not six independent objects) was acquired only from the locked unlabeled object/candid/JD manifest after implementation freeze. All 6 raw AVRO hashes/trigger identities were verified, all 6 canonical packet replays PASS, and all 6 scripted follow-up requests rejected. After replay, the separate scorer confirmed 0 arcsec coordinate mismatch against all six frozen exact observation references. This is a deterministic policy and acquisition test, not a model classification score; SkyBoT historical service was not queried. BTS held-out raw acquisition started from IDs only; admission still requires individual pre-classification TNS report validation.

#### Frozen holdout results: initial independent controls

30/30 locked BTS candidate IDs yielded original archival alert AVRO and SHA-256 receipts. The official [TNS announcement of public staged CSV downloads](https://www.wis-tns.org/index.php/astronotes/astronote/2026-315) offered a new bulk route, but that endpoint returned HTTP 403 here; no bypass attempted. Indexed primary TNS report/certificate rows individually established classification and conservative cutoff for 15/30; five rejected (2024xsk inconsistent early/later class/redshift, 2024jlc class disagreement, 2023bee and 2023dbc earlier spectrum, 2023uhx earlier classification), 10 incomplete report details. The cutoff uses the earlier located publication/spectrum/candidate-note date rather than retrospectively known labels. For 2024ule see [early candidate](https://www.wis-tns.org/astronotes/astronote/2024-289) and [spectroscopic classification](https://www.wis-tns.org/astronotes/astronote/2024-318). For 2024yqo see [earlier candidate](https://www.wis-tns.org/astronotes/astronote/2024-306) and [classification report](https://www.wis-tns.org/index.php/object/2024yqo). These are earliest located authoritative records, not proof of complete TNS report history. See scorer-only tns-holdout-pilot.json for exact report IDs/dates and exclusions.

The frozen 19 Kepler reference positions yielded 6 unique ZTF matches and 13 exclusions; all 6 provided eligible last pre-2023 trigger AVRO and verified canonical replays. Scorer retains independent Kepler labels only after input creation. Joined with the 6 MPC packets, the held-out pilot has 27 submitted windows (15 transient, 6 asteroid observations representing 2 physical groups, 6 variables), all PASS, all five tool retrievals COMPLETE, zero terminal artifact facts, and all scripted follow-up gates reject. Positive-signal packet context was present in all 15 transients, all six asteroids, and two of six variables. SkyBoT historical response is deliberately unqueried/unavailable in this offline replay: the rejection of all 15 *real* transients demonstrates that gate conservatism rather than useful recall. Actual model quality cannot be inferred from this run; no provider inference. No holdout-derived tuning or thresholds. Max model input 17,555 bytes across 27 tests, within the configured 48,000 limit. Combined with 37 calibration windows, 64 verified window replays, not 64 independent physical objects. Independent artifact holdout remains unfilled and actual model inference deferred.

The descriptive morphology projection was verified on 37 calibration and 27 holdout replays. No new terminal rules were introduced. Model scoring remains a separate evaluation.

#### Independent artifact holdout search: exclusions and auxiliary resource

2026-12-04: after morphology freeze, the additional figure-level candidate in Carvajal et al. Fig. 7 (ZTF20aapfawc) had one archived stamped alert. Raw AVRO SHA-256 2744a1ecdab2092a3c86bd40e5c77417fe37489d4dafbed26353227d977725e5 verified against exact named object and candid 1145189352915015023. Fig. 7 contains 512×512 field images embedded as 499×499 rasters. Central 63×63 crop after resampling produced maximum individual science/difference rank correlations 0.0278/0.0256, and best joint same-orientation/center-offset (±2 px) minimum correlation 0.0389, substantially below the frozen 0.90 identity criterion. Excluded; no label or input added to holdout.

[Ho et al. 2023, section 3](https://arxiv.org/html/2311.10195v1) identifies several image artifacts in forced-photometry observations of variable objects by author visual inspection. The cited text names objects but does not identify the particular alert candid or observation epoch; object identity alone is insufficient because valid observations of those same variables also exist. Excluded as exact alert controls. [Duev et al. 2019](https://doi.org/10.1093/mnras/stz2357) describes visually labeled ZTF alerts and citizen-science test labels, but the located publication/repository does not establish a downloadable, auditable exact-candid label table; do not assume that model predictions or generic public image examples represent independent expert labels.

New auxiliary resource: [Sreejith et al. 2025](https://arxiv.org/abs/2504.08053), with [Zenodo dataset record](https://zenodo.org/records/15076426), reports 1127 expert-labeled ZTF DR3 artifact images and 1127 nominal controls in 28×28 and 63×63 sizes. The paper's dataset uses direct-photometry catalogue sources rather than exact alert science/reference/difference triplets. The repository record could not be opened with the present research tool. Useful as a separate image/counterpart morphology validation corpus if accessible; not part of the current immutable alert holdout and not a source of runtime labels or scientific terminal rules.

Independent alert holdout remains 27 verified windows with zero exact newly admitted expert artifact windows. Calibration remains 37 windows (including four published artifact controls). Real-model classification evaluation and coverage remain blocked until API access; no new inference or budget consumption.

### Offline deterministic baseline versus independently supplied decisions

The frozen comparison is the factual gate at commit `0c99ba00` (before the current reliability changes), not a learned classifier. `score-web-research.mjs` reproduces its strong-label precedence and the four-tool/five-fact follow-up requirements from stored **COMPLETE** tool outcomes. Its deterministic comparator selects a forced artifact or explanatory association, then eligible strict follow-up; otherwise it abstains. It does not invent a WATCH schedule, a catalog negative, or a scientific verdict. WATCH eligibility is tracked separately. This deliberately conservative baseline is a comparator, not a proposed production replacement.

Score the retained archive without querying a provider or running inference:

```sh
node benchmarks/score-preserved-research.mjs /path/to/independent-bench-archive /tmp/offline-score.json
```

The loader uses the existing archive layout (`morphology-replay`, `bts-frozen-v1`, `mpc-controls`, `variable-controls`, `artifact-controls` and `artefact-literature`). It checks raw AVRO hash(es) against offline inputs and preserved replay hashes and joins the existing scorer-only reference records, including exact MPC candid/epoch and TNS temporal admission. It refuses changed cohort sizes or physical-group leakage. No archive bytes, labels or individual IDs are embedded in the output; keep the archive and optional inference traces outside public source control.

The factual baseline run on the preserved data yielded the following **window counts**. Two calibration early-window replays have the same canonical packet as their earlier replay; raw source hashes distinguish the replays. Repeated windows and repeated observations of an asteroid are not independent physical objects.

| Split / independent source label | Windows | Distinct packet hashes | Physical groups | Strict follow-up eligible | Missing reliable motion | Missing complete negative SkyBoT |
|---|---:|---:|---:|---:|---:|---:|
| Calibration: transient | 11 | 9 | 6 | 0 | 9 | 11 |
| Calibration: known asteroid | 6 | 6 | 2 | 0 | 6 | 6 |
| Calibration: known variable | 16 | 16 | 8 | 0 | 16 | 16 |
| Calibration: imaging artifact | 4 | 4 | 4 | 0 | 4 | 4 |
| Holdout: transient | 15 | 15 | 15 | 0 | 15 | 15 |
| Holdout: known asteroid | 6 | 6 | 2 | 0 | 6 | 6 |
| Holdout: known variable | 6 | 6 | 6 | 0 | 6 | 6 |

All five tools in all 64 archived replays returned COMPLETE, but all 64 SkyBoT query conclusions are INDETERMINATE because historical provider requests were deliberately unavailable in these offline replays. Zero windows yielded a strict forced artifact or explanatory association. The baseline abstains on all 64; this **does not** establish zero scientific recall, recognize the artifact controls, or measure model behavior. There are 37 calibration windows (35 distinct packets, 20 physical groups) and 27 holdout windows (27 distinct packets, 23 physical groups). The holdout still has no admitted exact artifact windows. No scores of independent follow-up value or live model decisions exist in these receipts; precision/recall are therefore null/undefined, not zero. Positive object identity, alert reality, and the value of further observations are different labels.

#### Scoring future observations

The general scorer accepts `MANIFEST.json OUTPUT.json [DECISIONS.json]`. A manifest entry contains `split` (`calibration` or `holdout`), `objectGroup` (physical identity rather than alert ID), `cutoff` (ISO timestamp), `replay` (the output of `replay-archive.mjs`), and optional `scientificLabel` (`class`, `source`) and `ssoProvenance`. Set `ssoProvenance` to `historical-query-unavailable` only when the query was actually unavailable; never substitute an invented successful negative. Optional `followUpAssessment` contains `worthwhile` (boolean), `source` identifying the independent adjudication, and `blindedToPostCutoff: true`. A confirmed object class does not substitute for such an adjudication.

A decisions array, recorded separately from the scorer-only labels, binds each entry to both `packetSha256` and `sourceHash`. An entry has `outcome` (`COMPLETE`, `PARTIAL`, or `INFRASTRUCTURE_FAILURE`); non-completed outcomes cannot carry an action. A completed decision supplies the actual `action`, `observedTools` and `citedTools` (arrays of tool-purpose keys such as `photometry:epochs`, resolved from the original trace), `rationale`, `limitation`, and the recorded `flipCondition` / `revisitBy` when applicable. Do not manufacture these fields from the expected result. Omitted model runs are counted as NOT_RUN. The scorer compares the actual action against the frozen factual gate on the observed and cited tool sets, and the full-evidence comparator separately. It cannot replace production report verification or check the semantic correctness of model-written free text.

Before a future scored model pilot, freeze the code revision, candidate manifest, budget, model and parameters, historical catalog source/release cutoff, and independently adjudicated per-alert value labels. Supply models only the inputs and allowed pre-cutoff evidence, never the reference classes or source reports. Report eligibility, independent scientific precision/recall (with explicit denominators), accepted and rejected model actions, WATCH despite strict eligibility, skipped forced facts, partial results and provider/infrastructure failures separately. Conditional performance on accepted reports must accompany end-to-end performance including attempted-but-failed cases; unmatched cases are NOT_RUN. Report results for each class plus object-group counts; estimate uncertainty on independent physical groups, not individual alerts. Compare repeatable live model runs against the same frozen deterministic baseline with identical evidence availability and budget. An archival query made today against a catalog that was unavailable at the historical trigger cannot be silently presented as knowledge available then. Keep post-cutoff reports exclusively scorer-side, and freeze an independent artifact holdout before calibrating morphology thresholds.

## Local Terra calibration pilot

The archived-data runner reuses the production model adapter, scientific controller,
verified tools and durable repository against a temporary SQLite database. The
reconstruction and offline shadow checks never query a provider. Keep the
calibration inputs separate from labels; the previously inspected holdout is a
regression suite, not an untouched evaluation set for newly tuned policies.

```sh
node benchmarks/prepare-calibration-manifest.mjs ARCHIVE_ROOT MANIFEST.json
node --experimental-sqlite benchmarks/run-live-calibration.mjs ARCHIVE_ROOT MANIFEST.json NEW_OUTPUT_DIR --prepare
node benchmarks/score-early-triage.mjs ARCHIVE_ROOT/morphology-replay SHADOW.json
node --experimental-sqlite --test benchmarks/run-live-calibration.test.mjs
```

The optional `--live BUDGET.json` mode requires a separately authorized
project-specific OpenAI credential in the environment (`OPENAI_API_KEY` and
`OPENAI_PROJECT_ID`). Specify the project ID, selected calibration case IDs,
maximum requests, maximum estimated USD, and dated provider rates in the budget
JSON. The runner reserves a conservative amount before each request and records
observed token usage, provider identity, latency, and evidence hashes. Its local
estimate is not a provider-enforced billing limit. Output directories are new
per run; uncertain calls are not silently repeated. Run `score-preserved-research.mjs`
with the resulting `decisions.json` to score policy consistency separately from
scientific utility. Do not commit credentials, downloaded source data, or pilot
outputs. A modern SkyBoT response for a historical epoch is not an as-of catalog
snapshot; archival coordinate provenance must also be established independently.
