# Kintsugi

Live demo: https://kintsugi.shantpaulchanditala.workers.dev

![kintsugi](https://kintsugi.shantpaulchanditala.workers.dev/badge?repo=sharkkyyy10/kintsugi)

Your docs make promises about your code. Kintsugi finds the ones that broke, names the commit that broke them, and writes the repair.

```text
$ npx github:sharkkyyy10/kintsugi check
error README.md:3  Says 30 minutes, but SESSION_TTL_MS is 15 min (src/auth.ts:2, config/default.yml:3).
      fix: "15 minutes"
warn  .github/workflows/ci.yml:5  Uses node 18.x, but the declared minimum is 22.13 (package.json:1).

$ npx github:sharkkyyy10/kintsugi history
README.md:3  Sessions expire after 30 minutes of inactivity.
      false since a0af692 (2025-03-01, Dana: “shorter sessions”): SESSION_TTL_MS=30 min → SESSION_TTL_MS=15 min; stale 92 days
```

It reads code, config, manifests, Markdown, LaTeX, reStructuredText, code comments, frontmatter and Obsidian inline fields. It runs no model, sends nothing anywhere, and has no runtime dependencies.

## What it checks

- **Values with units, across files.** `SESSION_TTL_MS = 15 * 60 * 1000`, `ttl: 15m` and “sessions last 15 minutes” are one quantity. Duration constructors from Go, Rust, Java, C#, Kotlin and Python are evaluated; a bare number is read in the unit that explains the docs.
- **Which side is wrong, with odds.** Every source is weighted by how often that kind of source is right, measured on real repositories. Every crack comes with a score for how likely the flagged sentence is the wrong one (`P(wrong) 95%` in the command line). It is the exact posterior under the stated model, but it has not yet been shown to be calibrated on enough labelled cracks, so the site calls it a score.
- **Runtime versions.** README requirements against `engines`, `requires-python`, `go.mod` and `rust-version`; CI matrices, Dockerfiles and `.nvmrc` against the declared minimum.
- **Rules you wrote down.** “The request timeout must be shorter than the session TTL” and “`READ_TIMEOUT` × `MAX_RETRIES` must be less than `REQUEST_DEADLINE_MS`” are checked against the real values, with units. Put rules you want enforced in `.kintsugi/rules.md`.
- **History.** One pass over git history dates every false sentence and says whether it went stale or was wrong when written.
- **Repairs** in your own wording and units.

## Healing AI answers

An assistant's wrong answer is not thrown away. Kintsugi keeps it, strikes the false figure, writes the truth in gold with the file it came from, and says what kind of crack it was:

- **fossil**: the value was true once (with the commit that changed it),
- **confusion**: the value belongs to a different setting,
- **fabrication**: it was never true anywhere in the project.

```text
$ echo "The session TTL is 30 minutes." | npx github:sharkkyyy10/kintsugi mend -
The session TTL is ~~30 minutes~~ **15 minutes**.
  fossil: 30 minutes → 15 minutes (true until a0af692 “shorter sessions”)
```

`kintsugi heal --upstream <url> --protocol chat|messages` runs a local proxy in front of any model. It speaks the two wire shapes nearly every model server uses: chat completions (OpenAI-compatible servers such as vLLM, Ollama, llama.cpp, LM Studio, OpenRouter, Groq, Mistral, DeepSeek) and messages (Anthropic). Vendor names work as aliases: `--protocol openai`, `--protocol anthropic`, `--protocol ollama`. Each sentence is mended as it streams. When the upstream can continue a partial answer, the stream is cut at the crack and the model resumes from the repaired text, so the rest of the answer builds on the truth. Facts a model has broken before are given to it, one line each, the next time a prompt touches them. Keys pass through and are never stored.

**Measured on real models.** Three local models (model A, 8B parameters; model B, 7B; model C, 9B, asked without its thinking phase) answered 189 questions each, generated from the code of 42 benchmark projects and graded against that code with no model as judge. Right answers, raw then mended offline: model A 12.2% → 22.2%, model B 23.8% → 40.2%, model C 22.2% → 48.7%. Their wrong answers were confusions (another setting's value) or fabrications (never true here); none were fossils. Through the live proxy, on three projects (19, 7 and 7 questions to model A): 5.3% → 57.9%, 0% → 14.3% and 14.3% → 14.3% right, at a median cost of 2.6–6.4 ms per checked sentence. These are small samples on local models, so treat them as a measured example, not a general accuracy figure. One limit found while grading: when a code value has no unit, the answer key uses the engine's reading of it, which can be wrong.

`kintsugi knows <answers…>` dates a model's picture of the project from its own answers. `kintsugi regressions --experimental` looks for values that probably changed by accident: long-stable, changed in a commit that never mentions them, while the docs still say the old value. It is experimental: on the 42-repository extended corpus it found no candidates, so it is unproven.

The proxy also measures snowballing, where one wrong fact drags more after it. `/kintsugi/stats` reports P(crack after a clean sentence), P(crack after a crack), P(crack after a spliced repair) and the expected cascade size, live.

Agents get the same healing over MCP: `kintsugi_mend` checks a draft before it is sent, and `kintsugi_since` returns only what changed since the agent last read a file.

## Commands

| Command | What it does |
| --- | --- |
| `kintsugi check [path]` | Report cracks. `--format text\|json\|github\|sarif`, `--fail-on error\|warning\|never`, `--staged` |
| `kintsugi fix [path]` | Show repairs; `--write` applies them |
| `kintsugi why <file>:<line>` | Every source behind one sentence |
| `kintsugi history [path]` | When each crack appeared and which commit caused it |
| `kintsugi halflife [path]` | How long prose claims stay true in this repository |
| `kintsugi coverage [path]` | How much of the prose could be checked |
| `kintsugi gaps [path]` | Named values that no doc mentions |
| `kintsugi pack "<query>"` | Verified context for an agent, with git blob evidence |
| `kintsugi hook install` | Block commits that add new cracks |
| `kintsugi mend <file\|->` | Repair an AI answer in gold, with the anatomy of each crack |
| `kintsugi heal` | Healing proxy for any model (chat or messages protocol) |
| `kintsugi knows <answers…>` | When a model's picture of the project was taken |
| `kintsugi regressions --experimental` | Values that probably changed by accident (unproven) |
| `kintsugi lineage --experimental` | Doc and code lines that one commit moved together and that have since come apart: links proved by history, no name needed |
| `kintsugi lsp` / `kintsugi mcp` | Language server / MCP server on stdio |

## Editors and agents

Any editor with a language server client can run `kintsugi lsp`. Packages for VS Code and Obsidian are attached to each release.

For an agent, add the MCP server:

```json
{ "mcpServers": { "kintsugi": { "command": "npx", "args": ["--yes", "github:sharkkyyy10/kintsugi", "mcp"] } } }
```

Its context tool returns one verified value per quantity, never two that disagree, each with the git blob it was read from, plus the doc sentences that are currently false.

## Pull requests

```yaml
- uses: sharkkyyy10/kintsugi@v1
  with:
    fail-on: error
```

## The mathematics

Each of these is implemented in `core/`, tested against an independent brute-force answer in `tests/math.test.mjs`, and measured on the pinned repositories in `bench/`.

| Question | Method | Measured |
|---|---|---|
| Which source is wrong, and how sure? | Log-odds weights from measured competence (Nitzan–Paroush); exact posterior over the elementary cells of the value line. The maximum-weight stabbing region is the MAP estimate. | P(wrong) agrees with brute-force Bayes in 300 random cases. Calibration on the 23 labelled cracks that carry it: mean 89.4% against 95.7% real (gap 6.3%, Brier 0.060); the test needs 40, so it is reported as a score. A refit of the competences from 513 labelled and confirmed claims made it worse (gap 7.0%, 3 real cracks lost) and was not kept |
| How fast do docs really rot? | Aalen–Johansen cumulative incidence, with “edited” as a competing risk to “drifted” | On 546 repositories (up to 2,000 commits each): 1,624 claims with a code value behind them, 48 drifted, 553 were edited first; 2-year drift 5.5%, not the 8.4% that 1 − Kaplan–Meier claims. Nearly all of it is minimum runtime versions. An earlier figure (217 of 8,028) counted documents that disagreed with each other and is withdrawn; see [bench/drift](bench/drift/README.md) |
| Which memories to re-check? | World-speed memory: certain while the source blob is unchanged, re-checked by measured hazard. Also tested: a Beta posterior of P(value changes \| file touched), whose greedy top-B is optimal under its own model | 5,175 replayed lookups on the 18 seed repositories. Stale facts served at 5% / 10% / 20% re-check budgets: world-speed 310 / 244 / 151, against 315 / 248 / 164 for both age decay and fixed TTL (1.6%, 1.6% and 7.9% fewer). The posterior policy served 330 / 269 / 177: it lost at every budget and over-predicted staleness (527 predicted, 420 observed). Negative result, kept as measured |
| Does a documented formula hold? | Interval arithmetic: exact when every name occurs once (Moore), branch-and-bound otherwise; units type-checked as an abelian group | Proves `x − x < 0.5` on [0, 1], where naive intervals fail; refuses `timeout + retries` as a unit error |
| When did a model last see the project? | Profile likelihood over snapshot time with the model's accuracy profiled out | A date plus a support interval that widens honestly with noisy answers |
| Do errors snowball? | Branching process over checkable sentences: ρ = p₁ − p₀, expected cascade 1/(1 − ρ), arrest = (p₁ − p_H)/(p₁ − p₀) | Streamed through the proxy on 10 projects. Model C: p₀ 66.7% [35–88], p₁ 85.3% [70–94], so no measurable snowballing (the intervals overlap); after a splice 86.4% [67–95], so splicing did not measurably arrest cracks (arrest −0.06). Model A gave too few chained sentences to measure. Negative results |

## Silencing

Put `<!-- kintsugi:ignore -->` before a paragraph, `<!-- kintsugi:ignore-file -->` anywhere in a file, or `kintsugi:ignore` in a code comment. `<!-- kintsugi: SESSION_TTL -->` binds the next sentence to a named value.

## Limits

Knowledge date: not shown to beat published cutoffs. Measured on three local models over 42 repositories: no (model, repository) pair had the 10 changed facts the test needs (the most was 4), and only one model publishes a cutoff. `kintsugi knows` still dates a model's picture of a project, without that claim.

World-speed memory's certainty needs provenance: each memory stores the path and git blob it came from. That stored provenance is the advantage being measured, not a free lunch.

Kintsugi checks figures, units, versions and named values. Scores assume sources err independently; a sentence copied into several files counts once. It leaves alone any sentence it cannot pin to a quantity, and every report says how many that was. Changelogs, translations, tests and examples are skipped.

## Development

Node.js 20.11 or later.

```sh
npm ci
npm test
node bench/run.mjs corpus     # after bench/fetch-corpus.sh
npm run dev                   # site on http://127.0.0.1:8787
```

MIT licensed.
