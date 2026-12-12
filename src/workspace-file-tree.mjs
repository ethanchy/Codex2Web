// ChatGPT Desktop 26.1120.6357.0. The Files tab's Git comparison and
// workspace directory listing have independent queries and lifetimes.
export const fileTreeChunk = 'assets/async/265808.d29698a04a.js';
const comparisonTreeChunk = 'assets/async/231582.066d5ab801.js';
export const fileTreeVariant = 'workspace-tree-1';

export function fileTreeChunkFor(fingerprint, archive) {
  const chunk = fingerprint === '04d37431e2ee593292e3' ? comparisonTreeChunk : fileTreeChunk;
  return archive.entry('webview/' + chunk) ? chunk : null;
}

export function fileTreeImports(base, chunk = fileTreeChunk) {
  const asset = '/' + chunk;
  const variant = asset + '?c2w=' + fileTreeVariant;
  return Object.fromEntries([asset, '/codex/' + chunk, base + chunk].map(url => [url, variant]));
}

export function renderTreeWhileGitLoads(bytes, chunk = fileTreeChunk) {
  const source = bytes.toString('utf8');
  if (chunk === comparisonTreeChunk) {
    // 26.1209 moved the loading gate into lvap. Its null state already
    // renders the official directory view; undefined means Git is pending.
    const anchor = 'let d=void 0===u?p:u;if(void 0===d||void 0===u&&h?.showChanges&&null!=h.comparisonTarget&&null!=d&&!tr(d.comparison,h.comparisonTarget))return null;';
    if (!source.includes('lvap(t,e,i){') || !source.includes('u=(0,l._U)(tn,h)') ||
        !source.includes('(0,n.jsx)(x.b,{...o,includeHidden:!0})') || !source.includes(anchor) ||
        source.indexOf(anchor) !== source.lastIndexOf(anchor)) return bytes;
    // Only an initial, normal workspace tree may fall back. Preserve stale
    // data, explicit change views, overview and last-turn comparisons.
    return Buffer.from(source.replace(anchor, anchor.replace(';if(', ';if(void 0===d&&o&&!o.isOverview&&!o.showChanges&&o.comparisonTarget?.source!=="last-turn")d=null;if(')));
  }
  const waitForGit = 'if(r?.source!=="last-turn"&&(X?.isPending&&(X.isEnabled||X.isFetching)||null!=Y&&(void 0===r||et?.isPending)))';
  const original = waitForGit + 'return null;';
  // Reuse this module's normal unadorned tree, including its own loading,
  // empty, and error states and the official selection/expansion callbacks.
  const plainTree = '(0,a.jsx)(u.A,{...e})';
  if (!source.includes('WorkspaceFileTreeContent:') || !source.includes(plainTree) ||
      !source.includes(original) || source.indexOf(original) !== source.lastIndexOf(original)) return bytes;
  return Buffer.from(source.replace(original, waitForGit + 'return ' + plainTree + ';'));
}
