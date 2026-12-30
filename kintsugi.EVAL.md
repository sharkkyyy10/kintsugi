# Kintsugi — evaluation

Two benchmarks decide every phase: the **doc benchmark** (docs versus code, P1–P4) and the **model benchmark** (AI answers versus code, P10–P17). Both use the code as the answer key, and no model judges anything. Part 3 states the mathematics as measurable claims (P18).

## Part 1 — Doc benchmark

The doc benchmark decides P1–P4. It runs on real open-source repositories pinned to exact commits, so a fresh machine reproduces the same numbers.

## Corpus

- `bench/corpus.txt`: 18 repositories (JavaScript/TypeScript, Python, Go), chosen because their docs state defaults, limits and versions.
- `bench/corpus.lock`: the commit each one is pinned to.
- `bench/corpus-extended.txt`: 24 more, appended in P2.
- Clones live in `../corpus`, outside the repository: `bash bench/fetch-corpus.sh ../corpus`.

## Measurements (`node bench/run.mjs ../corpus --max-commits 400`)

| Metric | Definition |
|---|---|
| Flags | Errors and warnings at HEAD (info is not counted) |
| Precision | Labelled true flags ÷ labelled flags, from `bench/labels.json` |
| Coverage | Checked sentences ÷ sentences containing a figure, enum value or runtime version |
| Raw-number baseline | Doc figures with no identical literal anywhere in code or config (what number auditors flag) |
| Mutation recall | For each code/config value that is the sole support of at least one doc sentence (up to 40 per repo), change it, re-run, and count the dependent sentences that get flagged. Compared with the raw-number baseline on the same mutations |
| Collateral flags | New flags on sentences that did not depend on the mutated value |
| Doc repairs | Commits that change only prose and change only the figures of a sentence (same text otherwise). Whether Kintsugi flagged the sentence before the fix, and how many days earlier |
| Truth half-life | Kaplan–Meier over all prose claims in history: birth when first seen true; death when it turns false with its own figures unchanged; censored when edited, deleted, or still true at HEAD. Pooled across repositories, with a Greenwood 95% band at one year |
| Competing risks | Aalen–Johansen cumulative incidence with "edited or removed" as a competing event to "drifted", and losing the binding as plain censoring. Reported at 90, 365 and 730 days beside naive 1 − KM. Part of the `--exact` gate |
| P(wrong) | Exact posterior that a flagged claim is the wrong source, from log-odds competence weights (`core/reliability.mjs`) |

## Labelling protocol (P2 and later)

For every error or warning without a label, the labeller (the agent; the owner may spot-check):

1. opens the flagged file at the line, at the pinned commit;
2. opens every source the message cites;
3. labels **tp** if the sentence states something that is false for that commit's code and config, as a reader would understand it. Otherwise **fp**: the sentence is about a different quantity, a conditional, an example, history, or a correct derived value;
4. writes `"path:line:code": "tp" | "fp"` under the repository's name in `bench/labels.json`;
5. for each **fp**, adds a test in `tests/precision.test.mjs` with the smallest text that reproduces it, fixes the rule, and keeps every earlier test passing.

Never delete a label. If a rule change makes a labelled flag disappear, the label stays and simply stops counting.

## Gates

```bash
node bench/compare.mjs bench/results/results.json --exact                       # P1: reproduce the seed
node bench/compare.mjs bench/results/results.json --min-labeled 30 --min-precision 0.9 --min-mutation-recall 0.9   # P2
node bench/compare.mjs bench/results/results.json --min-labeled 40 --min-precision 0.9 --min-checkable <C> --min-mutations 40 --min-mutation-recall 0.9   # P3
```

`<C>` is `max(0.06, 2 × coverage recorded at the end of P2)`, written into this file at the end of P2.

P3 coverage floor C = max(0.06, 2 × 0.0550) = 0.110 (P2 ended at 4,420 / 80,345 quantitative sentences and table rows checked, 5.50%). Since P2, option-table rows count in the denominator as well as the numerator; the seed counted them only in the numerator.

## Seed baseline (measured before this plan was written)

| | |
|---|---|
| Repositories | 18 |
| Errors/warnings | 3 (3 tp, 0 fp) |
| Raw-number baseline alarms | 113 |
| Coverage | 40 / 1,604 = 2.5% |
| Mutations | 6, recall 100% (baseline 0%), 1 collateral |
| Doc-only numeric fixes | 16 (4 bound, 2 flagged beforehand: 76 and 204 days early) |
| Truth half-life | 97 claims, 3 deaths, median not reached in 3,614 days, S(365) = 0.98 |
| Competing risks | 62 edited before drifting, 3 drifted; drift incidence 1.32% (1 y), 5.03% (2 y); naive 1.96%, 9.80% |

