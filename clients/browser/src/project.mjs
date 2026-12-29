// The project the extension mends against: a public GitHub repository, or files dropped from disk.
// Kept in chrome.storage.local with the tree sha, so a repository is read once per change.
import { classify } from "../../../core/index.mjs";

export const MAX_FILES = 400;

/** Read up to MAX_FILES eligible files of a public repository. fetchImpl is injectable for tests. */
export async function readRepository(repo, { fetchImpl = fetch, onStep = () => {} } = {}) {
  const clean = String(repo).trim().replace(/^https?:\/\/github\.com\//, "").replace(/\.git$/, "").replace(/\/$/, "");
  if (!/^[\w.-]+\/[\w.-]+$/.test(clean)) throw new Error("Give the repository as owner/name.");
  const api = `https://api.github.com/repos/${clean}`;
  const meta = await fetchImpl(api).then((r) => { if (!r.ok) throw new Error(r.status === 404 ? "That repository was not found or is private." : r.status === 403 ? "GitHub's hourly limit for anonymous requests is used up. Try again later." : `GitHub answered ${r.status}.`); return r.json(); });
  const branch = meta.default_branch;
  const tree = await fetchImpl(`${api}/git/trees/${encodeURIComponent(branch)}?recursive=1`).then((r) => r.json());
  const wanted = (tree.tree || []).filter((t) => t.type === "blob" && t.size <= 200000 && classify(t.path).type !== "skip");
  const rank = (p) => { const c = classify(p).type; return c === "markdown" || c === "rst" ? 0 : c === "manifest" ? 1 : c === "code" ? 3 : 2; };
  wanted.sort((a, b) => rank(a.path) - rank(b.path) || a.path.length - b.path.length);
  const pick = wanted.slice(0, MAX_FILES), files = [], queue = [...pick];
  let done = 0;
  await Promise.all(Array.from({ length: 8 }, async () => {
    while (queue.length) {
      const t = queue.shift();
      const res = await fetchImpl(`https://raw.githubusercontent.com/${clean}/${encodeURIComponent(branch)}/${t.path.split("/").map(encodeURIComponent).join("/")}`);
      if (res.ok) files.push({ path: t.path, text: await res.text() });
      onStep(++done, pick.length);
    }
  }));
  return { repo: clean, branch, sha: tree.sha || null, files, total: wanted.length };
}
