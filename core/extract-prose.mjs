// Claims from prose: Markdown, LaTeX, reStructuredText, plain text and code comments. Pure.

import { sentences, tokenize, maskSentence, splitIdentifier, canon, isStop, keyTokens, kindHint } from "./text.mjs";
import { lookupUnit, parseNumber, toInterval, parseQuantity, versionSpan } from "./units.mjs";
import { lineAt, parseYamlEntries } from "./extract-config.mjs";

import { WEIGHTS as WEIGHT } from "./reliability.mjs";
import { parseExpr, hasOperator } from "./interval.mjs";

const NUMBER_WORDS = {
  zero: 0, one: 1, two: 2, three: 3, four: 4, five: 5, six: 6, seven: 7, eight: 8, nine: 9, ten: 10,
  eleven: 11, twelve: 12, fifteen: 15, twenty: 20, thirty: 30, forty: 40, fifty: 50, sixty: 60, ninety: 90, hundred: 100,
};

const SKIP_SENTENCE = [
  /\b(used to|previously|formerly|was changed|were changed|changed from|no longer|deprecated|legacy|prior to|old default|in older versions|until v?\d|before v?\d)/i,
  /\b(e\.g\.|for example|for instance|such as|example:|you (?:can|may|could|might)|can be (?:set|configured|changed|increased|decreased|adjusted|overridden)|set (?:it|this|that|them) to|if you|consider|we (?:\w+ )?recommend|is recommended|try setting)/i,
  /\b(?:if|when|unless)\s+(?:true|false|set|enabled|disabled|given|specified|provided|present)\b[^.]*\bdefaults?\b/i, // "bytes : bool — If true, … default unit_divisor to 1024"
  /^\W*(?:if|when|whenever|unless)\b[^,]{0,80},/i, // "If true, … default `unit_divisor` to 1024": a condition, not the default
  /^\s*(?:set|use|run|increase|decrease|raise|lower|reduce|change|scale|pass|specify|choose|pick|try)\b(?![^.]*\bdefaults? to\b)/i, // an instruction, not a statement ("Set size defaults to 100" is a statement)
  /(?!)/, // (kept so indices below stay stable)
  /\b(?:increas|rais|reduc|lower|decreas|chang|bump)\w*\b[^.]{0,60}\bfrom\b[^.]{0,30}\bto\b|\brenamed\b(?![^.]*\bdefaults? to\b)/i, // "increases from 16 to 100": a history; a rename that also states the default is kept
  /\b(?:another example|might look like|screenshots?|benchmarks?|benchmarked|in (?:this|the (?:above|following)) (?:case|example)|the (?:above|following) (?:command|query|configuration|example|code)|in our experience)\b/i,
];
const NOT_QUANTITY_BEFORE = /\b(versions?|tls|ssl|v|step|chapter|section|figure|fig|table|line|lines|issue|issues|pr|rfc|iso|http|status|phase|part|item|tier|page|rule|error|code|exit|utf|sha|md|ipv|es|ecmascript|windows|macos|ubuntu|debian|android|ios|iphone|python|node|nodejs|node\.js|go|golang|java|jdk|ruby|php|rust|rustc|deno|bun|top|number|no|chrome|firefox|safari|edge|vue|react|angular|svelte|next|nuxt|django|rails|laravel|spring|dotnet|net|c|v\d)\s*[#:]?\s*$/i;

const REL = [
  [/(?:up to|at most|no more than|not more than|a maximum of|maximum of|max(?:imum)?(?:\s+(?:of|is))?:?|limited to|capped at|less than or equal to|<=|≤|within|no longer than|not exceed(?:ing)?|never exceeds?|does not exceed)\s*(?:of\s*)?$/i, "<="],
  [/(?:under|below|less than|fewer than|shorter than|<)\s*$/i, "<"],
  [/(?:at least|no less than|not less than|a minimum of|minimum of|min(?:imum)?(?:\s+(?:of|is))?:?|>=|≥)\s*$/i, ">="],
  [/(?:more than|over|above|greater than|exceeds?|exceeding|longer than|>)\s*$/i, ">"],
];
const RELATION_RE = /^(.*?)\b(?:must|should|has to|have to|needs to|need to|is always|are always|always|is|are)?\s*(?:be\s+|stay\s+|remain\s+)?(less|shorter|smaller|lower|fewer|greater|longer|larger|higher|more|not exceed|never exceed|does not exceed)\s+(?:than\s+)?(or equal to\s+)?(?:the\s+)?(.+?)[.!]?$/i;
const HEDGE = /(?:about|around|approximately|approx\.?|roughly|nearly|almost|~|≈)\s*$/i;
const AFTER_LE = /^\s*(?:or (?:less|fewer|below|lower|under|shorter|smaller))\b/i;
const AFTER_GE = /^\s*(?:or (?:more|greater|higher|above|longer|later|newer|larger)\b|\+(?!\d)|and (?:up|above|over|later|newer)\b)/i;

const RUNTIME_RE = /\b(Node(?:\.js|JS)?|nodejs|Python|Go|Golang|Rust|rustc|Ruby|Java|JDK|Deno|Bun)\s+(?:v(?:ersion)?\s*)?(\d{1,3}(?:\.\d{1,3}){0,2})(\+|\.x|\s+or\s+(?:later|newer|higher|above|greater)|\s+and\s+(?:up|above|later|newer))?/g;
const RUNTIME_NAME = { node: "node", "node.js": "node", nodejs: "node", python: "python", go: "go", golang: "go", rust: "rust", rustc: "rust", ruby: "ruby", java: "java", jdk: "java", deno: "deno", bun: "bun" };
const REQUIRE_WORDS = /\b(requires?|required|requirement|minimum|at least|or later|or newer|or higher|need(?:s|ed)?|supported|supports|compatible|prerequisites?|install(?:ed)?)\b/i;
/** "Node.js 22.15 and later use their built-in zstd": what a version brings, not what the project needs. */
const FEATURE_OF_VERSION = /^\s*(?:and (?:later|newer|above|up)|or (?:later|newer|higher|above))?\s*(?:uses?|ships?|has|have|includes?|provides?|adds?|added|introduced?|comes? with|bundles?)\b/i;
/** "Echo v4 requires Go 1.26", "`@azure/identity` needs Node 22": another release or another package. */
const OTHER_SUBJECT = /\bv\d+(?:\.[\dx]+)*\s+(?:requires?|needs?|supports?)\b|\w[^`.]*`[^`]*[@/][^`]*`[^.]*\b(?:requires?|needs?)\b/i; // "Current `@azure/identity` releases need …": a package named inside the sentence, not as its subject
/** Text between a backticked name and the figure that states its value: " (default ", ": ", " defaults to ". */
const STATES_VALUE = /^\s*(?:\((?:[^()`]{0,60}[\s:=,])?|[:—–-]\s+(?:[^.;:`()]{0,40}\bdefaults?\b[^.;:`()]{0,12}\s|(?:[A-Za-z]+\s+){0,2})?|,?\s*(?:(?:constant|variable|option|setting|parameter|field)\s+)?(?:which\s+)?(?:defaults?|is|are|has a default)\b(?:[^.;,`()]{0,40}\s)?|\s+(?:(?:configuration|option|setting|value|parameter)\s+)?(?:(?:must|should|can|may|will)\s+)?(?:be|stay|remain|is|are)\s+(?:limited to|capped at|at most|at least|up to|no more than|less than|under|below|over|more than)\s+(?:a (?:maximum|minimum) of\s+)?)`?$/i; // also "`max_retries` configuration must be at most 5"
/** "`Streams` are replicated only when `mode` is `x`": a condition, not a statement of the value. */
const CONDITION_BEFORE = /\b(?:when|whenever|if|unless|while|where|until|once|because)\b[^.;]*$/i;
/**
 * Does this sentence state what the project itself needs to run? "Requires Go 1.12 or newer",
 * "HTTPX requires Python 3.9+", "Node.js 14.x or newer", "install Go 1.21 or above". Not: "v3 (2019): … requires
 * Node.js 8.16+", "supports broadcast via BroadcastChannel (Node v18+)", "CI tests Go 1.26.x and Go 1.27.x".
 */
function statesRequirement(s, v, all) {
  const same = all.filter((x) => RUNTIME_NAME[x[1].toLowerCase()] === RUNTIME_NAME[v[1].toLowerCase()]);
  if (same.length > 1) return false;
  const clauses = s.slice(0, v.index).replace(/[`*_]/g, " ");
  const before = clauses.split(/[:;]\s|,\s/).pop().trim(), after = s.slice(v.index + v[0].length).replace(/[`*_]/g, " ").trim();
  if (/^\W*(?:from|since|as of|until|before|after)\b|^\W*(?:in|on)\s+v?\d|^\W*v?\d/i.test(s) || /\b(?:was|were|last|introduced|added|option|feature|only (?:supported|available|works?)|via|because|if|when|unless)\b/i.test(s)) return false;
  const orLater = /\+|\bor\b|\band\b/.test(v[3] || "") || /^\s*(?:or|and)\s+(?:later|newer|higher|above|up)\b/i.test(s.slice(v.index + v[0].length)); // "2.x" alone is a release line
  if (/^\s*:/.test(s.slice(v.index + v[0].length))) return false; // "Python 2.x: `v0.8.x`": a table of releases
  const tail = after.split(/\s+/).filter(Boolean).length;
  if (/^(?:(?:it|this(?: \w+)?|we|you|the (?:library|package|project|client|server|driver|module|tool|sdk)|`?[A-Z@]?[\w./@-]*[A-Za-z0-9]`?)\s+)?(?:currently |now |also |will )?(?:requires?|needs?|supports?)\s*:?\s*(?:at least |a minimum of |minimum )?$/i.test(before)) return tail <= 8;
  if (/\b(?:installs?|installed|have|works? (?:in|on|with)|runs? on|compatible with|prerequisites?|requirements?|minimum)\b/i.test(clauses) && orLater) return tail <= 6;
  if (!before && (orLater || /^(?:is|are) required/i.test(after))) return tail <= 4;
  return /^(?:is|are)\s+(?:required|the minimum)/i.test(after);
}
const HTTP_STATUS_BEFORE = /\b(?:HTTP|status(?:es| codes?)?|responses?|returns?|responds?|codes?)\b[^.;]{0,30}$/i;
const EXPLANATORY = /\b(rfc|iso|ieee|posix|spec|specification|standard|than|below|above|beyond|unlike|whereas|rather|instead|compared|versus|vs\.?|e\.g\.)\b/i;

const FM_SKIP = new Set(["name", "about", "labels", "assignees", "title", "tags", "tag", "aliases", "alias", "date", "created", "updated", "modified", "author", "authors", "cssclass", "cssclasses", "publish", "permalink", "layout", "description", "summary", "slug", "draft", "weight", "lang", "language", "categories", "category", "type", "status", "id", "uid", "sidebar_position", "nav_order", "order", "image", "cover", "template"]);

// ------------------------------------------------------------ masking (same length, offsets preserved)

const blank = (s) => s.replace(/[^\n]/g, " ");

export function maskMarkdown(text) {
  let t = text;
  let fm = null;
  const fmm = /^---\r?\n([\s\S]*?)\r?\n---\r?\n?/.exec(t);
  if (fmm) { fm = { text: fmm[1], start: 4 }; t = blank(fmm[0]) + t.slice(fmm[0].length); }
  t = t.replace(/^(\s*)(```|~~~)[^\n]*\n[\s\S]*?^\s*\2[^\n]*$/gm, blank);
  t = t.replace(/^(\s*)(```|~~~)[^\n]*\n[\s\S]*$/gm, blank); // unclosed fence to end
  // admonitions ("!!! note", ":::tip", "> [!NOTE]"): drop the marker, keep the indented body as prose
  t = t.replace(/^[ \t]*(?:!!!|\?\?\?\+?)[ \t]*[\w-]*(?:[ \t]+"[^"\n]*")?[ \t]*\n((?:(?: {4}|\t)[^\n]*(?:\n|$)|[ \t]*\n)*)/gm, (m, body) => blank(m.slice(0, m.length - body.length)) + body.replace(/^(?: {4}|\t)/gm, (x) => "\u2029" + x.slice(1)));
  t = t.replace(/^[ \t]*:::+[ \t]*[\w-]*[^\n]*$/gm, blank);
  t = t.replace(/^([ \t]*>[ \t]*)\[![A-Za-z]+\][^\n]*$/gm, blank);
  const directives = [];
  t = t.replace(/<!--([\s\S]*?)-->/g, (m, body, off) => { directives.push({ body: body.trim(), start: off, end: off + m.length }); return blank(m); });
  t = t.replace(/!\[[^\]]*\]\([^)]*\)/g, blank);
  t = t.replace(/\]\(([^)]*)\)/g, (m) => "]" + blank(m.slice(1)));
  t = t.replace(/\[([^\]]*)\]/g, (m, inner) => " " + inner + " ");
  t = t.replace(/<https?:[^>]+>/g, blank).replace(/https?:\/\/\S+/g, blank);
  t = t.replace(/<\/?[A-Za-z][^>]*>/g, blank);
  t = t.replace(/^(\s{0,3})(#{1,6})(\s.*)$/gm, (m) => blank(m)); // headings are titles, not claims
  t = t.replace(/^(\s*)(\d+[.)])(\s)/gm, (m, a, b, c) => a + "\u2029" + blank(b).slice(1) + c);
  t = t.replace(/^(\s*)([-*+])(\s)/gm, (m, a, b, c) => a + "\u2029" + c);
  t = t.replace(/^(\s*>)+/gm, blank);
  t = t.replace(/(\*\*|__)/g, "  ");
  t = t.replace(/^[ \t]*(?:[-*][ \t]+)?[A-Za-z][\w -]{0,40}?::[ \t]*[^\n]*$/gm, blank);
  t = t.replace(/\[[A-Za-z][\w -]{0,40}?::[^\]\n]*\]/g, blank);
  // indented code blocks (4 spaces after a blank line)
  t = t.replace(/(^|\n\s*\n)((?: {4}|\t)[^\n]*(?:\n(?: {4}|\t)[^\n]*)*)/g, (m, a, b) => a + blank(b));
  const tables = [];
  t = t.replace(/(^|\n)((?:[ \t]*\|?[^\n]*\|[^\n]*\n){1}[ \t]*\|?[ \t]*:?-{3,}[^\n]*\n(?:[ \t]*\|?[^\n]*\|[^\n]*(?:\n|$))*)/g, (m, lead, body, off) => {
    tables.push({ text: body, start: off + lead.length });
    return lead + blank(body);
  });
  return { masked: t, frontmatter: fm, tables, directives };
}

