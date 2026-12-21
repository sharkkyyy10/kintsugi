// Route a file to the right extractor. Pure: callers pass {path, text}.

import { parseJsonEntries, parseYamlEntries, parseTomlEntries, parseKeyValueEntries, entriesToFacts, manifestFacts } from "./extract-config.mjs";
import { extractCode, CODE_EXT } from "./extract-code.mjs";
import { documentedDefaults, declaredDefaults, schemaDefaults } from "./extract-defaults.mjs";
import { maskMarkdown, maskTex, maskRst, claimsFromSegment, tableClaims, fieldClaims, directiveContext } from "./extract-prose.mjs";

export const MAX_BYTES = 512 * 1024;

const SKIP_DIRS = /(^|\/)(node_modules|\.git|dist|build|out|vendor|target|coverage|\.next|\.nuxt|\.svelte-kit|__pycache__|\.venv|venv|env|\.tox|\.mypy_cache|\.pytest_cache|\.idea|\.vscode|bower_components|third_party|Pods|DerivedData|\.gradle|\.cache|\.turbo|\.obsidian|\.trash|\.kintsugi)(\/|$)/;
const TEST_PATH = /(^|\/)(tests?|__tests__|__mocks__|mocks?|stubs?|specs?|testdata|test-data|testutils?|fixtures?|fuzz|e2e|examples?|samples?|benchmarks?|bench|demo|playground|[\w-]+-tests?|integration[-_]tests?|client-dist|[\w-]*conformance[\w-]*|(?:http|io|fs|sync|quick|net|slog|log|logql|db|sql|redis|mock|fake|integ|api|unit|smoke|self|func|load|perf|stress|accept|golden)tests?)(\/|$)|\.(test|spec)\.[a-z]+$|_test\.(go|py)$|(^|\/)test_[^/]+\.py$|(^|\/)tests?\.(?:m?[jt]s|py)$|\.(?:tst|test-d)\.[jt]sx?$|(^|\/)conftest\.py$/i;
/** integration/ holds integration tests in code; its docs are still docs. */
const INTEGRATION_DIR = /(^|\/)integration\//i;
const DOCISH = (path) => /\.(md|markdown|mdx|rst|txt|adoc|asciidoc|tex)$/i.test(path) || !/\./.test(path.split("/").pop());
const HISTORY_DOC = /(^|\/)[^/]*(CHANGELOG|CHANGES|HISTORY|RELEASE[-_ ]?NOTES|MIGRATION|UPGRADING|UPGRADE[-_]GUIDE|NEWS|ANNOUNCE|WHATS?[-_]?NEW|UPGRADE\.|MIGRATE[-_]TO)[^/]*$|(^|\/)(NEWS|RELEASES?|AUTHORS|CONTRIBUTORS|LICENSE|LICENCE|COPYING|NOTICE|CODE_OF_CONDUCT|SECURITY)([.-][^/]*)?$/i;
const HISTORY_DIR = /(^|\/)(news|release[-_]?notes?|changelogs?|whats[-_]?new|upgrad(?:e|ing))\//i;
/** Parser tables, protocol stubs and bindings: their constants are nobody's settings. */
const MACHINE_PATH = /(\.pb(\.\w+)?\.go|\.y\.go|_pb2(_grpc)?\.py|\.gen\.\w+|_gen\.go|_generated\.\w+|(^|\/)zz_generated[^/]*|bindata\.go)$|(^|\/)[^/]*(api|code)?-?generated\//i;
const MACHINE_HEADER = /\bCode generated\b[^\n]*DO NOT EDIT|@generated\b/;
/** Configs that show one setup (a scenario, a CI job, a dashboard, a sample inside the docs), not the defaults. */
const INSTANCE_DIR = /(^|\/)(ci|scenarios?|dev|local|hack|sandbox|dashboards?|testing|contrib|quick[-_]?starts?|tutorials?|samples?(?:[-_]\w+)?|examples?(?:[-_]\w+)?|[\w-]*[-_]fixtures?|docs?|documentation)\//i;
/** Settings of linters, bundlers and coverage tools: nobody documents them as the project's own. */
const TOOL_CONFIG = /(^|\/)(\.(?!nvmrc$)[\w-]+rc(\.\w+)?|\.(?!env|nvmrc|node-version|python-version|tool-versions)[\w-]+\.(json|ya?ml|toml|ini|cfg)|(tsconfig|jsconfig|renovate|codecov|mkdocs|netlify|vercel|turbo|lerna|nx|typedoc|jest\.config|biome|deno|manifest)[^/]*\.(json|ya?ml|toml)|(tox|setup|pytest|mypy)\.(ini|cfg))$/i;
const CONFIG_EXT = new Set(["json", "jsonc", "yml", "yaml", "toml", "ini", "cfg", "properties"]);
const TRANSLATION = /(^|\/)(docs?|documentation|website|site|content|i18n|locales?)\/(?:[^/]+\/)*?(zh|zh-cn|zh-tw|zh-hans|zh-hant|cn|es|fr|ja|jp|ko|kr|de|pt|pt-br|ru|it|tr|uk|pl|id|vi|ar|fa|he|hi|th|nl|cs|sv|da|fi|no|nb|el|hu|ro|bg|sr|hr|sk|sl|ms|bn|ta|ur)(\/|$)/i;
const TEMPLATES = /(^|\/)\.github\/(ISSUE_TEMPLATE|PULL_REQUEST_TEMPLATE|DISCUSSION_TEMPLATE)(\/|\.md$)|(^|\/)\.github\/(pull_request_template|PULL_REQUEST_TEMPLATE)\.md$|(^|\/)\.github\/FUNDING\.yml$/i;
const LOCKFILE = /(^|\/)(package-lock\.json|npm-shrinkwrap\.json|yarn\.lock|pnpm-lock\.yaml|bun\.lockb?|Cargo\.lock|poetry\.lock|Pipfile\.lock|composer\.lock|Gemfile\.lock|go\.sum|uv\.lock|flake\.lock|deno\.lock|packages\.lock\.json)$/;
const SECRET = /(^|\/)(\.env(\.(local|development|production|staging|test)(\.local)?)?|\.npmrc|\.pypirc|\.netrc|id_rsa[^/]*|.*\.pem|.*\.key|credentials(\.json)?|secrets?\.(json|ya?ml|toml))$/i;
const ENV_TEMPLATE = /(^|\/)\.env\.(example|sample|template|dist|defaults)$/i;
const MANIFEST = /(^|\/)(package\.json|go\.mod|pyproject\.toml|Cargo\.toml|\.nvmrc|\.node-version|\.python-version|\.tool-versions|Dockerfile[^/]*|[^/]+\.dockerfile)$/i;

