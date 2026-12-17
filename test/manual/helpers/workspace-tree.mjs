// Browser probe: the native file tree can live in an open shadow root.
// Return counts only, never the user's paths or filenames.
export function inspectWorkspaceTree(panel) {
  if (!panel) return null;
  const hosts = [...panel.querySelectorAll('file-tree-container')];
  const shadows = hosts.map(host => host.shadowRoot).filter(Boolean);
  const rows = [panel, ...shadows].flatMap(root => [...root.querySelectorAll('[role="treeitem"]')]);
  const reachable = rows.filter(row => {
    const box = row.getBoundingClientRect();
    if (!box.width || !box.height || !row.checkVisibility({ checkOpacity: true, checkVisibilityCSS: true })) return false;
    const x = box.left + box.width / 2, y = box.top + box.height / 2;
    const root = row.getRootNode();
    if (root.host && document.elementFromPoint(x, y) !== root.host) return false;
    return row.contains(root.elementFromPoint(x, y));
  });
  return { hosts: hosts.length, shadowRoots: shadows.length, rows: rows.length, reachable: reachable.length };
}