The three true positives:

- httpx `README.md:104` and `docs/index.md:148`: "HTTPX requires Python 3.9+", while `pyproject.toml` says `requires-python = ">=3.10"`.
- gunicorn `docs/content/install.md:3`: "Gunicorn requires Python 3.12 or newer", while `pyproject.toml` says `>=3.10`.

## Part 2 — Model benchmark (`bench/models.mjs`)

| Metric | Definition |
|---|---|
| Questions | Generated from each corpus repository: quantities with exactly one public code/config definition and a clear name. The prompt names the identifier and asks for the value with its unit |
| Raw accuracy | The answer states the true value in any unit, and no contradicting `=` figure. Graded by unit-aware matching, independent of Kintsugi's binding; struck text is ignored |
| Healed accuracy | The same grading applied to the answer after `mend` (offline) or after the proxy (P11) |
| Heal rate | Wrong answers that became correct ÷ wrong answers |
| Anatomy | Fossil / confusion / fabrication counts. Checked against the cited history on 30 seams in P10 (agreement ≥ 0.90) |
| Effective date | Per model and repository: `from`, `to`, explained ÷ considered. `predicts` / `cutoffPredicts`: accuracy of "wrong iff the fact changed after this date" |
| Phantoms, debt | Invented names ranked across models; quantities where models are wrong and agree on the wrong value |
| Tokens | Prompt and completion tokens reported by the endpoint; injected tokens reported by the proxy |

## Kill tests (each ends in pass or a published negative result)

| Kill test | Phase | Pass condition | Seed preview |
|---|---|---|---|
| Crack anatomy is right | P10 | agreement ≥ 0.90 on 30 labelled seams | scripted models: 2 fossils, 1 fabrication, all correct |
| Healing helps on real models | P11 | healed ≥ raw on every tested repository; p50 overhead < 50 ms | mock upstreams: splice removes the snowball |
| Knowledge date beats published cutoff | P12 | ≥ 2/3 of qualifying (model, repository) pairs | scripted stale model: measured date ≥ cutoff accuracy |
| World-speed memory | P13 | fewest stale facts at 5%, 10% and 20% budgets | 10%: 209 stale (world) vs 237 (decay) vs 237 (TTL) over 4,798 lookups |
| Reverse repair | P14 | ≥ 5 candidates at precision ≥ 0.8 | 0 candidates on 18 repositories |
| The odds are honest | P18 | |mean P(wrong) − precision| ≤ 0.10 on ≥ 40 labelled flags, after refitting competences | 3 labelled flags at HEAD, all true: P(wrong) 0.98 (gunicorn) and 0.67, 0.67 (httpx, where README and docs repeat one figure and count as two independent witnesses). Mean 0.77 vs precision 1.00, so under-confident on correlated copies. P18 may fix this by counting identical claims from one project once (a tested rule), never by tuning to pass |
| Splicing arrests snowballing | P18 | ρ > 0 with p₀, p₁ intervals disjoint, and arrest > 0 with p_H's interval below p₁'s | synthetic: planted ρ 0.47 recovered within 0.04, arrest within 0.08 |

## Part 3 — The mathematics, as measurable claims (P18)

Every closed form is tested against an independent brute-force answer in `tests/math.test.mjs`. Exact numbers below were measured on the pinned corpus. A fresh clone must reproduce them (`--exact`).

| Claim | Method | Check | Seed result |
|---|---|---|---|
| P(wrong) is the exact Bayes posterior | Log-odds weights; posterior over elementary cells; MAP = maximum-weight stab | 300 random instances vs enumeration of hypotheses | max error < 1e-9 |
| Naive survival double-counts maintenance | Aalen–Johansen vs 1 − KM | `compare.mjs --exact` rows; AJ ≤ naive, CIFs + S = 1 (tested) | 2-year rot 5.0% vs 9.8% |
| Posterior re-checks are optimal and best | Beta-binomial P(stale), greedy top-B | `memory.mjs --budget b --exact`, b ∈ {0.05, 0.1, 0.2} | stale served 259 / 191 / 108 (posterior) vs 269 / 209 / 123 (world) vs 284 / 237 / 156 (decay, TTL); Brier 0.0618 vs 0.0708 base rate |
| Rules are decided, not guessed | Dimension types, interval arithmetic, Moore's theorem, bisection | unit tests incl. the dependency problem and the tangent case | 0 of 18 repositories state arithmetic rules in docs, so they ship as `.kintsugi/rules.md` |
| The knowledge date has an error bar | Profile likelihood, support at ℓ_max − 1.92 | synthetic snapshots | contains the truth; widens with noise |
| Snowballing is a number | Galton–Watson ρ = p₁ − p₀; arrest | simulation; live proxy stats; `bench/models.mjs` probe | real models: P18 |

