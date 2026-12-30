# How long do numeric claims in documentation stay true?

A study of silent value drift: a document states a number, a setting in the code holds that number, and later
the setting changes while the sentence does not. Numbers here come from `bench/results/drift.json`. They are the
tool's own events, **not yet confirmed by two raters**.

## What is counted

A claim is born when a linked value in code, config, data or a manifest supports the sentence. Linked means same package,
or the document names the file. It drifts only when that same setting still exists and its number changed so that it no longer
supports the sentence. Editing or removing the sentence first is a competing event (Aalen–Johansen). A removed setting or an
unclear name is censored. Documents that contradict each other are reported apart. Text values and sentences dated to a release
("As of v10.0.0, …") are left out. The rules are in `node/follow.mjs`; their false events are tests.

## Result, before labelling

| | First sample | Second sample |
|---|---|---|
| Repositories (with a claim that can be followed) | 546 (203) | 509 (190) |
| Claims followed | 1,487 | 1,383 |
| Drifted | 47 in 34 repositories | 45 in 26 repositories |
| Bursts (one commit, one quantity) | 45 | 40 |
| Documents disagreed instead | 107 | 246 |

| Chance a claim has drifted (95% interval, repositories resampled) | 90 days | 365 days | 730 days |
|---|---|---|---|
| All 2,870 claims | 1.7% (1.0–2.7) | 3.7% (2.2–5.8) | 5.8% (4.1–8.0) |
| One event per burst | 1.6% (0.9–2.5) | 3.4% (2.1–5.5) | 5.4% (3.9–7.5) |
| Without the largest source | 1.6% (1.0–2.6) | 3.3% (2.1–5.1) | 5.4% (3.9–7.4) |
| Minimum runtime versions (841 claims, 82 drifts) | 4.4% (2.8–6.4) | 9.9% (6.4–13.6) | 13.2% (9.2–17.5) |
| Every other number (2,029 claims, 10 drifts) | see `byType` | | |
| Beside the code (1,612 claims, 80 drifts) | 2.7% (1.7–4.0) | 6.1% (3.9–8.9) | 8.1% (5.4–11.3) |
| Separate docs folder (1,258 claims, 12 drifts) | 0.5% (0.2–1.2) | 0.8% (0.2–2.0) | 2.3% (0.8–4.3) |

Of the 92 drifted sentences, 48 were corrected (median 37 days later, 30 of them by the author of the change), 24 were removed,
1 was edited, the code went back 3 times, and 16 are still wrong at the end of the history.

## What this cannot say

- **It is mostly about runtime versions.** 82 of the 92 events are a minimum Go, Node, Python, Rust or Bun version. Place and type are
  mixed up: those sentences live in READMEs, so "beside the code" is largely the same finding.
- **Coverage is small.** The tool checks 9.8% of the numeric sentences in the first sample. Of 1,678 number fixes that people
  made in documents alone it had flagged 49 beforehand (second sample: 43 of 2,069).
- **Drift it cannot see is not counted.** A setting that is renamed as it changes is censored. `sheets/stayed-true.csv` is there to estimate the misses.
- **History is cut at 2,000 first-parent commits**, so a claim older than that starts at the cut.

## Where the repositories come from

- **First sample (`bench/corpus.txt`): a convenience sample.** Hand-picked seeds, a curated list, and GitHub topic searches for libraries whose
  documentation states defaults and limits. The engine's rules were written on it.
- **Second sample (`fresh.lock`): a described search.** Per language (Python, TypeScript, JavaScript, Go, Rust, Java, Ruby, PHP) and star band
  (1,500–2,500, 2,500–6,000, 6,000–25,000), the 22 most recently updated repositories of 1.5–40 MB; no forks, archives, or names with "awesome", "interview",
  "tutorial" or "course". Recently updated is not random, so it leans to active projects. The rules were frozen before any of its events were read.
  One of its 510 repositories (LunaTV-config) had not finished replaying after an hour and is missing.

## Reproduce

```bash
node bench/export-events.mjs <corpus> --out <events> --jobs 12      # replay every history once
node bench/drift/analyze.mjs first=<events> second=<events2> --out bench/results/drift.json --sheets bench/drift/sheets
node bench/drift/kappa.mjs first-rater.csv second-rater.csv --first 40
node bench/drift/analyze.mjs first=<events> second=<events2> --labels agreed.csv     # once `agreed` is filled in
```

Raters start with `LABEL_GUIDE.md`.
