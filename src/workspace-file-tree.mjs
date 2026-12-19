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

// Newer builds no longer combine live and cached Git state. Verify that the
// query, plain tree and populated tree all belong to the same workspace.
// Never infer that from a minified module name or from a null check alone.
function directQueryGate(source) {
  const gate = /let ([\w$]+)=([\w$]+),([\w$]+)=(?:\(0,[\w$]+\.[\w$]+\)|[\w$]+\.[\w$]+)\([\w$]+\.[\w$]+,\1\);if\(void 0===\3\)return null;if\(null==\3\)\{/g;
  const matches = [...source.matchAll(gate)];
  if (matches.length !== 1) return null;
  const [anchor, query, slot, value] = matches[0], index = matches[0].index;
  const before = source.slice(Math.max(0, index - 512), index);
  const after = source.slice(index + anchor.length, index + anchor.length + 384);
  const w = after.match(/\(0,[\w$]+\.jsx\)\([\w$]+\.[\w$]+,\{\.\.\.([\w$]+),includeHidden:!0\}\)/)?.[1];
  if (!w || !before.includes(`{workspace:${w}}=`) ||
      !before.includes(`${slot}=${w}&&!${w}.isOverview?{hostId:${w}.hostId,root:${w}.root,`) ||
      !before.includes(`comparisonTarget:${w}.comparisonTarget,showChanges:${w}.showChanges}:null`) ||
      !after.includes(`{tree:${value},input:${query},workspace:${w}}`)) return null;
  // The existing loose null check already selects the official plain tree.
  // Only skip the pending return; never replace the query result or hook.
  const at = index + anchor.indexOf(')return null;');
  return { at, condition: `&&(!${query}||${query}.showChanges||${query}.comparisonTarget?.source==="last-turn")` };
}

export function renderTreeWhileGitLoads(bytes, chunk = fileTreeChunk) {
  const source = bytes.toString('utf8');
  if (chunk !== fileTreeChunk) {
    // 26.1209 moved the loading gate into lvap. Its null state already
    // renders the official directory view; undefined means Git is pending.
    const gate = /let ([\w$]+)=void 0===([\w$]+)\?([\w$]+):\2;if\(void 0===\1\|\|void 0===\2&&([\w$]+)\?\.showChanges&&null!=\4\.comparisonTarget&&null!=\1&&!([\w$]+)\(\1\.comparison,\4\.comparisonTarget\)\)return null;/g;
    const matches = [...source.matchAll(gate)];
    const direct = directQueryGate(source);
    if (direct) {
      if (matches.length) return bytes;
      return Buffer.from(source.slice(0, direct.at) + direct.condition + source.slice(direct.at));
    }
    if (matches.length !== 1 || !source.includes('lvap(')) return bytes;
    const [anchor, value, live, , query, compare] = matches[0], index = matches[0].index;
    const before = source.slice(Math.max(0, index - 1024), index);
    const after = source.slice(index + anchor.length, index + anchor.length + 256);
    const workspace = after.match(/\(0,[\w$]+\.jsx\)\([\w$]+\.[\w$]+,\{\.\.\.([\w$]+),includeHidden:!0\}\)/)?.[1];
    const lookup = [...before.matchAll(/([\w$]+)=(?:\(0,[\w$]+\.[\w$]+\)|[\w$]+\.[\w$]+)\(([\w$]+),([\w$]+)\)/g)]
      .filter(m => m[1] === live && m[3] === query);
    if (!workspace || lookup.length !== 1) return bytes;
    if (compare !== 'tr') {
      const definition = source.lastIndexOf('function ' + compare + '(', index);
      const helper = definition < 0 ? '' : source.slice(definition, definition + 285);
      if (!helper.includes('.source===') || !helper.includes('.baseBranch') || !helper.includes('.commitSha')) return bytes;
    }
    // Only an initial, normal workspace tree may fall back. Preserve stale
    // data, explicit change views, overview and last-turn comparisons.
    const fallback = 'if(void 0===' + value + '&&' + workspace + '&&!' + workspace + '.isOverview&&!' +
      workspace + '.showChanges&&' + workspace + '.comparisonTarget?.source!=="last-turn")' + value + '=null;';
    const insertion = index + anchor.indexOf(';') + 1;
    return Buffer.from(source.slice(0, insertion) + fallback + source.slice(insertion));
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