Memory-replay protocol: per repository, 400 random (fact, t₀, t₁) lookups from Chronofold's value history (seed 7). Every policy gets the same budget B = round(budget × lookups). The posterior policy may only use history before each t₀ plus the count of commits touching the fact's file in (t₀, t₁]. The oracle re-checks exactly the stale ones.

## Out-of-sample precision (P2)

The rules were changed only after a batch had been measured with the rules frozen. Each row is the first measurement on repositories the rules had never seen; flags were labelled by reading the cited files at the pinned commit.

| Batch | Repositories | Loud flags | True | Precision at first sight |
|---|---|---|---|---|
| Seed rules on the extended list | 24 | 358 | about 10 | about 3% |
| Library batch 2 (curated) | 24 | 48 | 3 | 6% |
| Library batch 3 (curated) | 198 | 54 | 13 | 24% |
| Random GitHub sample (`bench/heldout.lock`) | 346 | 38 | about 19 | about 50% |
| Library batch 5 (GitHub topic search) | 102 | 8 | 5 | 62.5% |

Seed rules generalise poorly: most loud flags on unseen code were a word in a sentence meeting a constant of the same name elsewhere. The fix was structural (a loud flag needs the setting by name, stated plainly with one figure, and one value for that name in the project), not one rule per sentence. The corpus precision below is in-sample; the last row is the best estimate of precision on new repositories.

## Recorded after each phase