export function maskTex(text) {
  let t = text.replace(/(^|[^\\])%[^\n]*/g, (m, a) => a + blank(m.slice(a.length)));
  t = t.replace(/\\begin\{(equation|align|figure|table|verbatim|lstlisting|minted|tabular|algorithm)\*?\}[\s\S]*?\\end\{\1\*?\}/g, blank);
  t = t.replace(/\$\$[\s\S]*?\$\$/g, blank).replace(/\\\[[\s\S]*?\\\]/g, blank);
  // siunitx: \SI{15}{\minute}, \qty{15}{\minute}, \num{1000}
  t = t.replace(/\\(SI|qty)\{([^}]*)\}\{([^}]*)\}/g, (m, cmd, n, u) => {
    const unit = u.replace(/\\(kilo|mega|giga|milli|micro)/g, (x, p) => ({ kilo: "k", mega: "M", giga: "G", milli: "m", micro: "µ" })[p])
      .replace(/\\(second|minute|hour|day|metre|meter|gram|byte|percent|hertz)/g, (x, w) => ({ second: "s", minute: "min", hour: "h", day: "d", metre: "m", meter: "m", gram: "g", byte: "B", percent: "%", hertz: "Hz" })[w])
      .replace(/[\\{} ]/g, "");
    const s = `${n} ${unit}`;
    return s.length <= m.length ? s + " ".repeat(m.length - s.length) : blank(m);
  });
  t = t.replace(/\\num\{([^}]*)\}/g, (m, n) => (n + " ".repeat(m.length)).slice(0, m.length));
  t = t.replace(/\$[^$\n]*\$/g, blank);
  t = t.replace(/\\(cite[a-z]*|ref|eqref|label|url|href|includegraphics|input|include|bibliography|bibliographystyle|usepackage|documentclass)\*?(\[[^\]]*\])?\{[^}]*\}/g, blank);
  t = t.replace(/\\(begin|end)\{[^}]*\}/g, blank);
  t = t.replace(/\\(section|subsection|subsubsection|paragraph|chapter|caption)\*?\{([^}]*)\}/g, blank);
  t = t.replace(/\\[A-Za-z]+\*?/g, blank).replace(/[{}]/g, " ").replace(/~/g, " ");
  return { masked: t };
}

