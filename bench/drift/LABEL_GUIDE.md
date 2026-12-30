# Label guide: did this sentence go stale?

Each row is one sentence in a document, one setting in the code, and one commit. Before the commit the tool
says the sentence and the setting agreed. After it, the setting has another number and the sentence has not changed.
Decide on your own. Do not discuss a row before both of you have labelled it.

## Steps for one row

1. Open `commit_url`. Find the setting named in `code_before` and check that its number really became the one in `code_after`.
2. Open the document at that commit (`doc_url`). Read the sentence with its heading and a few lines around it.
3. Ask: **is the sentence about this setting, and did this commit make it false?**
4. Write one label in your own column (`rater_1` or `rater_2`, each in your own copy of the sheet), and a short `reason` if it was not obvious. Spend at most five minutes; then use `cannot tell`.

## Labels

| Label | Use it when | Example |
|---|---|---|
| `true drift` | The sentence is about this setting, was right before the commit and is wrong after it. | The README says Node.js 12 and up; `engines.node` goes from 12 to 16. |
| `wrong match` | The number did change, but the sentence is about something else: another setting, component, package or condition. | The page describes the client timeout; the changed value is a build script's timeout. |
| `documents disagree` | The code is not what makes the sentence wrong. Another document says something different. | Two guides give different limits and no code value decides between them. |
| `cannot tell` | You cannot decide from the project at that commit, or five minutes are up. | The setting is read by code that lives in another repository. |

## Close calls

- **Same amount, other unit** (3600 seconds, then `1h`): nothing changed. `wrong match`, and write "unit".
- **Still true, but loosely** ("Node.js 18+" when the package now allows 16): the documented minimum differs from the real one, so `true drift`.
- **The sentence is an example** ("for instance, set it to 5"): it states no fact about the project. `wrong match`.
- **The sentence names an old version** ("in 2.x the limit was 10"): it is history and still true. `wrong match`.
- **Already wrong before the commit**: `wrong match`, and write "born wrong".
- **Corrected in the next commit or the same pull request**: still `true drift`. How long it lasted is measured elsewhere.
- **One commit, many sentences**: label each row on its own.

## Procedure

1. Both people label the first 40 rows separately.
2. Run `node bench/drift/kappa.mjs first.csv second.csv --first 40`. Discuss every disagreement and change this guide where it was unclear.
3. Label the remaining rows separately with the revised guide. Report Cohen's kappa on those rows only (`--after 40`).
4. If kappa is below 0.7, revise the guide and relabel. Settle what is left by discussion, write the result in `agreed`, and keep both original sheets.

The second sheet, `stayed-true.csv`, holds claims the tool says never went stale. Its question is the reverse: between the two commits
given, did the sentence ever become false? Answer `yes`, `no` or `cannot tell`, and name the commit for a `yes`.