_(The agent appends one line per phase: date, phase, totals, gate command and result.)_
- 2026-12-21 · P2 · 547 repositories (18 seed, 24 extended, 505 libraries), 35 labelled flags, 35 true, precision 1.00 (in-sample; out-of-sample table above), coverage 5.50%, 361 mutations, recall 0.994 (0.358 as errors or warnings), 97 tests · `compare.mjs --min-labeled 30 --min-precision 0.9 --min-mutation-recall 0.9` passed
- 2026-12-29 · P3 · gate FAILED on coverage (second run, after one diagnosis and one fix): 546 repositories, 41 labelled flags (40 true, 1 false), precision 0.976, coverage 8,137 / 83,325 = 9.8% against the floor C = 11.0%, 399 mutations, recall 0.994 (0.383 as errors or warnings), 122 tests · `compare.mjs --min-labeled 40 --min-precision 0.9 --min-checkable 0.110 --min-mutations 40 --min-mutation-recall 0.9` exit 1. Levers in: documented defaults (JSDoc, docstrings), declared defaults (schema, Go tags, pydantic, argparse, one-line default objects), option lists, names the docs use, plain identifiers, units from names. Diagnosis: most of the denominator is figures that are not settings (counts, sizes of examples, narrative, non-English prose); binding them would raise coverage by guessing. Stopped here as the prompt requires.
- 2026-12-29 · P5 · VS Code package (351 files) and Obsidian zip built; both content checks print 3; owner checks pending · `build-clients.mjs` passed
- 2026-12-29 · P6 · live at https://kintsugi.shantpaulchanditala.workers.dev; deploy smoke tests pass (home, /healthz, SPA fallback, /core/index.mjs, /app.mjs, /data/bench.json, badge); worker answers first (security headers live); `e2e-live.mjs` prints ok · `deploy.sh` exit 0
- 2026-12-29 · P13 · kill test PASSED: 5,175 replayed lookups on the 18 seed repositories (the engine now reads more defaults than the seed, so the recorded run was re-baselined); stale facts served at 5 / 10 / 20% budgets: world 310 / 244 / 151, decay 315 / 248 / 164, TTL 315 / 248 / 164 (1.6%, 1.6%, 7.9% fewer); oracle floor 207 / 90 / 16; posterior policy 330 / 269 / 177, which lost to world-speed memory at every budget (predicted 527 stale, observed 420; Brier 0.0791) · `memory.mjs --budget b --exact` reproduced at all three budgets
- 2026-12-29 · P4 · truth half-life on 546 repositories (up to 2,000 commits each): 8,028 claims, 217 deaths, median not reached within 5,424 days, S(365) = 96.9% (Greenwood 95% band 96.4–97.4%); competing risks: 2,822 edited first, drift incidence 2.6% at 1 year and 3.6% at 2 years against 3.1% and 4.9% naive; site section renders (unit test of the SVG path, browser test) · `npm test` passed
- 2026-12-29 · P7 · published: https://github.com/sharkkyyy10/kintsugi (public, sharkkyyy10 only); release v1.0.0 with the VS Code .vsix, Obsidian zip and browser zip; tag v1; ci green on Node 20, 22 and 24 plus self-check; badge "no cracks"; site redeployed, `e2e-live.mjs` ok · release workflow passed
- 2026-12-29 · P14 · kill test NEGATIVE: `kintsugi regressions --max 5000` on the 42-repository extended corpus found 0 candidates (no long-stable value changed silently while the docs kept the old one), so precision cannot be measured; the command now needs `--experimental` (tested) and the README says it is unproven · `npm test` passed
- 2026-12-29 · P10 · 3 local models (m1: 8B, m2: 7B, m3: 9B, asked without its thinking phase), 189 questions each from 42 repositories, graded against the code: raw accuracy 12.2% / 23.8% / 22.2%, healed 22.2% / 40.2% / 48.7%; anatomy (fossils / confusions / fabrications) 0/8/12, 0/14/19, 0/19/34; anatomy agreement on 30 seams (seed 7): 27/30 by the literal rule ("another quantity has this value now"), 30/30 by a maintainer's reading (the 3 disagreements are coincidences: a sampling rate of 1.0 against a close code of 1, an unrelated parser step of 1000) · `models.mjs` gate passed. Limitation found: when a code value has no unit (moleculer `heartbeatTimeout: 30`), the question's answer key uses the engine's chosen scale, which can be wrong; numbers above are as measured with that key.
- 2026-12-29 · P12 · kill test NEGATIVE (too few qualifying pairs): Knowledge date: not shown to beat published cutoffs (measured on 3 local models × 42 repositories: no (model, repository) pair had n ≥ 10 changed facts, the most was 4; published cutoff known only for m1, December 2023 from its model card, none published for m2 and m3; on m1's pairs with n ≤ 4 the measured date matched or beat the cutoff in 4 of 5, which proves nothing) · `models.mjs --cutoffs bench/cutoffs.json`
- 2026-12-29 · P15 · phantom demand verified: of the 20 phantom names the run reported, 18 were real dotted paths (every part exists in the project, e.g. `MULTI_DB_DEFAULTS.gracePeriod`); fixed in `phantoms()` with a test and the list re-filtered against all 42 repositories; the 2 left (`libprotobuf-c`, `SO_LINGER_SEC`) are absent from every project's own code (the second appears only in third-party code vendored in loki). `kintsugi demand` added and tested; "What models expect" renders on the site · `npm test` passed
- 2026-12-29 · P5 owner checks · VS Code (gold underline, hover, quick fix) works; Obsidian (status bar count, panel) works — reported by the owner
- 2026-12-29 · P16 · Manifest V3 extension: context menu "Mend with Kintsugi", options page (public GitHub repository or files from disk, cached with the tree sha), overlay in a shadow root; GitHub is the only network host; end-to-end test in Chromium passes (struck 30 minutes, gold 15 minutes, source shown); `dist/kintsugi-browser-*.zip` builds; owner loaded it unpacked and mended a real answer: works · `npm test` passed
- 2026-12-29 · P11 · gate NOT fully passed (second run, after one diagnosis and one fix). Passed: through the live proxy, model A was right more often than direct on all 3 tested repositories (go-redis 5.3% → 57.9%, ioredis 0% → 14.3%, nodemailer 14.3% → 14.3%; 19, 7 and 7 questions); healing cost per checked sentence p50 6.4 / 2.6 / 5.4 ms (p95 11.4 / 3.0 / 10.6); with a prefill-capable upstream (Ollama continues a partial assistant turn) splices were observed: 4 for m1, 22 for m3 over 10 repositories, streamed. Failed: after a splice, m3 said a mended value again 2 times in 8 spliced answers (m1: 0 in 3). The fix (the resumed request also states the repaired fact) did not change that; it stays a measured limit. One streamed run on loki had a p50 of 176 ms; the median over all streamed runs was 3.2 ms (m1) and 3.7 ms (m3). The healed arm includes inoculation once a model has broken a fact · `models.mjs` through `kintsugi heal`
- 2026-12-29 · P17 · release v2.0.0 with the VS Code .vsix, Obsidian zip and browser zip; tag v2; ci green; site shows "Measured on real models" (model letters and sizes only), "What models expect" and the kill tests as recorded; site redeployed, `e2e-live.mjs` ok, badge "no cracks" · release workflow passed
- 2026-12-29 · P18 · reproduce: `tests/math.test.mjs` 9 pass; the 400-commit doc benchmark on 546 repositories reproduces the P3 run exactly (re-baselined, with the reason in the commit); memory `--exact` reproduced at all three budgets (P13). Kill test "the odds are honest" NEGATIVE: only 23 labelled cracks carry a probability (CI and Dockerfile version flags have none), below the 40 required; on those 23, mean P(wrong) 89.4% against 95.7% real (gap 6.3%, Brier 0.060; bin 0.8–1.0: 20 cracks, mean 92.8%, 95.0% real). Refitting the competences from 513 labelled and confirmed claims made it worse (gap 7.0%, Brier 0.074, 3 real cracks in option tables lost) and was not kept; the site now says "score". Kill test "splicing arrests snowballing" NEGATIVE: streamed through the proxy on 10 repositories, model C p0 66.7% [35.4, 87.9], p1 85.3% [69.9, 93.6] (intervals overlap: no measurable snowballing), pH 86.4% [66.7, 95.3] (arrest −0.06: splicing did not lower the post-crack rate); model A had too few chained sentences to measure. Posterior memory policy NEGATIVE (P13 numbers). Site shows "The odds" from committed result files · gate items recorded
- 2026-12-29 · P18 ship · release v2.1.0 with all three packages; tag v2 moved to 2.1.0; ci green; site redeployed with "The odds" (competing risks, memory table, calibration as a score), smoke tests and `e2e-live.mjs` pass; 139 tests · release workflow passed
- 2026-12-29 · P8 · adversarial fixtures: 160 drafted across 16 categories, 71 dropped as invalid JSON or the wrong shape, 89 kept in `tests/adversarial/` and reviewed one by one as a maintainer would. 56 matched the engine as drafted; of the 33 that did not, 25 had a wrong expectation and were corrected with the reason in the fixture's note (wrong report line, history, conditions, types, unnamed figures that stay quiet by design, and one real drift the draft missed: a "15 minutes" comment on a 900 ms constant). 4 led to 3 rule fixes, each with a test from the sentence: "`max_retries` configuration must be at most …", "The default `retryCount` is …" when the project defines the name once, and "The `MAX_RETRIES` constant is set to …". 4 stay as known misses, reported as todo and not hidden: a table row "Timeout | 30s" with no code-form name, a byte constant named in MB against "less than 900 MB", a README runtime requirement against `engines.node`, and string constants. `node --test tests/adversarial.test.mjs`: 89 tests, 85 pass, 4 todo, 0 fail. Earlier gates hold on the full 546-repository run: 41 labelled flags, precision 97.6%, mutation recall 99.4% over 399 mutations, coverage 9.8% (8,150 of 83,325; the P3 floor of 11% still fails, as recorded); `npm test` 231 tests, 227 pass, 4 todo, 0 fail
- 2026-12-29 · P9 · pass marks fixed before the runs. Idea: when one commit changes the same figure in a doc line and a code line, history itself proves they are about one thing (entangled), and a code line that keeps the old figure in that commit is proved to be about something else. Exploration already seen, so not a test: 546 repositories, 963 entangled doc edits in 142 repositories, 453 distinct pairs with one code partner; code later moved alone 88 times, 23 of those docs were edited again, 20 to the code's value. Kill test A, "a local judge can link without names": on entangled pairs from repositories not used to set its threshold (quantities only, at most 8 pairs per repository, decoys from the same commit), precision at least 90% with recall at least 30%. Kill test B, "birth certificates": for a doc line alive today, find code that held the same figure when the line was written and changed since; at least 15 flags reviewed by hand against the project, precision at least 80%. Either one failing is recorded as negative and nothing from it becomes an error or a warning
- 2026-12-29 · P9 kill test A, first two tries: NOT passed. 102 pairs from 35 repositories, 267 decoys, both sides shown as before the commit so every candidate holds the same figure. Mean log-odds of three local models: 3 of 3 right but recall 5.2% (AUC 0.870; word overlap 0.755). After one fix (a logistic model over that score, word overlap, folder closeness and the margin over the best rival, fitted on the calibration half): at the 95% calibration target, 11 of 12 right, recall 19.0%; at a 90% target, 32 of 34 right (94.1%), recall 55.2%. The second setting was read together with the first, so it does not count as a pass. It is frozen now (weights and threshold sha256 a4ed19b0cc1f7fc7) for one run on fresh repositories, same marks: precision at least 90%, recall at least 30%
- 2026-12-29 · P9 kill test A, third run, frozen linker on 510 fresh repositories: PASSED. 138 history-proved pairs from 60 repositories, 266 decoys: 59 of 63 links right (93.7%, 95% interval 84.8–97.5%), recall 42.8% (34.8–51.1%). Weaker readings of the same run: 60 of the 138 lines had no decoy, and on the 78 that had one it was 41 of 45 (91.1%); with the true partner taken away it still linked 12 of 266. Three local models judge, so this stays a study and is not in the engine
- 2026-12-29 · P9 kill test B, birth certificates: NEGATIVE. 649 candidates on 546 repositories, 195 held the same figure when the sentence was written, 8 flags (15 needed), 4 right by a maintainer's reading (80% needed). The 4 right ones share no setting name with their code and the engine reports none of them: distributed `AGENTS.md` line length, the etcd TLS example key, the franz-go KIP-800 row, the codeseek line-length limit. Not in the engine
- 2026-12-29 · P9 · `kintsugi lineage --experimental`, the part that needs git only: a doc line and a code line that one commit moved together, both still present, one still on the tied value and the other moved on. On the 546 repositories (where the last rule was learned) 5 hints, 5 right; on the 510 fresh ones 3 hints, 2 right. Precise enough to show, far too few to prove a rate, so it is a hint and never an error or a warning · numbers in `bench/results/lineage.json` · `npm test` 235 tests, 231 pass, 4 todo, 0 fail
- 2026-12-30 · value drift, measured again: the P4 figures (8,028 claims, 217 deaths) are WITHDRAWN. They counted any contradiction as a claim going false. Replaying the same 546 histories, 145 of the 217 never had a code value behind them (documents that disagreed with documents), 5 leaned on an unrelated package, 6 on a setting that was removed, 3 on other causes, and 58 were a code value changing under the sentence. New rules in `node/follow.mjs`: a claim is born only when a linked value in code, config, data or a manifest supports it, and drifts only when that same setting changes its number. After a hand check of the 58, sentences dated to a release are left out too ("As of v10.0.0, Mocha requires …"), with tests from the real sentences: 47 remain in 34 repositories. The 25 suspected unit errors were none: 24 were settings whose folder became a package later (fixed), one was a text value. Rules frozen here (sha256 5d7fd259be7fb898) before any event from the second sample, 510 repositories in `bench/drift/fresh.lock`, was seen; mark for that sample: at least 80% of its events confirmed
- 2026-12-30 · value drift, second sample with the rules frozen (509 of 510 repositories; one had not finished replaying): 1,383 claims, 45 drifts in 26 repositories. Screened by one reader, not by two raters: 36 of 45 right (80.0%, 95% interval 66–89%), exactly at the mark, so it needs the two raters to stand. The 9 wrong ones: four release notes that quote a version of that release, two archived test reports, a documentation tool's own port, a link to the Go documentation, and an aside about Go itself. On the first sample, where the rules were written, 46 of 47. Together 82 events pass the screening, 79 of them minimum runtime versions; of the 2,029 other numbers followed, 3 drifted. Both samples: 3.7% of claims drifted within a year (2.2–5.8, repositories resampled) and 5.8% within two (4.1–8.0) before screening. Numbers in `bench/results/drift.json`, method and limits in `bench/drift/README.md`
- 2026-12-30 · a warning about precision: the 97.6% (40 of 41) is measured on repositories the rules were written on. On the 510 repositories of the second sample, never used for that, the same check raises 45 errors and warnings, and on a quick, unlabelled read most look false (a name shared by two settings, numbers inside example prose, option tables of another tool). No rate is claimed until they are labelled
- 2026-12-30 · P4 rerun with the corrected rules, 546 repositories, up to 2,000 commits: 1,624 claims with a code value behind them (text values included), 48 drifted, 553 edited or removed first; 2.6% within a year and 5.5% within two (naive 3.2% and 8.4%). Flags, precision, coverage and mutation recall are unchanged
