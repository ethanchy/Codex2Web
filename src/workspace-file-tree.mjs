// ChatGPT Desktop 26.1120.6357.0. The Files tab's Git comparison and
// workspace directory listing have independent queries and lifetimes.
export const fileTreeChunk = 'assets/async/265808.d29698a04a.js';
export const fileTreeVariant = 'workspace-tree-1';

export function fileTreeImportMap(base) {
  const asset = '/' + fileTreeChunk;
  const variant = asset + '?c2w=' + fileTreeVariant;
  const imports = Object.fromEntries([asset, '/codex/' + fileTreeChunk, base + fileTreeChunk].map(url => [url, variant]));
  return '<script type="importmap">' + JSON.stringify({ imports }) + '</script>';
}

export function renderTreeWhileGitLoads(bytes) {
  const source = bytes.toString('utf8');
  const waitForGit = 'if(r?.source!=="last-turn"&&(X?.isPending&&(X.isEnabled||X.isFetching)||null!=Y&&(void 0===r||et?.isPending)))';
  const original = waitForGit + 'return null;';
  // Reuse this module's normal unadorned tree, including its own loading,
  // empty, and error states and the official selection/expansion callbacks.
  const plainTree = '(0,a.jsx)(u.A,{...e})';
  if (!source.includes('WorkspaceFileTreeContent:') || !source.includes(plainTree) ||
      !source.includes(original) || source.indexOf(original) !== source.lastIndexOf(original)) return bytes;
  return Buffer.from(source.replace(original, waitForGit + 'return ' + plainTree + ';'));
}