export function maskRst(text) {
  let t = text.replace(/^\.\. [^\n]*(\n(?:[ \t]+[^\n]*|\s*))*$/gm, blank);
  t = t.replace(/::\n\n((?:[ \t]+[^\n]*\n?|\s*\n)+)/g, (m, b) => "::\n\n" + blank(b));
  t = t.replace(/``([^`]+)``/g, (m, x) => "`" + x + "`" + "  ");
  t = t.replace(/^([=\-~^"'`#*+]{3,})\s*$/gm, blank);
  return { masked: t };
}

// ------------------------------------------------------------ mentions

function relationBefore(prefix) {
  const p = prefix.replace(/\s+$/, " ");
  for (const [re, rel] of REL) if (re.test(p.trimEnd())) return rel;
  return "=";
}

function inBackticks(sentence, idx) {
  let count = 0;
  for (let i = 0; i < idx; i++) if (sentence[i] === "`") count++;
  return count % 2 === 1;
}

const num0IsRelease = (prefix, n, after = "") => /^\d+\.\d+$/.test(n) && /(?:^|\s)[A-Z][a-z]+\s+$/.test(prefix) && prefix.trim().split(/\s+/).length === 1 && !/^(?:Default|Timeout|Delay|Limit|Factor|Ratio|Threshold|Interval|Scale|Size|Max|Min|Wait|Retry|Retries)\s*$/.test(prefix.trim()) && !(/^\s*%/.test(after) || lookupUnit((/^\s*([A-Za-zµ]+(?:\/[a-z]+)?)/.exec(after) || [])[1] || "")) || false;

/** Find quantity mentions in one sentence. Offsets are relative to the sentence. */
export function findMentions(s) {
  const out = [];
  const consumed = [];
  const taken = (a, b) => consumed.some(([x, y]) => a < y && b > x);
  // ranges first: "between 5 and 10 minutes", "5-10 s", "5 to 10 seconds"
  const rangeRe = /\b(?:between\s+)?(\d[\d,_]*(?:\.\d+)?)\s*(?:–|—|-|to|and)\s*(\d[\d,_]*(?:\.\d+)?)\s*([A-Za-zµμ%°/]+(?:\s+per\s+[a-z]+)?)?/g;
  for (const m of s.matchAll(rangeRe)) {
    const unitText = m[3] || "";
    const unit = unitText ? lookupUnit(unitText) : null;
    const isBetween = /^between/i.test(m[0]) || / and /.test(m[0]) && /between\s*$/i.test(s.slice(Math.max(0, m.index - 9), m.index));
    if (/\s+and\s+/.test(m[0]) && !isBetween) continue;
    if (!unit && !isBetween) continue;
    if (m[0].includes("-") && !unit) continue;
    const a = parseNumber(m[1]), b = parseNumber(m[2]);
    if (!a || !b || a.value >= b.value) continue;
    const ia = toInterval(a, unit), ib = toInterval(b, unit);
    const end = m.index + m[0].length - (unitText && !unit ? unitText.length : 0);
    out.push({ start: m.index, end, numStart: m.index, numEnd: end, kind: unit ? unit.kind : "number", rel: "range", lo: ia.lo, hi: ib.hi, raw: m[0].trim(), unit, value: a.value });
    consumed.push([m.index, end]);
  }
  const numRe = /(\d{1,3}(?:[,_]\d{3})+(?:\.\d+)?|\d+(?:\.\d+)?(?:[eE][-+]?\d+)?|\.\d+)/g;
  for (const m of s.matchAll(numRe)) {
    const a = m.index, b = a + m[0].length;
    if (taken(a, b)) continue;
    const before = s[a - 1] || " ", after = s.slice(b);
    if (/[\w.#$@§\/\\-]/.test(before) && !(before === "-" && /\s/.test(s[a - 2] || " "))) continue;
    if (/^\.\d/.test(after) || /^:\d/.test(after) || /^[x×]\d/.test(after) || /^\/\d/.test(after) || /^-\d/.test(after)) continue;
    if (/^-[A-Za-z]/.test(after) || /^\s*(\^|\*\*)\s*\d/.test(after) || /[\d)]\s*(\^|\*\*)\s*$/.test(s.slice(0, a))) continue; // 32-bit, 2^31, 2**31 (not **bold**)
    const prefix = s.slice(Math.max(0, a - 40), a);
    if (/[\w\])'"]\s*(?:=|:=|=>|==)\s*$/.test(prefix) || /\w\(\s*$/.test(prefix) || /(?:>>>|\$)\s[^.]*$/.test(prefix)) continue; // code, not prose
    if (NOT_QUANTITY_BEFORE.test(prefix) || /\bQoS\s+$/.test(prefix)) continue;
    if (/\b(?:versions?|steps?|rules?|sections?|chapters?|offsets?|issues?|invariants?|options?)\s+\d+(?:\s*,\s*\d+)*\s*(?:,|and|or|to|&)\s*$/i.test(prefix) || /\binvariant\s+$/i.test(prefix)) continue; // "version 1 and 2"
    if (/\b(?:other than|instead of|rather than|multiples? of)\s+$/i.test(prefix)) continue;
    if (/(?:[+×]\s*|\s\*\s+)$/.test(prefix) || /^\s*[A-Za-z]*(?:\s+[+×]\s*(?:\d|`)|[+×]\d)/.test(after)) continue; // a term of a sum or product ("100+ `clients`" is a bound)
    if (/^\s*[A-Za-z]+\/[a-z]{2,}/.test(after) && !lookupUnit(/^\s*([A-Za-z]+\/[a-z]+)/.exec(after)[1])) continue; // "12 B/pair"
    if (num0IsRelease(prefix, m[0], after)) continue; // "Loki 4.0 fails": a release
    if (/[a-z,;:(]\s+[A-Z][a-z]+\s*$/.test(prefix)) continue; // "on Redis 8", "with Python 3": a name and its version
    if (/\b[A-Z]{2,6}[- ]?$/.test(prefix) && !/\b(?:AT|TO|IN|OF|ON|IS|BE|BY|UP|OR)\s?$/.test(prefix)) continue; // MQTT 5, HTTP 2, IPv 6: names, not amounts
    const num = parseNumber(m[0]);
    if (!num) continue;
    if (num.value >= 100 && /^\s+(?:error|status|response)\b(?!s)/i.test(after)) continue; // "in case of a 40001 error"
    if (/^\s*[A-Za-z]*\s+(?:below|above|under|over|less than|more than|longer than|shorter than)\s+`-?-?[\w.-]+`/.test(after)) continue; // "3 seconds below `--browser-wait`": an offset
    if (inBackticks(s, a) && !/\./.test(m[0]) && num.value >= 100 && num.value <= 599 && /^`?\s+(?:status|response|error|with\s+`[A-Z][\w-]+`)/i.test(after)) continue; // "`503` with `Retry-After`"
    if (/\d[^()]{0,30}\(\s*$/.test(prefix) && /^\s*[A-Za-z]+\s*\)/.test(after) && !/\bdefault[^.;,]*$/i.test(prefix)) continue; // "24 seeds per family (72 instances)": arithmetic shown, not a setting
    if (/^\s*(?:–|—|…|\.\.)\s*\d/.test(after) || /\d\s*(?:–|—|…|\.\.)\s*$/.test(prefix) || /\brange:?\s+$/i.test(prefix)
      || (/\bfrom\s+$/i.test(prefix) && /^\s*(?:[A-Za-zµ%]+\s+)?to\s+\d/.test(after)) || /\bfrom\s+\d[\d,._]*(?:\s*[A-Za-zµμ%]+)?\s+to\s+$/i.test(prefix)) continue; // an allowed range, not the value
    const inTick = inBackticks(s, a);
    if (inTick) {
      const open = s.lastIndexOf("`", a - 1), close = s.indexOf("`", b);
      const code = s.slice(open + 1, close < 0 ? s.length : close);
      if (/[:=(){}\[\],]|\S\s+\S/.test(code) && !parseQuantity(code.trim())) continue; // `httpVersion: 2` is code
    }
    let unit = null, uEnd = b;
    const glued = /^([A-Za-zµμ°º%][A-Za-z/]*)/.exec(after);
    if (glued) {
      unit = lookupUnit(glued[1], { compact: inTick }) || (glued[1] === "%" ? lookupUnit("%") : null);
      if (!unit && /^[%]/.test(glued[1])) unit = lookupUnit("%");
      if (!unit) continue; // identifier like 3d, h2, x86
      uEnd = b + glued[0].length;
    } else {
      const sp = /^(\s+)((?:[A-Za-zµμ°º%/]+)(?:\s+[A-Za-z]+){0,2})/.exec(after);
      if (sp) {
        const words = sp[2].split(/\s+/);
        for (let k = Math.min(3, words.length); k >= 1; k--) {
          const phrase = words.slice(0, k).join(" ");
          const u = lookupUnit(phrase, { spaced: k === 1 && /^(?:\s+[a-z]|[^\w]|$)/i.test(sp[2].slice(phrase.length) + after.slice(sp[0].length)) });
          if (u) { unit = u; uEnd = b + sp[1].length + phrase.length; break; }
        }
      }
    }
    if (!unit && num.decimals === 0 && num.value >= 1900 && num.value <= 2100) continue; // a year
    if (!unit && num.decimals === 0 && num.value >= 100 && num.value <= 599 && HTTP_STATUS_BEFORE.test(prefix) && (inTick || /(?:,|\bor|\band)\s+$/.test(prefix)) && !/^`?\s+(?:items|rows|entries|results|records|events|messages|keys|lines|objects|documents|bytes)\b/i.test(after)) continue; // "HTTP 401 or 403", "returns `202`"
    const rel0 = relationBefore(prefix);
    const tail = s.slice(uEnd);
    if (/^\s*(?:[A-Za-z]{1,6}\s+)?(?:per|for (?:each|every))\s+(?!(?:nano|milli|micro)?(?:second|minute|hour|day|week|month|year)s?\b|connection|client|host|request|user|attempt|retry|retries|query|call|stream|shard|worker|node|batch|session|task|job|key|buffer|partition|tenant|instance|process|thread|page)/i.test(tail)) continue; // "24 B per pair": the cost of one, not the amount
    let rel = rel0;
    if (rel === "=" && AFTER_LE.test(tail)) rel = "<=";
    if (rel === "=" && AFTER_GE.test(tail)) rel = ">=";
    const hedge = HEDGE.test(prefix);
    if (/\b(not|never|n't|no)\b[^.]{0,18}$/i.test(prefix) && !/\bno (?:more|less|longer|fewer)\b/i.test(prefix.slice(-25))) continue;
    const iv = toInterval(num, unit, { hedge });
    out.push({ start: a, end: uEnd, numStart: a, numEnd: uEnd, kind: unit ? unit.kind : "number", rel, lo: iv.lo, hi: iv.hi, raw: s.slice(a, uEnd), unit, value: num.value, inTick });
  }
  // number words with an explicit unit or a plural noun: "three retries", "thirty minutes"
  for (const m of s.matchAll(/\b(zero|one|two|three|four|five|six|seven|eight|nine|ten|eleven|twelve|fifteen|twenty|thirty|forty|fifty|sixty|ninety|hundred)\s+([A-Za-z]+)/gi)) {
    const a = m.index;
    if (taken(a, a + m[0].length)) continue;
    const v = NUMBER_WORDS[m[1].toLowerCase()];
    const unit = lookupUnit(m[2]);
    const prefix0 = s.slice(Math.max(0, a - 40), a);
    if (/^(?:hundred|thousand|million|billion|or|and|to)$/i.test(m[2])) continue; // "two thousand", "two or three"
    if (!unit && !/s$/i.test(m[2]) && !/(?:\bis|\bare|\bto|\bof|:)\s*$/i.test(prefix0)) continue; // "three retries"; "is set to two by default"
    if (!unit && /^(of|times|ways|things|days)$/i.test(m[2])) continue;
    const prefix = s.slice(Math.max(0, a - 40), a);
    if (/\b(not|never|no)\b[^.]{0,18}$/i.test(prefix) || /\b(?:few|several|many)\s+$/i.test(prefix)) continue;
    const end = unit ? a + m[0].length : a + m[1].length;
    const iv = toInterval({ value: v, decimals: 0, exponent: 0 }, unit);
    let rel = relationBefore(prefix);
    out.push({ start: a, end, numStart: a, numEnd: a + m[1].length + (unit ? m[0].length - m[1].length : 0), kind: unit ? unit.kind : "number", rel, lo: iv.lo, hi: iv.hi, raw: m[0].slice(0, end - a), unit, value: v, word: true });
  }
  // a unit context for unitless numbers: "in milliseconds", "(ms)", "in seconds"
  const ctx = /\b(?:in|as)\s+(milliseconds|seconds|minutes|hours|days|bytes|kilobytes|megabytes|ms|kb|mb)\b|\((ms|s|seconds|milliseconds|bytes|kb|mb|minutes)\)/i.exec(s);
  if (ctx) {
    const u = lookupUnit(ctx[1] || ctx[2]);
    if (u) for (const m of out) if (m.kind === "number" && m.rel !== "range" && !m.word && !m.unit) {
      const iv = toInterval({ value: m.value, decimals: 0, exponent: 0 }, u);
      Object.assign(m, { kind: u.kind, lo: iv.lo, hi: iv.hi, unit: u, unitFromContext: true });
    }
  }
  return out.sort((x, y) => x.start - y.start);
}

// ------------------------------------------------------------ claims

function applyRel(m) {
  switch (m.rel) {
    case "<=": return { lo: -Infinity, hi: m.hi };
    case "<": return { lo: -Infinity, hi: m.lo, strictHi: true };
    case ">=": return { lo: m.lo, hi: Infinity };
    case ">": return { lo: m.hi, hi: Infinity, strictLo: true };
    default: return { lo: m.lo, hi: m.hi };
  }
}

function tokensWithPositions(sentence) {
  return tokenize(sentence).map((t) => ({ tok: t.tok, start: t.start, end: t.end, raw: t.raw }));
}

/**
 * "`a` × `b` must be less than `c`" or "`a * b` must not exceed 30 seconds": a rule over an expression.
 * Returns {arith, op, lhs:{src, ast}, rhs:{src, ast}, consts} or null. At least one side must contain an
 * operator, every operand must be a code identifier (or a plain number), and the whole side must parse.
 */
function arithmeticRule(rel) {
  const opWord = rel[2].toLowerCase();
  let op = /^(less|shorter|smaller|lower|fewer|below|under|exceed)/.test(opWord) ? "<" : ">";
  if (/not exceed|never exceed|does not exceed/i.test(rel[0])) op = "<=";
  if (rel[3]) op = op === "<" ? "<=" : ">=";
  const consts = {};
  const side = (text, allowQuantity) => {
    const t = text.trim().replace(/[.!;:,]+$/, "");
    for (const m of t.matchAll(/`([^`]+)`/g)) { const ast = parseExpr(m[1]); if (ast && hasOperator(ast)) return { src: m[1].trim(), ast }; }
    const first = t.indexOf("`"), last = t.lastIndexOf("`");
    if (first >= 0 && last > first) {
      const span = t.slice(first, last + 1).replace(/`([^`]+)`/g, " $1 ").replace(/\s+/g, " ").trim();
      const ast = parseExpr(span);
      if (ast && (hasOperator(ast) || ast.op === "var")) return { src: span, ast };
    }
    if (allowQuantity) {
      const q = parseQuantity(t.replace(/^(?:the\s+|a\s+|an\s+)/i, ""));
      if (q && q.kind !== "version" && Number.isFinite(q.lo)) {
        const name = `$${Object.keys(consts).length}`;
        consts[name] = { lo: q.lo, hi: q.hi, kind: q.kind, raw: t };
        return { src: t, ast: { op: "var", name } };
      }
    }
    return null;
  };
  const lhs = side(rel[1], false), rhs = side(rel[4], true);
  if (!lhs || !rhs || !(hasOperator(lhs.ast) || hasOperator(rhs.ast))) return null;
  return { arith: true, op, lhs, rhs, consts };
}

function backtickIdents(sentence) {
  const out = [];
  for (const m of sentence.matchAll(/`([^`]{1,80})`/g)) {
    const name = m[1].trim().split(/\s+/)[0].replace(/^--?/, "").replace(/[=:].*$/, "");
    if (!/^[A-Za-z_][\w.-]*$/.test(name)) continue;
    out.push({ name, start: m.index, end: m.index + m[0].length, tokens: keyTokens(name).tokens, role: keyTokens(name).role });
  }
  // identifiers written in plain text: camelCase, PascalCase with an inner capital, UPPER_SNAKE
  const masked = sentence.replace(/`[^`]*`/g, (x) => " ".repeat(x.length));
  for (const m of masked.matchAll(/\b([a-z]+[A-Z][A-Za-z0-9]*|[A-Z][a-z0-9]+[A-Z][A-Za-z0-9]*|[A-Z][A-Z0-9]*_[A-Z0-9_]+|[a-z][a-z0-9]*(?:_[a-z0-9]+)+)\b/g)) {
    if (/^(JavaScript|TypeScript|GitHub|GitLab|PostgreSQL|MySQL|MongoDB|NodeJS|WebSocket|WebSockets|OAuth|iOS|macOS|YouTube|LinkedIn|PayPal|OpenAPI|GraphQL|PowerShell|VSCode|IntelliJ|JetBrains|DevOps|NoSQL|SQLite|DynamoDB|BigQuery|CloudFlare|DigitalOcean|WordPress|JavaDoc|PyPI|npmJS)$/.test(m[1])) continue;
    // snake_case and camelCase are unmistakably identifiers even without backticks ("**timeout_ms** (default: 30)")
    out.push({ name: m[1], start: m.index, end: m.index + m[1].length, tokens: keyTokens(m[1]).tokens, role: keyTokens(m[1]).role, plain: true, ident: /_/.test(m[1]) && /[a-z]/.test(m[1]) || /^[a-z]+[A-Z]/.test(m[1]) });
  }
  return out;
}

/**
 * Claims from one prose segment.
 * seg: {text, start (offset of text[0] in file), cls, adjacentKey?}
 */
export function claimsFromSegment(seg, file, ctx = {}) {
  const claims = [];
  const relations = [];
  const stats = { sentences: 0, quantitative: 0 };
  const cls = seg.cls || "doc";
  const weight = WEIGHT[cls] ?? 3;
  if (/kintsugi:ignore\b/.test(seg.text) && cls === "comment") return { claims, relations, stats };
  const sens = sentences(seg.text, seg.start).filter((x) => /[A-Za-z]{2}/.test(x.text));
  for (const sen of sens) {
    const s = sen.text;
    if (s.length < 4 || s.length > 600) continue;
    if (!/[A-Za-z]{2}/.test(s)) continue;
    stats.sentences++;
    if (ctx.ignoreRanges && ctx.ignoreRanges.some(([a, b]) => sen.start >= a && sen.start <= b)) continue;
    let mentions = findMentions(s);
    mentions = mentions.filter((m) => !((m.value === 0 || m.value === -1) && (!m.unit || /\b(unlimited|no limit|disables?|disabled|infinite|forever|turn(?:s|ed)? off|never|auto)/i.test(s))));
    { const ex = /`[^`]*\w\s*[*×]\s*\w[^`]*`|`[^`]+`\s*[*×]\s*`[^`]+`/.exec(s); if (ex) mentions = mentions.filter((m) => m.start < ex.index); } // a figure after an expression is its value, not either name's
    if (cls === "comment") {
      if (/\(?\b(?:in|of)\s+(?:nano|micro|milli)?seconds?\b|\bin (?:bytes|ms|ns)\b/i.test(s)) mentions = mentions.filter((m) => m.unitFromContext); // the constant counts in the unit the comment names; a figure in another unit ("one day") cannot be compared with it here
      mentions = mentions.filter((m) => m.unit || (m.value > 1 && !m.word));
      if (mentions.length >= 2) mentions = []; // several figures in one comment sentence: an explanation, not a restatement
    }
    let cat = /(?:\bdefaults?\s+to|\bdefault(?:\s+value)?\s+is|\bdefault:|\bis\s+set\s+to|\bis|=)\s+`(?=[^`]*[A-Za-z0-9])([^`\s]{1,40})`/i.exec(s);
    if (cat && /^\s*(?:,|or\b|and\b|\/|\|)\s*`[^`]+`(?!\s+(?:defaults?|is|are)\b|\s*=)/.test(s.slice(cat.index + cat[0].length))) cat = null; // "is `user`, `admin` or `guest`": the choices
    if (cat && !/^\W*(?:by )?default/i.test(cat[0]) && CONDITION_BEFORE.test(s.slice(0, cat.index))) cat = null;
    const versions = [...s.matchAll(RUNTIME_RE)];
    if (mentions.length || cat || versions.length) stats.quantitative++;
    if (s.trim().endsWith("?")) continue;
    if (SKIP_SENTENCE.some((re) => re.test(s))) continue;
    const toks = tokensWithPositions(s);
    const ticks = backtickIdents(s);
    const explicitKey = ctx.explicitFor ? ctx.explicitFor(sen.start) : null;
    const common = {
      path: file.path, line: lineAt(file.text, sen.start), start: sen.start, end: sen.end, sentence: s,
      masked: maskSentence(s), cls, weight, mentionsDefault: /\bdefault(?:s|ed)?\b/i.test(s),
      toks: toks.map((t) => t.tok), ticks, sentenceCount: sens.length,
      adjacentKey: seg.adjacentKey && mentions.length <= 1 && !EXPLANATORY.test(s) ? seg.adjacentKey : null, adjacentLine: seg.adjacentLine ?? null, explicitKey,
    };
    const usedVersionSpans = [];
    const projectLevel = cls === "answer" || /(^|\/)(readme|install|installation|getting[-_]?started|quick[-_]?start|requirements?|setup|prerequisites|index|introduction|overview)[^/]*$/i.test(file.path) || /\bthis (library|package|project|module|tool|app|application|plugin|sdk|cli|crate|gem)\b/i.test(s);
    for (const v of (cls === "comment" || !projectLevel) ? [] : versions) {
      const rt = RUNTIME_NAME[v[1].toLowerCase()];
      if (FEATURE_OF_VERSION.test(s.slice(v.index + v[0].length)) || OTHER_SUBJECT.test(s)) continue;
      if (!rt || (v[1] === "go" || (/^go$/i.test(v[1]) && v[1] !== "Go"))) continue;
      if (!REQUIRE_WORDS.test(s.replace(/`[^`]*`/g, " ")) && !(v[3] && s.length < 90)) continue;
      const span = versionSpan(v[2]);
      if (!span) continue;
      const a = sen.start + v.index + v[0].indexOf(v[2]);
      usedVersionSpans.push([v.index, v.index + v[0].length]);
      claims.push({ ...common, id: `${file.path}:${a}`, kind: "version", rel: "=", lo: span.lo, hi: span.hi, raw: v[2], numStart: a, numEnd: a + v[2].length, explicitKey: `runtime.${rt}.min`, versionRuntime: rt, requirement: cls === "answer" || (statesRequirement(s, v, versions) && !/\d\.x\b/.test(file.path) && !/contribut|develop|hacking|from source|building|local setup|breaking|changes? in|migrat|upgrad|release|version \d|history/i.test((ctx.sectionAt && ctx.sectionAt(sen.start)) || "")) });
    }
    for (const m of mentions) {
      if (usedVersionSpans.some(([x, y]) => m.start >= x && m.start < y)) continue;
      const pos = toks.findIndex((t) => t.start >= m.end);
      const before = toks.filter((t) => t.end <= m.start).length;
      const nextTok = !m.unit && pos >= 0 ? toks[pos] : null;
      const named = ticks.filter((t) => (!t.plain || t.ident) && t.end <= m.start && !/=/.test(s.slice(t.start, t.end))).pop();
      if (named && /\bdefaults?\b/i.test(s.slice(named.end)) && mentions.filter((x) => x.start > named.end).length > 1 && !/\bdefaults?\b[^,;()]{0,16}$/i.test(s.slice(named.end, m.start)) && !/^[^,;()]{0,12}\bby default\b/i.test(s.slice(m.end)) && !ticks.some((t) => !t.plain && t !== named && t.start > named.end)) continue; // "an integer from 1 to 9, default 5": only the default is the value
      const subject = named && STATES_VALUE.test(s.slice(named.end, m.start)) ? about(ownerOf(ticks, named, s, m)) : listItem(ticks, s, m) || forName(ticks, s, m);
      claims.push({
        ...common, nounAfter: nextTok && nextTok.start - m.end <= 2 ? nextTok.tok : null,
        id: `${file.path}:${sen.start + m.numStart}`, kind: m.kind, rel: m.rel, ...applyRel(m), claimLo: m.lo, claimHi: m.hi,
        raw: m.raw, unit: m.unit, value: m.value, numStart: sen.start + m.numStart, numEnd: sen.start + m.numEnd,
        mentionPos: before, mentionNext: pos, inTick: !!m.inTick, figures: mentions.length, word: !!m.word, ...subject,
      });
    }
    const rel = (cls === "doc" || cls === "note") && (/\b(?:must|should|shall|has to|have to|needs? to|always|never)\b|(?:^|\s)(?:<|<=|>|>=)\s/i.test(s) || /`[^`]+`\s+(?:is\s+|are\s+)?(?:(?:greater|less|longer|shorter|larger|smaller|higher|lower|fewer)\s+than(?:\s+or\s+equal\s+to)?)\s+`[^`]+`/i.test(s)) ? RELATION_RE.exec(s) : null; // without a modal, only "`a` is greater than `b`"
    const arith = rel && rel[1].trim() && rel[4].trim() ? arithmeticRule(rel) : null;
    if ((arith || rel) && /\b(?:when|whenever|if|unless|raises?|throws?|fails?|rejects?|errors?)\b/i.test(rel[1])) { /* "raises … when a is less than b" describes a check, not a rule */ }
    else if (arith) {
      relations.push({ id: `${file.path}:${sen.start}:rule`, path: file.path, line: common.line, start: sen.start, end: sen.end, sentence: s, cls, weight, ...arith });
    } else if (rel && rel[1].trim() && rel[4].trim() && !/\b(?:plus|minus|sum of|twice)\b|\b(?:half|double)\b(?!-)|\d\s*[x×]|\d+\s+times\b|\btimes\s+\d/i.test(s)) {
      const opWord = rel[2].toLowerCase();
      let op = /^(less|shorter|smaller|lower|fewer|below|under|exceed)/.test(opWord) ? "<" : ">";
      if (/not exceed|never exceed|does not exceed/i.test(rel[0])) op = "<=";
      if (rel[3]) op = op === "<" ? "<=" : ">=";
      const leftEnd = rel.index + rel[1].length;
      const rightStart = rel.index + rel[0].lastIndexOf(rel[4]);
      relations.push({
        id: `${file.path}:${sen.start}:rel`, path: file.path, line: common.line, start: sen.start, end: sen.end, sentence: s, cls, weight, op,
        left: { toks: toks.filter((t) => t.end <= leftEnd).map((t) => t.tok), ticks: ticks.filter((t) => t.end <= leftEnd) },
        right: { toks: toks.filter((t) => t.start >= rightStart).map((t) => t.tok), ticks: ticks.filter((t) => t.start >= rightStart) },
      });
    }
    if (cat && !mentions.some((m) => m.inTick && m.start >= cat.index)) {
      const value = cat[1].replace(/^["']|["']$/g, "");
      const a = sen.start + cat.index + cat[0].lastIndexOf(value);
      const isKey = ticks.some((t) => t.name === value) && /[A-Z_]{3,}/.test(value) && value === value.toUpperCase();
      if (!isKey && !parseQuantity(value) && !/^(null|undefined|none|nil|true|false|yes|no)$/i.test(value)) {
        const valueStart = cat.index + cat[0].lastIndexOf("`" + cat[1]);
        claims.push({
          ...common, id: `${file.path}:${a}`, kind: "enum", rel: "=", value, raw: value, numStart: a, numEnd: a + value.length,
          ticks: ticks.filter((t) => t.start !== valueStart), mentionPos: toks.filter((t) => t.end <= valueStart).length,
        });
      }
    }
  }
  return { claims, relations, stats };
}

/** The figure states the value of one named option; the rest of the sentence is about something else. */
function about(tick) { return { ticks: [tick], toks: [...tick.tokens], subject: tick, mentionPos: tick.tokens.length, explicitKey: tick.name }; } // keyed like a table row

/** "`size-max` is the upper bound on `size` (default `20`)": a closing default belongs to the sentence's subject. */
function ownerOf(ticks, named, s, m) {
  const first = ticks.find((t) => !t.plain);
  return first && first !== named && /^\W*$/.test(s.slice(0, first.start)) && /^\s+is\b/.test(s.slice(first.end)) && /\(\s*defaults?\b[^()]*$/i.test(s.slice(0, m.start)) && /^`?\s*\)\s*\.?$/.test(s.slice(m.end)) ? first : named;
}

/** "`--http-listen-port`: address for metrics (default: 9090)": an option list item. */
function listItem(ticks, s, m) {
  const first = ticks.find((t) => !t.plain || t.ident);
  return first && first.end <= m.start && /^\W*$/.test(s.slice(0, first.start)) && /^\s*(?:[:—–-]|\()/.test(s.slice(first.end)) && /\bdefaults?\b(?:\s+(?:is|to|value|of))*\s*[:=]?\s*["'`(:]*$/i.test(s.slice(first.end, m.start)) ? about(first) : null;
}

/** "`3MB` for `per_stream_rate_limit` and `15MB` for `per_stream_rate_limit_burst`" */
function forName(ticks, s, m) {
  const next = ticks.find((t) => !t.plain && t.start >= m.end);
  return next && /^`?\s+(?:for|as)\s+(?:the\s+)?$/.test(s.slice(m.end, next.start)) ? about(next) : null;
}

/** Claims from Markdown option tables: | `timeout` | `30s` | ... with a Default/Value column. */
export function tableClaims(table, file, cls) {
  const claims = [];
  const rows = table.text.split("\n").filter((r) => r.trim());
  if (rows.length < 3) return claims;
  // an escaped pipe is text: `'trailing'` \| `'leading'`
  const cells = (r) => r.replace(/(?<!\\)((?:\\\\)*)\\\|/g, "$1\u0001\u0001").trim().replace(/^\|/, "").replace(/\|$/, "").split("|").map((c) => c.replace(/\u0001\u0001/g, "\\|")); // "\\|" ends a cell; "\|" does not
  const header = cells(rows[0]).map((c) => c.trim().toLowerCase());
  let vIdx = header.findIndex((h) => /\b(default|value)\b/.test(h));
  if (vIdx < 0) return claims;
  let nIdx = header.findIndex((h) => /^(name|option|key|setting|variable|env|environment variable|parameter|param|field|property|flag|config|argument)s?\b/.test(h));
  if (nIdx < 0) nIdx = 0;
  if (nIdx === vIdx) return claims;
  const uIdx = header.findIndex((h) => /^units?$/.test(h));
  const isDefault = /default/.test(header[vIdx]);
  const starts = []; // rows come from masked text of the same length, so positions add up exactly
  let at = table.start;
  for (const line of table.text.split("\n")) { if (line.trim()) starts.push(at); at += line.length + 1; }
  for (let r = 0; r < rows.length; r++) {
    const rowText = rows[r];
    const rowStart = starts[r];
    if (r < 2) continue;
    const cs = cells(rowText);
    if (cs.length <= Math.max(nIdx, vIdx)) continue;
    const nameCell = cs[nIdx], valueCell = cs[vIdx];
    const dotted = /^\s*((?:`[^`]+\.`\s*)+`[^`]+`)\s*$/.exec(nameCell); // `http2.` `maxConcurrentStreams`
    const nm = (dotted && [null, dotted[1].replace(/[`\s]/g, "")]) || /`([^`]+)`/.exec(nameCell) || /^\s*([A-Za-z_][\w.-]*)\s*$/.exec(nameCell);
    if (!nm) continue;
    const name = nm[1].replace(/^--?/, "").replace(/[=\s].*$/, "");
    const kt = keyTokens(name);
    if (!kt.tokens.length) continue;
    const vm = /^\s*`([^`]+)`(?=\s*(?:\[\d+\]|\d{1,2}(?=\s*$)|\*+|\([^)]*\))*\s*$)/.exec(valueCell) || /^\s*([^\s|][^|]*?)\s*$/.exec(valueCell); // "`30s` [1]" and "`30s` *" keep their value
    if (!vm) continue;
    let vtext = vm[1].trim().replace(/^["']|["']$/g, "");
    const unitCell = uIdx >= 0 ? (cs[uIdx] || "").trim() : "";
    if (unitCell && /^\d/.test(vtext) && !/[A-Za-z]/.test(vtext)) vtext = `${vtext} ${unitCell}`;
    const hint = kindHint(kt.tokens, kt.raw);
    const q = parseQuantity(vtext, { hint }) || parseQuantity(vtext.replace(/\s*\(.*\)$/, ""), { hint });
    const cellStart = rowStart + rowText.indexOf(valueCell, rowText.indexOf("|", rowText.indexOf(nameCell) + nameCell.length - 1));
    const a = cellStart + valueCell.indexOf(vm[1]);
    const base = {
      id: `${file.path}:${a}`, path: file.path, line: lineAt(file.text, rowStart), start: rowStart, end: rowStart + rowText.length,
      sentence: rowText.trim(), masked: maskSentence(rowText), cls: cls === "answer" ? "answer" : "table", weight: cls === "answer" ? WEIGHT.answer : WEIGHT.table, mentionsDefault: isDefault,
      toks: [], ticks: [], explicitKey: name, rel: "=", raw: vm[1], numStart: a, numEnd: a + vm[1].length,
    };
    if (q && (q.value === 0 || q.value === -1)) continue; // off, auto or unlimited
    if (q) {
      let { kind, lo, hi } = q;
      const desc = cs.filter((_, i) => i !== nIdx && i !== vIdx).join(" ");
      if (kind === "number") {
        const u = (/\b(?:in\s+)?(milliseconds|seconds|minutes|bytes|megabytes|ms)\b/i.exec(desc) || /\(?\bin (KB|MB|GB|KiB|MiB|GiB)\b/.exec(desc) || [])[1] || kt.unitHint;
        const unit = u && lookupUnit(u, { compact: true });
        if (unit) { kind = unit.kind; lo *= unit.factor; hi *= unit.factor; }
        else if (hint === "time" || hint === "data") { kind = hint; base.scales = hint === "time" ? [1, 1e-3, 60] : [1]; }
      }
      claims.push({ ...base, kind, lo, hi, claimLo: lo, claimHi: hi, unit: q.unit, value: q.value });
    } else if (isDefault && /^[A-Za-z][\w.:/@+-]{0,39}$/.test(vtext) && !/^(none|nil|null|n\/a|-|undefined|required|yes|no|true|false)$/i.test(vtext)) {
      claims.push({ ...base, kind: "enum", value: vtext });
    }
  }
  return claims;
}

/** Frontmatter and inline fields (key:: value) become explicitly keyed claims. */
export function fieldClaims(file, fm, { page = false } = {}) {
  const claims = [];
  const make = (key, raw, start, end, cls) => {
    const kt = keyTokens(key);
    const segs = key.toLowerCase().split(".");
    if (!kt.tokens.length || segs.some((x) => FM_SKIP.has(x)) || /^(menu|params|sidebar|nav|seo|og|cascade|build|outputs|resources|meta|social)$/.test(segs[0])) return;
    const hint = kindHint(kt.tokens);
    const q = parseQuantity(raw, { hint });
    const base = { id: `${file.path}:${start}`, path: file.path, line: lineAt(file.text, start), start, end, sentence: `${key}: ${raw}`, masked: maskSentence(`${key}: ${raw}`), cls, weight: WEIGHT[cls], mentionsDefault: false, toks: [], ticks: [], explicitKey: key, rel: "=", raw, numStart: start, numEnd: end, pageMeta: page && cls === "frontmatter" };
    if (q) {
      let { kind, lo, hi } = q;
      if (kind === "number" && kt.unitHint) { const u = lookupUnit(kt.unitHint, { compact: true }); if (u) { kind = u.kind; lo *= u.factor; hi *= u.factor; } }
      claims.push({ ...base, kind, lo, hi, claimLo: lo, claimHi: hi, unit: q.unit, value: q.value });
    } else if (/^[A-Za-z][\w.:/@+-]{0,39}$/.test(raw)) claims.push({ ...base, kind: "enum", value: raw });
  };
  if (fm) {
    for (const e of parseYamlEntries(fm.text)) {
      if (e.type === "null" || e.type === "bool" || e.flow || e.path.includes("[]")) continue;
      make(e.path.join("."), String(e.raw), fm.start + e.start, fm.start + e.end, "frontmatter");
    }
  }
  for (const m of file.text.matchAll(/^[ \t]*(?:[-*][ \t]+)?([A-Za-z][\w -]{0,40}?)::[ \t]+([^\n]+?)[ \t]*$/gm)) { // "key:: value"; `StatusCode::OK` is a path
    const s = m.index + m[0].lastIndexOf(m[2]);
    make(m[1].trim(), m[2], s, s + m[2].length, "field");
  }
  for (const m of file.text.matchAll(/\[([A-Za-z][\w -]{0,40}?)::\s+([^\]\n]+?)\s*\]/g)) {
    const s = m.index + m[0].lastIndexOf(m[2]);
    make(m[1].trim(), m[2], s, s + m[2].length, "field");
  }
  return claims;
}

/** Directives in HTML comments: kintsugi:ignore (next sentence), kintsugi:ignore-file, kintsugi: KEY (bind next sentence). */
export function directiveContext(directives, text) {
  const ignore = [];
  const binds = [];
  let ignoreFile = false;
  for (const d of directives) {
    if (/^kintsugi:ignore-file\b/.test(d.body)) ignoreFile = true;
    else if (/^kintsugi:ignore\b/.test(d.body)) {
      const next = text.indexOf("\n\n", d.end);
      ignore.push([d.end, next < 0 ? text.length : next]);
    } else {
      const m = /^kintsugi:\s*([A-Za-z_][\w.-]*)$/.exec(d.body);
      if (m) binds.push({ from: d.end, to: d.end + 400, key: m[1] });
    }
  }
  return {
    ignoreFile,
    ignoreRanges: ignore,
    explicitFor: (pos) => { const b = binds.find((x) => pos >= x.from && pos <= x.to); return b ? b.key : null; },
  };
}

export { WEIGHT };
