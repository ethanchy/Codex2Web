import assert from 'node:assert/strict';
import test from 'node:test';
import { runInNewContext } from 'node:vm';
import { fileTreeChunkFor, fileTreeImports, renderTreeWhileGitLoads } from '../src/workspace-file-tree.mjs';

test('26.1209 only falls back to the official tree for an initial, pending workspace', () => {
  const file = 'assets/async/231582.066d5ab801.js';
  const archive = { entry: name => name === 'webview/' + file };
  assert.equal(fileTreeChunkFor('04d37431e2ee593292e3', archive), file);
  assert.equal(fileTreeChunkFor('unknown', archive), null);
  assert.match(fileTreeImports('/fixture/', file)['/' + file], /workspace-tree-1$/);
  const source = `({lvap(t,e,i){
    const o=t, h=t, l={_U:()=>e}, tn={}, u=(0,l._U)(tn,h),p=i,tr=(a,b)=>a===b;
    const n={jsx:(type,props)=>props.root}, x={b:'official-tree'};
    let d=void 0===u?p:u;if(void 0===d||void 0===u&&h?.showChanges&&null!=h.comparisonTarget&&null!=d&&!tr(d.comparison,h.comparisonTarget))return null;
    if(null==d)return o?(0,n.jsx)(x.b,{...o,includeHidden:!0}):null;
    return d.entries;
  }})`;
  const bytes = Buffer.from(source);
  const patched = renderTreeWhileGitLoads(bytes, file);
  const render = runInNewContext(patched.toString()).lvap;
  const tree = { root: 'fixture-root' };
  assert.equal(runInNewContext(source).lvap(tree), null);
  assert.equal(render(tree), tree.root);
  assert.equal(render(tree, { entries: 'loaded' }), 'loaded');
  assert.equal(render(tree, undefined, { entries: 'cached' }), 'cached');
  assert.equal(render({ ...tree, isOverview: true }), null);
  assert.equal(render({ ...tree, showChanges: true }), null);
  assert.equal(render({ ...tree, comparisonTarget: { source: 'last-turn' } }), null);
  assert.equal(render(null), null);
  const repacked = source.replace('u=(0,l._U)(tn,h)', 'u=l._U(tn,h)').replace('!tr(d.', '!changed(d.')
    .replace('const o=t', 'function changed(a,b){return a.source===b.source&&a.baseBranch===b.baseBranch&&a.commitSha===b.commitSha}const o=t');
  const next = runInNewContext(renderTreeWhileGitLoads(Buffer.from(repacked), 'assets/async/repacked.js').toString()).lvap;
  assert.equal(next(tree), tree.root);
  assert.equal(next(tree, { entries: 'ready' }), 'ready');
  assert.equal(next({ ...tree, showChanges: true }), null);
  for (const input of [source.replace('tr(d.', 'other(d.'), source.repeat(2)]) {
    const raw = Buffer.from(input);
    assert.equal(renderTreeWhileGitLoads(raw, file), raw);
  }
});