/** Decide how to read a path. Returns {type, cls?} or {type:"skip", reason}. */
export function classify(path) {
  if (path === ".kintsugi/rules.md") return { type: "markdown", rules: true };
  if (SKIP_DIRS.test(path)) return { type: "skip", reason: "dir" };
  if (/(^|\/)\.(?!github\/|kintsugi\/)[^/]+\//.test(path)) return { type: "skip", reason: "dir" }; // .changeset/, .claude/, .devcontainer/: tooling
  if (TOOL_CONFIG.test(path)) return { type: "skip", reason: "tooling" };
  if (LOCKFILE.test(path)) return { type: "skip", reason: "lockfile" };
  if (SECRET.test(path) && !ENV_TEMPLATE.test(path)) return { type: "skip", reason: "secret" };
  if ((HISTORY_DOC.test(path) || HISTORY_DIR.test(path)) && DOCISH(path)) return { type: "skip", reason: "history" }; // cmd/upgrade.go is code
  if (MACHINE_PATH.test(path)) return { type: "skip", reason: "generated" };
  if (TRANSLATION.test(path)) return { type: "skip", reason: "translation" };
  if (TEMPLATES.test(path)) return { type: "skip", reason: "template" };
  if (/\.min\.(js|css)$/.test(path) || /\.(map|snap)$/.test(path)) return { type: "skip", reason: "generated" };
  const isTest = TEST_PATH.test(path) || (INTEGRATION_DIR.test(path) && !DOCISH(path));
  const base = path.split("/").pop();
  const ext = (base.includes(".") ? base.split(".").pop() : "").toLowerCase();
  const docLike = /(^|\/)(docs?|documentation|wiki|guides?|manual|handbook|site\/content|website\/docs|content)\//i.test(path) || /^readme/i.test(base) || /^(CONTRIBUTING|INSTALL|USAGE|CONFIGURATION|CONFIG|DEPLOY(MENT)?|OPERATIONS|FAQ|ARCHITECTURE|DESIGN)\b/i.test(base);
  if (isTest && ["md", "markdown", "mdx", "tex", "rst", "adoc", "txt"].includes(ext)) return { type: "skip", reason: "test" };
  if (["md", "markdown", "mdx"].includes(ext)) return { type: "markdown", cls: docLike || !path.includes("/") ? "doc" : "note", isTest };
  if (ext === "tex") return { type: "tex", cls: "doc", isTest };
  if (ext === "rst" || ext === "adoc" || ext === "asciidoc") return { type: "rst", cls: "doc", isTest };
  if (ext === "txt" && docLike) return { type: "rst", cls: "doc", isTest };
  if (isTest) return { type: "skip", reason: "test" };
  if (MANIFEST.test(path) || /^\.github\/workflows\/.+\.ya?ml$/.test(path)) return { type: "manifest", sub: ext, isTest };
  if (CODE_EXT[ext]) return { type: "code", lang: CODE_EXT[ext] };
  if (CONFIG_EXT.has(ext) && INSTANCE_DIR.test(path)) return { type: "skip", reason: "example" };
  if (ENV_TEMPLATE.test(path)) return { type: "env" };
  if (ext === "json" || ext === "jsonc") return { type: "json", data: /(^|\/)(results?|metrics|outputs?|evals?|reports?)\//i.test(path) };
  if (ext === "yml" || ext === "yaml") return { type: "yaml" };
  if (ext === "toml") return { type: "toml" };
  if (ext === "ini" || ext === "cfg" || ext === "properties" || ext === "editorconfig") return { type: "ini" };
  return { type: "skip", reason: "type" };
}

const configLike = (path) => /(^|\/)(config|configs|conf|settings|deploy|deployment|k8s|kubernetes|helm|charts?|\.github)\//i.test(path) || /(config|settings|defaults?|values|application|appsettings|compose)[^/]*\.(json|ya?ml|toml|ini|properties)$/i.test(path) || !path.includes("/");
/** One deployment among many: deep in the tree, or named as a local or multi-tenant variant. */
const instanceLike = (path) => !defaultsLike(path) && (path.split("/").length > 3 || /(^|[/._-])(local|multi-?tenant|multi|samples?|examples?)([._-][^/]*)?$/i.test(path)); // not locale.yaml, multipart.yaml, resample.yaml
const defaultsLike = (path) => /default/i.test(path) || /(^|\/)values\.ya?ml$/.test(path) || /\.env\.(example|sample|template|dist|defaults)$/i.test(path);

/**
 * Extract everything from one file.
 * Returns {path, type, facts, claims, stats:{sentences, quantitative}}.
 */
export function extractFile(file) {
  const c = file.as === "answer" ? { type: "markdown", cls: "answer" } : classify(file.path);
  const empty = { path: file.path, type: c.type, facts: [], claims: [], relations: [], stats: { sentences: 0, quantitative: 0 } };
  if (c.type === "skip" || file.text.length > MAX_BYTES || file.text.includes("\u0000")) return empty;
  if (c.type === "code" && MACHINE_HEADER.test(file.text.slice(0, 2000))) return empty;
  const out = { ...empty, facts: [], claims: [], relations: [] };
  const addSeg = (seg, ctx) => {
    const r = claimsFromSegment(seg, file, ctx);
    out.claims.push(...r.claims);
    out.relations.push(...r.relations);
    out.stats.sentences += r.stats.sentences;
    out.stats.quantitative += r.stats.quantitative;
  };
  try {
    switch (c.type) {
      case "markdown": {
        const mm = maskMarkdown(file.text);
        const ctx = directiveContext(mm.directives, file.text);
        // the heading a sentence sits under ("Contributing", "Development") says whose requirement it states
        const heads = [];
        { let fence = null, at = 0; // a "# comment" inside a code fence is not a heading
          for (const line of file.text.split("\n")) {
            const f = /^\s*(```|~~~)/.exec(line);
            if (f) fence = fence === f[1] ? null : fence || f[1];
            else if (!fence) { const h = /^\s{0,3}#{1,6}\s+(.+)$/.exec(line); if (h) heads.push({ at, text: h[1] }); }
            at += line.length + 1;
          } }
        ctx.sectionAt = (pos) => { let h = null; for (const x of heads) { if (x.at > pos) break; h = x.text; } return h; };
        if (ctx.ignoreFile) return empty;
        out.claims.push(...fieldClaims(file, mm.frontmatter, { page: c.cls === "doc" }));
        for (const t of mm.tables) {
          const rows = tableClaims(t, file, c.cls);
          out.claims.push(...rows);
          out.stats.quantitative += rows.length; // a table row that states a value counts like a sentence that does
          out.stats.sentences += rows.length;
        }
        addSeg({ text: mm.masked, start: 0, cls: c.cls }, ctx);
        break;
      }
      case "tex": addSeg({ text: maskTex(file.text).masked, start: 0, cls: "doc" }); break;
      case "rst": addSeg({ text: maskRst(file.text).masked, start: 0, cls: "doc" }); break;
      case "code": {
        const r = extractCode(file, c.lang);
        out.facts.push(...r.facts);
        const seen = new Set(r.facts.map((f) => `${f.line}:${f.key}`));
        out.facts.push(...declaredDefaults(file, c.lang).filter((f) => !seen.has(`${f.line}:${f.key}`)));
        for (const seg of r.segments) addSeg(seg);
        // "@default 10000" and ":param timeout: … (default: 30)" state the default of a named option
        const documented = documentedDefaults(file, c.lang);
        if (documented.length) {
          const at = new Set(documented.map((d) => d.numStart));
          const counted = new Set(out.claims.filter((x) => at.has(x.numStart)).map((x) => x.numStart));
          out.claims = out.claims.filter((x) => !at.has(x.numStart));
          out.claims.push(...documented);
          const added = documented.filter((d) => !counted.has(d.numStart)).length;
          out.stats.quantitative += added;
          out.stats.sentences += added;
        }
        break;
      }
      case "manifest": {
        out.facts.push(...manifestFacts(file));
        const base = file.path.split("/").pop();
        if (/^Dockerfile/i.test(base)) {
          const envs = [];
          for (const m of file.text.matchAll(/^ENV\s+([A-Z_][A-Z0-9_]*)[=\s]+("?)([^"\s]+)\2/gm)) {
            const s = m.index + m[0].lastIndexOf(m[3]);
            envs.push({ path: [m[1]], raw: m[3], start: s, end: s + m[3].length, type: /^\d/.test(m[3]) ? "number" : "string" });
          }
          out.facts.push(...entriesToFacts(envs, file, "config", { isDefault: true }));
        }
        break;
      }
      case "env": out.facts.push(...entriesToFacts(parseKeyValueEntries(file.text), file, "config", { isDefault: true })); break;
      case "json": { const e = parseJsonEntries(file.text); out.facts.push(...entriesToFacts(e, file, c.data ? "data" : "config", { enums: configLike(file.path), isDefault: defaultsLike(file.path) }), ...schemaDefaults(e, file)); break; }
      case "yaml": { const e = parseYamlEntries(file.text); out.facts.push(...entriesToFacts(e, file, "config", { enums: configLike(file.path), isDefault: defaultsLike(file.path) }), ...schemaDefaults(e, file)); break; }
      case "toml": out.facts.push(...entriesToFacts(parseTomlEntries(file.text), file, "config", { enums: configLike(file.path), isDefault: defaultsLike(file.path) })); break;
      case "ini": out.facts.push(...entriesToFacts(parseKeyValueEntries(file.text, { sections: true }), file, "config", { enums: configLike(file.path), isDefault: defaultsLike(file.path) })); break;
    }
  } catch (err) {
    out.error = String(err && err.message || err);
  }
  for (const f of out.facts) {
    f.id = `${f.path}:${f.start}`;
    if (f.cls === "config" && !f.qkey && instanceLike(f.path)) f.instance = true;
  }
  return out;
}
