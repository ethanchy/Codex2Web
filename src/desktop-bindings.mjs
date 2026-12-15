// Inspect only the named, bounded Rspack factory. Never evaluate bundle code
// to discover exports. Missing or ambiguous links are not usable bindings.
function factory(bytes, id, limit = 32768) {
  const start = bytes.indexOf(id + ':(function(');
  if (start < 0 || bytes.lastIndexOf(id + ':(function(') !== start) return '';
  const source = bytes.toString('utf8', start, start + limit);
  const end = source.search(/\}\),[\w$]{4}:\(function\(/);
  return end < 0 ? '' : source.slice(0, end);
}

function unique(source, pattern) {
  const matches = [...source.matchAll(pattern)];
  return matches.length === 1 ? matches[0] : null;
}

const name = /^[a-zA-Z_$][\w$]{0,7}$/;
const escaped = value => value.replaceAll('$', '\\$');
const imports = (source, alias, module) =>
  new RegExp('(?:^|[^\\w$])' + escaped(alias) + '=[\\w$]+\\("' + module + '"\\)').test(source);

export function sidePanelBindings(main, routes) {
  const commands = factory(main, 'XXJV'), panel = factory(main, 'ZU27');
  const route = factory(routes, 'tSEg'), visibility = factory(main, 'gbrq');
  // Follow RouteScope declaration -> export, rather than assuming its key.
  const token = unique(route, /([\w$]+)=(?:\(0,)?[\w$]+\.[\w$]+\)?\("RouteScope",\{key:/g)?.[1];
  if (!token) return null;
  const routeKey = unique(route.slice(route.lastIndexOf('.d(')),
    new RegExp('(?:\\{|,)([\\w$]+):(?:\\(\\)=>)?' + escaped(token) + '(?=[,}])', 'g'))?.[1];
  const activate = unique(commands, /([\w$]+):function\(([\w$]+),([\w$]+),\{restoreFocus:[\w$]+=!1,focusArea:[\w$]+="right-panel"\}=\{\}\)\{let [\w$]+=\2\.get\(([\w$]+)\.([\w$]+)\.tabById\$,\3\)/g);
  if (!activate || !imports(commands, activate[4], 'ZU27') ||
      !commands.includes(activate[4] + '.' + activate[5] + '.activateTab(')) return null;
  const hide = unique(commands, /([\w$]+):function\(([\w$]+)\)\{\2\.get\(([\w$]+)\.[\w$]+\)\|\|(?:\(0,)?([\w$]+)\.([\w$]+)\)?\(\2\)\}/g);
  if (!hide || hide[4] !== activate[4] || !imports(commands, hide[3], 'tSEg')) return null;
  // Identify the open signal via the hide action and its shell re-export.
  const close = unique(panel, new RegExp('(?:\\{|,)' + escaped(hide[5]) +
    ':function\\(([\\w$]+)\\)\\{let [\\w$]+=\\1\\.get\\(([\\w$]+)\\.([\\w$]+)\\)&&"restore"!==', 'g'));
  if (!close || !imports(panel, close[2], 'gbrq')) return null;
  const reexport = unique(visibility, new RegExp('(?:\\{|,)' + escaped(close[3]) +
    ':\\(\\)=>([\\w$]+)\\.([\\w$]+)(?=[,}])', 'g'));
  if (!reexport || !imports(visibility, reexport[1], 'QcW8')) return null;
  const keys = { route: routeKey, controller: activate[5], activate: activate[1], hide: hide[1], open: reexport[2] };
  return Object.values(keys).every(key => typeof key === 'string' && name.test(key)) ? keys : null;
}

// The signed-address request can move to a lazy module. Prove that the
// consumer imports the same provider AND calls its exported topic factory.
export function topicFactoryExport(main) {
  const provider = factory(main, 'BCjz');
  return unique(provider, /([\w$]+):function\(([\w$]+),([\w$]+),([\w$]+)\)\{return [\w$]+\(\3,\4\)\.getTopic\(\2\)\}/g)?.[1] ?? null;
}

export function usesDotProvider(bytes, key) {
  if (!key || !name.test(key) || !bytes.includes('"BCjz"') ||
      !bytes.includes('calpico-chatgpt-messaging') || !bytes.includes('/celsius/ws/user')) return false;
  const source = bytes.toString('utf8');
  const call = new RegExp('(?:\\(0,)?([\\w$]+)\\.' + escaped(key) +
    '\\)?\\([^;{}]{0,140}"calpico-chatgpt-messaging(?:-all)?"[^;{}]{0,150}\\.safeGet\\("/celsius/ws/user"', 'g');
  for (const hit of source.matchAll(call)) {
    const prefix = source.slice(Math.max(0, hit.index - 16384), hit.index);
    const headers = [...prefix.matchAll(/(?:^|[,{])[\w$]{4}(?::\(function)?\([\w$]+,[\w$]+,[\w$]+\)\{/g)];
    if (headers.length && imports(prefix.slice(headers.at(-1).index), hit[1], 'BCjz')) return true;
  }
  return false;
}
