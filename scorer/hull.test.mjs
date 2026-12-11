import { deepEqual, doesNotMatch, equal, ifError, match, ok } from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { charge } from './hull.mjs';
const source = file => fs.readFileSync(new URL(file, import.meta.url), 'utf8'), sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const { privateKey, publicKey } = generateKeyPairSync('ed25519', { publicKeyEncoding: { type: 'spki', format: 'pem' } });
const messages = receipt => receipt.diagnostics.join('\n'), matchAll = (output, ...patterns) => patterns.forEach(pattern => match(output, pattern));
function expectResult(result, outcome, check = typeof outcome === 'string', stderr = '') {
  ifError(result.error);
  const status = typeof outcome === 'string' ? Number(outcome !== 'pass') : outcome;
  deepEqual([result.status, check ? result.stderr : ''], [status, stderr], result.stdout + result.stderr);
  if (!check) return result;
  const receipt = JSON.parse(result.stdout);
  if (typeof outcome === 'string') equal(receipt.verdict, outcome, messages(receipt));
  return receipt;
}
const dependencyRoot = () => path.dirname(path.dirname(createRequire(import.meta.url).resolve('marked/package.json')));
const scorer = path.join(import.meta.dirname, 'hull.mjs'), scorerSource = source('./hull.mjs'), workflow = source('../template/hull.yml');
const mapFile = '.hull/map.toml', appPage = 'docs/app.md', projectPage = 'docs/project.md';
const scoreFile = '.hull/score.json', main = 'src/main.js', testFile = 'src/spec.js', production = 'production = ["src/main.js"]';
const mainBody = 'const enabled = true;\n';
const appBody = '# Application\n\n## Features\n', projectTitle = '# Project\n\n';
const field = (key, value) => key + ' = ' + (Array.isArray(value) ? '[' + value.map(item => JSON.stringify(item)).join(', ') + ']' : JSON.stringify(value));
const defaultBudget = 'budget = 20', appPageField = field('page', appPage), projectPageField = field('page', projectPage);
function component(name, fields) {
  const defaults = { role: name, production: [], tests: [], commands: [], config: [], names: [], deps: [], public: [], uses: [], budget: 20 };
  const rows = Object.entries({ ...defaults, ...fields }).map(([key, value]) => value === undefined ? '' : field(key, value));
  return '\n[components.' + name + ']\n' + rows.join('\n') + '\n';
}
const appFields = { paths: ['src/**'], production: [main], commands: ['npm test'], config: ['app.mode'], deps: ['project'], page: appPage };
const projectFields = { paths: ['docs/**', '.hull/**', '.gitignore'], names: ['project.read', 'project.write'], public: ['name:project.read'], budget: 400, page: projectPage };
const fixtureMap = (app = {}, project = {}, [caller = 'app', provider = 'project'] = []) => 'docs = [\n  "docs/**", # maintained pages\n]\n' + component(caller, { ...appFields, ...app }) + (project ? component(provider, { ...projectFields, ...project }) : '');
const map = fixtureMap(), checker = sha256(scorerSource);
const budgetEdge = (f, parent, candidate, changes) => ({ parent, candidate, tree: f.git('rev-parse', candidate + '^{tree}'), checker, changes });
function signBudget(f, budget, valid = true) {
  const body = JSON.stringify(budget) + ' Approved fixture cap', signature = valid ? sign(null, Buffer.from(body), privateKey).toString('base64') : 'AAAA';
  f.git('tag', '-fa', 'hull-budget/' + budget.parent + '/' + budget.candidate, budget.candidate, '-m', signature + ' ' + body);
}
const delta = (total = 0, production = 0, tests = 0) => ({ total, production, tests });
const zero = { structure: 0, docs: 0, duplicateOwners: 0, reachIns: 0, components: 2 }, coverage = uncheckedCallerInventories => ({ basis: 'declared', uncheckedCallerInventories });
const three = 'one\ntwo\nthree\n';
const guide = 'docs/guide.md', manual = 'docs/manual.md', inert = 'src/LICENSE';
const fresh = (...rows) => '\n[freshness]\n' + rows.join('\n') + '\n';
const row = (page, ...inputs) => field(JSON.stringify(page), ['', ...inputs]);
const stamp = (f, ...pages) => f.expect(0, 'stamp', ...pages);
const importFault = ([operation, target, error], projected) => ['--import', 'data:text/javascript,' + encodeURIComponent(`
  import fs from 'node:fs';
  const [method, member] = ${JSON.stringify(operation.split('.'))}, owner = member ? fs[method] : fs, key = member ?? method, original = owner[key];
  const values = {path: '/different', bytes: Buffer.from('different'), special: {isFile: () => false}}, error = ${JSON.stringify(error)};
  owner[key] = (file, ...args) => {
    if (typeof file !== 'string' || !file.endsWith(${JSON.stringify('/' + path.posix.normalize('docs/' + target))}) || file.includes('/.hull-links-') !== ${projected})
      return original(file, ...args);
    if (error in values || key === 'existsSync') return values[error] ?? false;
    if (error !== null) throw Object.assign(new Error(error), {code: error});
    process.stderr.write('native read\\n');
    return original(file, ...args);
  };
`)];
const scenario = (name, run) => test(name, t => {
  const root = fs.mkdtempSync(path.join(process.env.HULL_TEST_TMPDIR ?? os.tmpdir(), 'hull-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const gitOptions = ['-c', 'user.name=Hull Tests', '-c', 'user.email=tests@example.test', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null'];
  const pipeGit = (input, ...args) => execFileSync('git', [...gitOptions, ...args], { cwd: root, encoding: 'utf8', stdio: 'pipe', input }).trim();
  const git = (...args) => pipeGit(undefined, ...args);
  function put(name, text) {
    const file = path.join(root, name); if (text === null) return fs.rmSync(file);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  }
  const read = name => fs.readFileSync(path.join(root, name), 'utf8'), recorded = () => JSON.parse(read(scoreFile));
  const edit = (files = {}) => Object.entries(files).forEach(([file, content]) => put(file, content));
  const env = { ...process.env, HULL_REVIEW_KEY: publicKey }, runScorer = (args, flags = []) => spawnSync(process.execPath, [...flags, scorer, ...args], { cwd: root, encoding: 'utf8', env });
  const expect = (status, ...args) => expectResult(runScorer(args), status);
  const check = (result, base, changes, fault) => {
    edit(changes);
    return expectResult(runScorer(base ? ['check', '--base', base] : ['check'], fault && importFault(fault, Boolean(base))), result, true, fault?.[2] === null ? 'native read\n' : '');
  };
  function commit(message, changes) {
    edit(changes);
    if (message === 'Install baseline') expect(0, 'init');
    git('add', '--all'); git('commit', '-qm', message);
    return git('rev-parse', 'HEAD');
  }
  function alter(old, replacement, file = mapFile, changes) {
    const current = read(file);
    ok(current.includes(old), old);
    edit({ [file]: current.replace(old, replacement), ...changes });
  }
  const baseline = changes => commit('Install baseline', changes);
  const review = (base, outcome, changes, message = 'Install baseline', fault) => { commit(message, changes); return check(outcome, base, undefined, fault); };
  const index = (mode, oid, file) => git('update-index', '--add', '--cacheinfo', [mode, oid, file].join(','));
  git('init', '-q', '--initial-branch=main', '--template=');
  edit({ [mapFile]: map, [main]: mainBody, [appPage]: appBody, [projectPage]: projectTitle + '[App](app.md#features)\n' });
  return run({ root, runScorer, git, pipeGit, put, read, recorded, edit, expect, check, commit, alter, baseline, review, index }, t);
});
const padded = name => rows => rows.map(([mode, oid, file]) => [file === name ? '040000' : mode, oid, file]);
const duplicate = /duplicateEntries/, paddedMode = /zeroPaddedFilemode/;
for (const [name, defect, editTree, directory, targetFile] of [
  ['duplicate tree entries are refused', duplicate, rows => [...rows, rows[0]], 'src'],
  ['delivered head: A1 unsorted root', /treeNotSorted/, rows => [rows[1], rows[0], ...rows.slice(2)]],
  ['delivered head: A4 padded root with divergent target', paddedMode, padded('docs'), null, 'other.js'],
  ['delivered head: A5 padded directory with divergent target', paddedMode, padded('lib'), 'src', 'src/other.js'],
  ['delivered head: P3 padded root', paddedMode, padded('docs')],
  ['delivered head: P16 duplicate root directory', duplicate, ([state, docs, src]) => [state, docs, ['40000', src[1], 'docs'], src]],
]) scenario(name, f => {
  const parent = f.baseline(directory && targetFile ? { 'src/lib/a.js': 'const a = 1;\n' } : {});
  const entries = tree => f.git('ls-tree', tree).replace(/^0/gm, '').split('\n').map(row => {
    const [mode, , oid, file] = row.split(/[ \t]/);
    return [mode, oid, file];
  });
  const rawTree = rows => f.pipeGit(Buffer.concat(rows.flatMap(([mode, oid, file]) =>
    [Buffer.from(mode + ' ' + file + '\0'), Buffer.from(oid, 'hex')])), 'hash-object', '-w', '-t', 'tree', '--literally', '--stdin');
  const root = entries(parent);
  const tree = rawTree(directory ? root.map(([mode, oid, file]) =>
    [mode, file === directory ? rawTree(editTree(entries(oid))) : oid, file]) : editTree(root));
  const head = f.git('commit-tree', tree, '-p', parent, '-m', name);
  const target = targetFile ? f.commit('Target change', { [targetFile]: 'const x = 1;\n' }) : parent;
  f.git('update-ref', 'HEAD', head);
  match(messages(f.check('unknown', target)), defect);
});
for (const manifest of ['.gitmodules', '.GITMODULES']) scenario('active pin and changed ' + manifest, f => {
  const pin = 'src/sub';
  f.baseline({ [mapFile]: fixtureMap({}, { paths: [...projectFields.paths, manifest] }) });
  f.index('160000', 'a'.repeat(40), pin); f.git('commit', '-qm', 'Pin child');
  const base = f.git('rev-parse', 'HEAD');
  f.put(manifest, '# edited manifest\n'); f.git('add', manifest); f.git('commit', '-qm', 'Change manifest');
  match(messages(f.check('fail', base)), /^LOOSENED gitlink src\/sub$/m);
});
const put = (file, content) => f => f.put(file, content), alter = (before, after, changes) => f => f.alter(before, after, mapFile, changes);
const testsField = field('tests', [testFile]);
const tracked = (before, after) => f => { f.commit('Track fixtures', before); f.edit(after); };
const use = (...names) => field('uses', names.map(name => 'name:project.' + name));
const projectDoc = body => projectTitle + body, projectLink = body => put(projectPage, projectDoc(body));
const feature = (f, base) => f.git('checkout', '-qb', 'feature', base);
const findings = { structure: [ ['unmapped file', put('misc/file.txt', 'one'), 'unmapped_file'],
  ['duplicate path once per item', alter('"docs/**", ".hull/**"', '"src/**", "src/*", "docs/**", ".hull/**"'),
    ['structure/duplicate_path', 'duplicateOwners/overlapping_paths', 'duplicateOwners/overlapping_paths']], ['duplicate command across owners', alter('commands = []', 'commands = ["npm test"]'), 'duplicateOwners/duplicate_command'], ['duplicate role', alter('role = "project"', 'role = "app"'), 'duplicateOwners/duplicate_role'],
  ['duplicate config across owners', alter('config = []', 'config = ["app.mode"]'), 'duplicateOwners/duplicate_config'], ['duplicate config within an owner', alter('["app.mode"]', '["app.mode", "app.mode"]'), 'duplicate_config'],
  ['overlap without a matching file', alter('"docs/**", ".hull/**"', '"src/*/unused", "docs/**", ".hull/**"'), 'duplicateOwners/overlapping_paths'], ['budget counts tokens', alter(defaultBudget, 'budget = 2', { [main]: 'first;\nsecond;\nthird;' }), 'budget_overrun'], ['budget ignores layout', alter(defaultBudget, 'budget = 3', { [main]: 'first;second;\n\n\nthird;' }), null],
  ['recursive patterns include nested files', put('src/one/two/deep.js', 'x'), null], ['overlapping patterns under the same owner', alter('["src/**"]', '["src/**", "src/*"]'), null], ['one segment wildcard stops before nested files', alter('["src/**"]', '["src/*"]', { 'src/nested/deep.js': 'x', 'src/**': 'note' }), 'unmapped_file'],
  ['ignored files stay outside the inventory', f => f.edit({ '.gitignore': 'ignored/\n', 'ignored/red.js': 'x' }), null], ['deleted tracked files leave the inventory', tracked({ 'old.txt': 'x' }, { 'old.txt': null }), null],
  ['a tracked file replaced by a directory counts only its unmapped leaf', tracked({ stray: 'x' }, { stray: null, 'stray/leaf': 'x' }), 'unmapped_file'],
  ['unknown dependency', alter('deps = ["project"]', 'deps = ["missing"]'), 'unverified_coverage', true], ['unknown use', alter(use(), use('unknown')), 'unverified_coverage', true], ['unowned public name', alter('public = []', 'public = ["name:project.read"]'), 'unverified_coverage', true], ['missing declaration', alter('uses = []\n', ''), 'unverified_coverage', true],
  ['public use with dependency', alter(use(), use('read')), null], ['role use stays unresolved', alter(use(), 'uses = ["role:project"]'), 'unverified_coverage', true], ['distinct private use with dependency', alter(use(), use('write', 'write')), 'reachIns/reach_in'], ['public use without dependency', alter('deps = ["project"]\npublic = []\n' + use(), 'deps = []\npublic = []\n' + use('read')), 'reachIns/reach_in'],
], docs: [
  ['missing component page', alter(appPageField, ''), 'missing_page'], ['shared component page keeps its canonical claim', alter(projectPageField, appPageField)], ['owned auxiliary page', put('docs/orphan.md', '# Orphan\n')], ['unowned Markdown', put('loose/page.md', '# Page\n'), ['structure/unmapped_file', 'orphan_page']], ['owned page outside legacy selectors is checked', put('src/deep/extra.MARKDOWN', '# Extra\n\n[missing](bad)\n'), 'link'],
  ['canonical outside docs', alter(appPageField, 'page = "src/page.md"', { 'src/page.md': '# Page\n\n---\nhull_files:\n  - src/missing.js\n---\n' })], ['paragraph limit', put(appPage, appBody + '\n' + 'word '.repeat(60)), 'prose'], ['bullet limit', put(appPage, appBody + '\n- ' + 'word '.repeat(30)), 'prose'], ['table cell limit', put(appPage, appBody + '\n| Header |\n| --- |\n| ' + 'word '.repeat(60) + '|\n'), 'prose'],
  ...[['missing H1', '## Features\n'], ['heading jump', '# App\n\n### Features\n']].map(([name, body]) => [name, put(appPage, body), 'prose']), ['tagged JS', put(appPage, appBody + '\n```js\nconst x = 3;\n```\n')], ['hidden formula', put(appPage, appBody + '\n<!-- `x = y` -->\n')],
  ['math in raw code', put(appPage, '# App\n\n```text\nx = y\n```\n\n## Features\n'), 'prose'], ['display math is recognized', put(appPage, '# App\n\n$$\nx = y\n$$\n\n## Features\n')], ['bad local target', projectLink('[Missing](no.md)\n'), 'link'], ['repository-root links from a nested page', projectLink('[Source](/src/main.js)\n\n[App](/docs/app.md#features)\n\n[Root](/)\n'), ['link', 'link', 'link']],
  ['missing repository-root target', projectLink('[Missing](/src/no.js)\n'), 'link'], ['nonregular Markdown cannot evade selection', f => fs.symlinkSync('main.js',path.join(f.root,'src/alias.md')), 'link'],
  ...[['bad URL escape', '[Malformed](%s)\n'], ['bad anchor', '[App](app.md#absent)\n']].map(([name, body]) => [name, projectLink(body), 'link']),
  ['duplicate heading anchor', f => f.edit({ [appPage]: appBody + '\n## Features\n', [projectPage]: projectDoc('[App](app.md#features-1)\n') })], ['missing image alt', projectLink('![](https://example.test/image.png)\n'), 'link'], ['HTML media links', projectLink('<video src="../src/main.js" poster="missing.png"></video>\n'), 'link'],
  ['no freshness declaration', put(main, 'changed\n')], ['declared file without stamp', put(mapFile, map + fresh(row(appPage, main))), 'stale_page'], ['missing declared file', put(mapFile, map + fresh(row(appPage, 'src/missing.js'))), 'stale_page'], ['quoted paragraph limit', put(appPage, appBody + '\n> ' + 'word '.repeat(60)), 'prose'], ['inline formula', put(appPage, appBody + '\n\x60x = y\x60\n'), 'prose'], ['directory named like a page', put('docs/notes.md/x.txt', 'x'), 'link'], ['undecodable page', alter(projectPageField, 'nonhandwritten = ["docs/bad.md"]\npage = "docs/project.md"', { 'docs/bad.md': Buffer.from([255]) }), 'link'],
] };
for (const [category, rows] of Object.entries(findings)) for (const [name, change, kinds, unverified] of rows) scenario(category + ': ' + name, f => {
    change(f);
    const { stdout, stderr } = f.expect(0, 'init'), expected = [kinds].flat().filter(Boolean).map(kind => kind.includes('/') ? kind : category + '/' + kind).sort();
    const score = { ...zero }; for (const kind of expected) score[kind.split('/')[0]]++;
    if (unverified) score.reachIns = null;
    const emitted = [...stdout.matchAll(/^(\w+\/\w+) /gm)].map(match => match[1]).sort(), { identities, ...recorded } = f.recorded();
    deepEqual(stdout.trimEnd().split('\n').slice(-2), ['COVERAGE ' + JSON.stringify(coverage(score.components)), 'SCORE ' + JSON.stringify(score)], stdout + stderr);
    deepEqual([emitted, recorded, Object.values(identities).reduce((sum, count) => sum + count, 0)], [expected, score, expected.length]);
    if (unverified) equal(f.check(1).candidate.totals.reachIns, null);
  });
scenario('freshness: source and child digest changes', f => {
  f.edit({ [inert]: 'original\n', [mapFile]: map + fresh(row(appPage, main, projectPage), row(projectPage, inert)) });
  equal(f.check(1).candidate.totals.docs, 2);
  stamp(f, projectPage, appPage);
  equal(f.check(1).candidate.findings[linkKey(appPage, 'stale_page')], 1);
  stamp(f, appPage);
  f.baseline(); f.check('pass');
  const stale = () => equal(f.check(1).candidate.findings[linkKey(appPage, 'stale_page')], 1);
  const original = f.read(main), next = 'src/moved.js';
  f.put(main, 'changed\n'); stale();
  f.put(main, null); stale();
  f.alter(main, next, mapFile, { [next]: original }); stale();
  f.git('reset', '--hard', 'HEAD'); f.put(next, null);
  f.put(inert, 'changed\n'); stamp(f, projectPage); stale();
});
scenario('freshness: atomic map write, same digest for reordered inputs', f => {
  const original = (map + fresh(row(appPage, main, inert) + ' # first', row(projectPage, main, inert) + ' # second')).replaceAll('\n', '\r\n');
  const file = path.join(f.root, mapFile), mode = 0o640;
  f.edit({ [inert]: 'inert\n', [mapFile]: original }); fs.chmodSync(file, mode);
  f.expect(1, 'stamp', appPage, guide); equal(f.read(mapFile), original);
  f.expect(0, 'stamp', appPage, '--root', 'src');
  const stamped = f.read(mapFile), digest = /"([a-f0-9]{64})"/.exec(stamped)[1];
  deepEqual([stamped.replace(digest, ''), fs.statSync(file).mode & 0o777, f.read(appPage)], [original, mode, appBody]);
  stamp(f, appPage); equal(f.read(mapFile), stamped);
  f.alter(row(projectPage, main, inert), row(projectPage, inert, main, inert));
  stamp(f, projectPage); equal(f.read(mapFile).split(digest).length, 3);
});
const appRow = row(appPage, main);
for (const [name, suffix, prepare, page = appPage] of [
  ['undeclared page', row(projectPage, main)],
  ['missing page', row(guide, main), null, guide],
  ...['src/missing.js', appPage, mapFile].map(input => [input, row(appPage, input)]),
  ['non-Markdown key', row(main, inert), null, main],
  ['no input', row(appPage)],
  ['multiline row', appRow.replace(', ', ',\n')],
  ['nonliteral digest', appRow.replace('""', '"\\u0061"')],
  ['duplicate table', appRow + fresh(row(projectPage, main)), null, projectPage],
  ['duplicate decoded key', appRow + '\n' + appRow.replace('app.md', 'app\\u002emd')],
  ['symlink input', row(appPage, inert), f => fs.symlinkSync('main.js', path.join(f.root, inert))],
  ['page through a symlinked directory', appRow, (f, t) => {
    const docs = path.join(f.root, 'docs'), outside = f.root + '-docs';
    t.after(() => fs.rmSync(outside, { recursive: true, force: true }));
    f.commit('Track pages'); fs.renameSync(docs, outside); fs.symlinkSync(outside, docs);
  }],
]) scenario('stamp refuses ' + name, (f, t) => {
  const policy = map + fresh(suffix);
  prepare?.(f, t); f.put(mapFile, policy); f.expect(1, 'stamp', page);
  equal(f.read(mapFile), policy);
});
const appPaths = '["src/**"]', future = component('future', { paths: ['future/**'], page: appPage });
const mapEdit = (before, after) => [map, map.replace(before, after)], recursive = before => mapEdit(appPaths, before).reverse();
const privateUse = { uses: ['name:project.write'] }, publicUse = { uses: ['name:project.read'] };
const claims = { commands: ['npm test'], config: ['app.mode'] };
const reduction = (category, counts = '1 -> 0') => [category + ' ' + counts + ' without changing implementation', true];
const drop = 'LOOSENED drops freshness ', dropped = drop + 'row ' + guide, swapped = drop + 'input ' + guide + ' ' + main;
for (const [name, page, input, expected, edits, stale, signed] of [
  ['fresh row drop', guide, null, dropped, {}, false, true],
  ['stale row drop with production edit', guide, null, dropped, { [main]: 'changed\n' }, true],
  ['kept page, swapped input', guide, inert, swapped, {}, false, true],
  ['moved input, dropped', guide, inert, swapped, { [main]: null, 'src/moved.js': mainBody }],
  ['renamed input', guide, inert, null, { [main]: null, [inert]: mainBody }],
  ['renamed page, row drop', manual, null, dropped],
  ['renamed page and row', manual, main],
  ['renamed page, swapped input', manual, inert, swapped],
  ['edited rename, row drop', manual, null, null, { [manual]: '# Edited guide\n' }],
  ['deleted page, retained row', null, main, 'stale_page'],
  ['two drops and wider paths', guide, null, dropped, {}, false, 'mixed'],
]) scenario('freshness policy: ' + name, f => {
  const prose = '# Guide\n', mixed = signed === 'mixed', pages = mixed ? [guide, projectPage] : [guide];
  f.edit({ [guide]: prose, [inert]: 'license\n', [mapFile]: map + fresh(...pages.map(file => row(file, main))) });
  if (!stale) stamp(f, ...pages);
  const base = f.baseline();
  if (page !== guide) f.edit({ [guide]: null, ...(page && { [page]: prose }) });
  const policy = mixed ? map.replace(appPaths, '["**"]').replace(defaultBudget, 'budget = 21') : map;
  f.edit({ [mapFile]: policy + (input ? fresh(row(page ?? guide, input)) : ''), ...edits });
  if (page && input) stamp(f, page);
  const drops = mixed ? [expected, drop + 'row ' + projectPage] : expected?.startsWith(drop) ? [expected] : [];
  const check = (outcome, ref) => {
    const result = f.check(outcome, ref);
    deepEqual(result.diagnostics.filter(line => line.startsWith(drop)), drops);
    equal(result.candidate.findings[linkKey(guide, 'stale_page')], expected === 'stale_page' ? 1 : undefined);
    equal(result.base.totals.docs, Number(Boolean(stale)));
    return result;
  };
  check(expected ? 1 : 'unknown');
  const head = f.commit('Edit freshness policy');
  f.edit({ [guide]: prose, [main]: 'dirty\n', [mapFile]: map });
  const receipt = check(expected ? 'fail' : 'pass', base);
  if (!signed) return;
  const changes = pages.map(file => ['freshness', file, input ? main : null, null]);
  if (mixed) changes.unshift(['app', 20, 21], ['path', 'app', null, '**']);
  const edge = budgetEdge(f, base, head, changes);
  deepEqual(receipt.budget, edge);
  for (const wrong of [{ ...edge, tree: receipt.base.tree }, { ...edge, changes: [['app', 20, 21]] }, { ...edge, changes: changes.slice(1) }]) {
    signBudget(f, wrong); check('fail', base);
  }
  if (mixed) {
    signBudget(f, { ...edge, changes: changes.filter(([kind]) => kind !== 'path') });
    check('fail', base);
  }
  signBudget(f, edge);
  const approved = messages(f.check(mixed ? 'fail' : 'pass', base));
  doesNotMatch(approved, /^LOOSENED drops freshness /m);
  if (mixed) {
    doesNotMatch(approved, /^LOOSENED /m);
    match(approved, /^NEW duplicateOwners\/overlapping_paths /m);
  }
});
for (const signed of [false, true]) scenario('review new owned file: ' + signed, f => {
  const file = 'ci/agent-ci.yml', base = f.baseline();
  const head = f.commit('Own workflow', { [file]: 'on: push\n', [mapFile]: fixtureMap({ paths: [...appFields.paths, file] }) });
  const edge = budgetEdge(f, base, head, [['path', 'app', null, file]]);
  if (signed) signBudget(f, edge);
  deepEqual(f.check(signed ? 'pass' : 'fail', base).budget, edge);
});
scenario('freshness policy: stamp-only map', f => {
  const policy = fixtureMap(privateUse), base = f.baseline({ [mapFile]: policy + fresh(row(appPage, main)) });
  stamp(f, appPage); f.commit('Stamp only');
  const { paths, base: before, candidate } = f.check('pass', base);
  deepEqual([paths, before.totals.docs, candidate.totals.docs, before.totals.reachIns, candidate.totals.reachIns],
    [[mapFile], 1, 0, 1, 1]);
  f.alter(policy, fixtureMap(privateUse, { public: [...publicUse.uses, ...privateUse.uses] }));
  f.commit('Expose the private name');
  match(messages(f.check(1, base)), /^LOOSENED reachIns 1 -> 0 without changing implementation$/m);
});
const sameOwners = (receipt, owners) => deepEqual(Object.keys(receipt.deltas), owners.toSorted());
const from = 'docs/from.md', qa = 'docs/qa/live-failure-context.md', readme = 'docs/README.md';
const title = '# From\n\n', heading = '# Guide\n\n## Known limit\n', alias = 'd'.repeat(127);
const metadata = (note, body = title) => '---\n' + note + '\n---\n' + body, link = href => '[Link](' + href + ')';
const linkKey = (file, rule = 'link') => 'docs/' + rule + ' [["project"],' + JSON.stringify(file) + ']';
const links = snapshot => Object.fromEntries(Object.entries(snapshot.findings).filter(([key]) => key.startsWith('docs/link ')));
const linkMap = nonhandwritten => fixtureMap({}, { budget: 1000, paths: [...projectFields.paths, 'README.md', 'cdn.invalid/**'], nonhandwritten });
const fixtures = { [mapFile]: linkMap(),
  'README.md': '# Root\n', 'cdn.invalid/README.md': '# CDN\n', [readme]: (title), [from]: (title), [qa]: (heading), [guide]: '# Guide\n\nField notes\n-----------\n\n## Features\n\n## Margin\n\n## Margin\n',
  'docs/cover.svg': 'svg', 'docs/manual(v2).txt': 'manual', 'docs/what?now.txt': 'notes', 'docs/figure#1.txt': 'figure', 'docs/cost%20.txt': 'cost', 'docs/C++.txt': 'plus', 'docs/café.txt': 'label', 'docs/appendix.txt': 'errata' };
const aliases = (f, entries) => Object.entries(entries).forEach(([file, target]) => fs.symlinkSync(target, path.join(f.root, 'docs', file)));
const compareLinks = (receipt, page, count, metadataCount = 0) => {
  deepEqual(links(receipt.candidate), { ...links(receipt.base), ...(count && { [linkKey(page)]: count }), ...(metadataCount && { [linkKey(readme)]: metadataCount }) });
  sameOwners(receipt, Object.keys(receipt.deltas));
};
const aliasPath = hops => (alias + '/').repeat(hops) + qa.slice(5);
const nativeRead = operand => ['readFileSync', operand, null];
const syntax = [
  ["defined reference", "[Guide][g]\n\n[g]: guide.md#features", 0, nativeRead("guide.md")], ["defined missing reference", "[Guide][g]\n\n[g]: missing.md", 1], ["unresolved reference label", "[Guide][absent]", 0, undefined, "[Guide][absent]\n\n[absent]: missing.md"], ["HTTPS autolink", "<https://example.invalid/a>", 0, undefined, "<HTTPS://example.invalid/a>"], ["uppercase scheme HTML", "<a href=\"HTTPS://example.invalid\">remote</a>", 1], ["HTML anchor", "<a href=\"guide.md#absent\">Guide</a>", 1],
  ["encoded path and fragment", "[Guide](%67uide.md#%66eatures)", 0, nativeRead("guide.md")], ["wrong filename case", "[Guide](Guide.md)", 1], ["missing percent-encoded target", "[Guide](%6dissing.md)", 1], ["tree escape", "[Other](../../absent)", 1], ["live symlink", "[Guide](current)", 0, nativeRead("current")], ["dangling symlink", "[Old](old)", 1], ["missing image", "![Cover](missing.svg)", 1],
  ["empty image description", "![](cover.svg)", 1], ["described image", "![Cover](cover.svg)", 0, nativeRead("cover.svg")], ["code span Markdown", "`[Example](missing.md)`", 0, undefined, "[Example](missing.md)"], ["code span HTML", "`<a href=\"missing.md\">example</a>`", 1], ["non-heading HTML id", "<a id=\"manual\"></a>\n\n[Manual](#manual)", 1], ["malformed escape", "[Bad](%ZZ)", 1],
  ["valid relative", "[Root](../README.md)", 0, nativeRead("../README.md")], ["encoded root", "[Root](%2FREADME.md)", 1], ["network path", "[Root](//cdn.invalid/README.md)", 1], ["slash only", "[Root](/)", 1], ["valid metadata", "---\nnote: \"[Guide](guide.md)\"\n---\n# From", 0, nativeRead("guide.md")], ["repeated references", "---\nnote: \"[X][x]\"\n---\n# From\n\n[X][x]\n\n[x]: missing.md", 2],
  ["reference masks", "---\nnote: |-\n  ~~~\n---\n# From\n\n[M](missing.md)", 1, undefined, "[M](missing.md)"], ["metadata HTML", "---\nnote: |-\n  <a href=\"missing.md\">M</a>\n---\n# From", 1], ["nested symlink target", "[Guide](to-docs/current)", 0, nativeRead("to-docs/current")], ["relative directory", "[Directory](../docs/)", 1], ["file with trailing slash", "[Not a directory](guide.md/)", 1], ["trailing slash before a valid link", "[A](guide.md/) [B](guide.md)", 1],
  ["HTML second attr", "<video src=\"guide.md\" poster=\"no.jpg\">", 1], ["literal in display math", "$$\n[Broken](no.md)\n$$", 0, undefined, "[Broken](no.md)"], ["duplicate loss in render view", "[Heading](guide.md#features-1)", 1], ["relative same page", "[From](#from)", 0, nativeRead("from.md")], ["relative same page, wrong case", "[From](#From)", 1],
  ["parentheses inside an inline destination", "[Manual](manual(v2).txt)", 0, nativeRead("manual(v2).txt")], ["question mark as filename data", "[Notes](what%3Fnow.txt?mode=plain)", 0, nativeRead("what?now.txt")], ["hash as filename data", "[Figure](figure%231.txt)", 0, nativeRead("figure#1.txt")], ["percent character decoded once", "[Cost](cost%2520.txt)", 0, nativeRead("cost%20.txt")], ["plus signs remain literal", "[C++](C++.txt)", 0, nativeRead("C++.txt")],
  ["decomposed Unicode filename beside its composed namesake", "[Label](cafe%CC%81.txt)", 1], ["Setext heading via multiline reference definition", "[Notes][n]\n\n[n]:\n  guide.md#field-notes", 0, nativeRead("guide.md")],
  ["reference definition with title in a table cell", "| Item |\n| --- |\n| [Old][t] |\n\n[t]: nowhere.txt \"Archive\"", 1], ["nonempty fragment on .md alias to .txt", "[Appendix](appendix.md#errata)", 1], ["second hash after duplicate-heading suffix", "[Margin](guide.md#margin-1#extra)", 0, nativeRead("guide.md")],
  ["blank HTML image alt on an external image", "<img src=\"https://example.invalid/cover\" alt=\"   \">", 1], ["shortcut reference inside a block quote", "> [Missing]\n\n[Missing]: retired.txt", 1], ['network path with a Git namesake', link('//cdn.invalid/README.md'), 1], ['metadata and body with different labels', metadata('note: "[First](missing.md)"', title + '[Second](missing.md)'), 2], ['plain URL in YAML is data', metadata('note: absent-proof.md'), 0, undefined, "[Reference](absent-proof.md)"],
], resolution = [
  ['oversized component', 'a'.repeat(256)], ['excessive traversals', aliasPath(41)], ['cycle', 'cycle'], ['replacement character is valid data', 'replacement', 0], ['invalid UTF-8 path', '%C0%AF'], ['malformed fragment', 'guide.md#%ZZ'], ['invalid UTF-8 fragment', 'guide.md#%C0%AF'],
  ['NUL', 'a%00b'], ['backslash', 'a%5Cb'], ['control', 'a%09b'], ['DEL', 'a%7Fb'], ['control in a link target', 'ctl'], ['lexical escape', '../../README.md'], ['bare parent directory', '..'], ['query only', '?mode=raw'], ['missing name', 'nowhere'], ['regular file in prefix', 'asset.bin/next'],
  ['directory endpoint', 'qa'], ['gitlink endpoint', 'gitlink'], ['binary asset', 'asset.bin', 0], ['undecodable Markdown', 'invalid.md#errata'], ['directory search denied', 'qa/live-failure-context.md', 1, 'existsSync', 'EACCES'],
  ['file read denied', 'asset.bin', 1, 'readFileSync', 'EACCES'], ['fragment read denied', 'guide.md#features', 1, 'readFileSync', 'EACCES'], ['unclassified stat fault', 'asset.bin', 1, 'statSync', 'EMFILE'], ['fragment I/O fault', 'guide.md#features', 1, 'readFileSync', 'EIO'],
  ['canonical path differs', 'asset.bin', 1, 'realpathSync.native', 'path'], ['measured bytes differ', 'asset.bin', 1, 'readFileSync', 'bytes'], ['special-file stat', 'asset.bin', 1, 'statSync', 'special'],
].map(([name, href, count = 1, operation, error]) => [name, link(href), count, operation ? [operation, href.split('#')[0], error] : count ? undefined : nativeRead(href)]);
for (const [name, source, count, fault, activated] of [...syntax, ...resolution]) scenario('link grammar: ' + name, f => {
  aliases(f, { current: 'guide.md', old: 'absent.md', 'to-docs': '.', 'appendix.md': 'appendix.txt', [alias]: '.', cycle: 'cycle', replacement: '�.txt', ctl: 'a\x7fb' });
  let base = f.baseline({ ...fixtures, [mapFile]: linkMap(['docs/asset.bin', 'docs/invalid.md']), 'docs/asset.bin': Buffer.from([0, 255]), 'docs/�.txt': 'data', 'docs/a\x7fb': 'data',
    'docs/invalid.md': Buffer.concat([Buffer.from('# Errata\n\n'), Buffer.from([255])]) });
  if (name === 'gitlink endpoint') {
    fs.mkdirSync(path.join(f.root, 'docs/gitlink')); f.index('160000', base, 'docs/gitlink');
    base = f.commit('Track gitlink');
    const { deltas, diagnostics } = f.check('fail', base + '^');
    deepEqual(deltas, { app: delta(), project: delta(3) });
    deepEqual(diagnostics.filter(line => line.startsWith('LOOSENED ')), ['LOOSENED gitlink docs/gitlink']);
  }
  const counterpart = activated ?? (count && !fault && !source.startsWith('---\n') ? source : null);
  const edits = { [from]: (source.startsWith('---\n') ? source : title + '\n' + source), ...(counterpart && { [readme]: (metadata('note: |-\n' + counterpart.replace(/^/gm, '  ') + '\n')) }) };
  compareLinks(f.review(base, count || counterpart ? 'fail' : 'pass', edits, 'Check reference form', fault), from, count, counterpart ? count || 1 : 0);
});
const fence = 'note: |-\n  ~~~', repeated = heading + '\n## Known limit\n', player = 'docs/interface/player.md';
const docsFixtures = { ...fixtures, [player]: (title),
  [mapFile]: fixtures[mapFile] + Array.from({ length: 25 }, (_, i) => component('extra' + i, { paths: ['extra' + i + '/**'], page: qa })).join(''),
  ...Object.fromEntries(Array.from({ length: 5 }, (_, i) => ['docs/prior' + i + '.md', title + 'word '.repeat(61) + '\n'])) };
const qaFragment = hash => title + link(qa.slice(5) + '#' + hash);
const s8Cases = [
  ['nested player root link', player, title + '[Root guide](/README.md)', 1], ['QA quoted missing link', qa, metadata('note: "[Missing](absent-proof.md)"', heading), 1],
  ...[[32, 4122, 1], [1, 154, 0]].map(([hops, bytes, count]) => [bytes + '-byte alias', readme, title + link(aliasPath(hops)), count, {}, bytes]),
  ...[
    ['open tilde fence', fence, heading, 'known-limit', 1], ['plain scalar', 'note: plain', heading, 'known-limit', 0], ['closed backtick fence', 'note: |-\n  ```text\n  caption\n  ```', heading, 'known-limit', 0], ['YAML comment adds a suffix', '## Known limit', heading, 'known-limit-1', 1], ['encoded suffix', 'note: plain', repeated, 'known-limit-%31', 0], ['wrong case', 'note: plain', repeated, 'Known-limit-1', 1],
  ].map(([name, note, body, fragment, count]) => [name, readme, qaFragment(fragment), count, { [qa]: (metadata(note, body)) }]),
];
for (const [name, page, content, count, initial, bytes] of s8Cases) scenario('link comparison: ' + name, f => {
  const short = bytes === 154, marker = 'review-spur/marker', nested = 'review-nested';
  if (bytes) equal(Buffer.byteLength(aliasPath(short ? 1 : 32)), bytes);
  aliases(f, { [alias]: short ? 'review-spur/..' : '.', ...(short && { [nested]: 'review-spur/sub/../second/deep/../../..' }) });
  const markers = short ? [marker, 'review-spur/sub/marker', 'review-spur/second/deep/marker'] : [];
  const base = f.baseline({ ...docsFixtures, ...initial, ...Object.fromEntries(markers.map(file => ['docs/' + file, ''])) });
  for (const operands of short ? [[aliasPath(1)], [aliasPath(1), marker], [marker, aliasPath(1)], [nested + '/' + qa.slice(5), marker]] : [[]]) {
    const operand = short ? operands.find(operand => operand !== marker) : initial?.[qa] && qa.slice(5);
    const body = short ? title + operands.map(link).join(' ') : content;
    const r = f.review(base, count ? 'fail' : 'pass', { [page]: (body) }, 'Check link spelling', operand && nativeRead(operand));
    compareLinks(r, page, count);
    deepEqual([r.base.totals.docs, r.candidate.totals.docs, Object.keys(r.deltas).length], [5, 5 + count, 27]);
  }
});
scenario('link resolution: expanded canonical address exceeds the platform limit', f => {
  const endpoint = ('d'.repeat(180) + '/').repeat(22) + 'a'.repeat(89) + '.bin'; aliases(f, { expand: endpoint });
  const base = f.baseline({ ...fixtures, 'docs/asset.bin': 'asset' });
  f.commit('Link through expansion', { [from]: (title + link('expand')) });
  f.index('100644', f.git('rev-parse', 'HEAD:docs/asset.bin'), 'docs/' + endpoint); f.git('commit', '-qm', 'Record a Git path too long under the projection prefix');
  compareLinks(f.check('fail', base), from, 1);
});
scenario('link resolution: incomplete checkout inventory retains attributable findings', f => {
  const base = f.baseline({ ...fixtures, 'docs/asset.bin': 'asset' });
  const edits = { [from]: (title + link('asset.bin')), [readme]: (title + link('/README.md')) };
  deepEqual(links(f.check('unknown', undefined, edits, ['readFileSync', 'asset.bin', 'EACCES']).candidate), { [linkKey(from)]: 1, [linkKey(readme)]: 1 }); fs.writeFileSync(Buffer.concat([Buffer.from(f.root + '/src/'), Buffer.from([255])]), 'x\n'); f.review(base, 'unknown', {}, 'Add undecodable path');
});
for (const flawed of [true, false]) scenario(flawed ? 'link move: destination owns inherited link and prose' : 'link move: clean page stays clean', f => {
  const old = 'docs/review-unlisted-page.md', next = 'docs/project-history/review-renamed.md';
  const content = '# Review\n\n' + (flawed ? link('missing.md') + '\n\n' + 'word '.repeat(61) : link('proof.txt')) + '\n';
  const base = f.baseline({ ...docsFixtures, [old]: content, 'docs/proof.txt': 'proof', 'docs/project-history/proof.txt': 'proof' });
  const moved = f.review(base, flawed ? 'fail' : 'pass', { [old]: null, [next]: content }, 'Move identical page', flawed ? undefined : nativeRead('project-history/proof.txt'));
  const pageFindings = (snapshot, file) => Object.fromEntries(Object.entries(snapshot.findings).filter(([key]) => key.endsWith(JSON.stringify(file) + ']')));
  deepEqual([pageFindings(moved.base, old), pageFindings(moved.candidate, next)], [old, next].map(file =>
    flawed ? { [linkKey(file)]: 1, [linkKey(file, 'prose')]: 1 } : {}));
  deepEqual([moved.base.totals.docs, moved.candidate.totals.docs, Object.keys(moved.deltas).length], flawed ? [7, 7, 27] : [5, 5, 27]);
  sameOwners(moved, Object.keys(moved.deltas));
});
const storeApi = 'store/api.mjs', movedCaller = 'archive/main.js', read = 'store.read', peek = 'store.peek', get = 'store.get';
const uses = (...names) => ({ uses: names.map(name => 'name:' + name) }), exportsOf = (...names) => ({ names, public: uses(...names).uses });
const storePaths = ['store/**', 'docs/**', '.hull/**', '.gitignore'];
const bindingMap = (app = {}, store = {}, archive = {}, [caller = 'app', provider = 'store'] = []) =>
  fixtureMap({ deps: [provider, 'archive'], ...uses(read), ...app },
    store && { paths: storePaths, production: [storeApi], ...exportsOf(read, peek), ...store }, [caller, provider]) +
  component('archive', { paths: ['archive/**'], production: ['archive/**'], deps: [provider], page: projectPage, ...archive });
const bound = bindingMap(), lostRead = 'use binding ["app","name:store.read","store"]', emptyBindings = bindingMap(uses()), localBindings = bindingMap(exportsOf(read), exportsOf(peek));
const witness = { [main]: 'import { read } from "../store/api.mjs";\nexport const value = read();\n', [storeApi]: 'export const read = () => 7;\n' };
const callerPath = { paths: ['src/keep.js'], production: [] }, takeCallerPath = { paths: ['archive/**', 'src/**'], production: ['archive/**', main] };
for (const [name, before, after, finding, ownership, sourceChange] of [
  ['exempts accepted source', map, fixtureMap({ nonhandwritten: [main] }), 'app adds nonhandwritten path ' + main], ['contracts an exemption', fixtureMap({ nonhandwritten: [main] }), map], ['raised budget', ...mapEdit(defaultBudget, 'budget = 21'), 'budget requires signed review'], ['wider path with no new files', ...mapEdit(appPaths, '["src/**", "unused/**"]'), 'app adds path unused/**'],
  ['wildcard broadening', ...mapEdit(appPaths, '["**"]'), 'app adds path **'], ['new component', map, map + future, 'budget requires signed review'], ['removed docs inventory', ...mapEdit('"docs/**",', '')], ['adds a public name', fixtureMap(privateUse), fixtureMap(privateUse, { public: [...publicUse.uses, ...privateUse.uses] }), ...reduction('reachIns')],
  ['adds a dependency', fixtureMap({ ...publicUse, deps: [] }), fixtureMap(publicUse), ...reduction('reachIns')], ['narrower path', ...mapEdit(appPaths, '["src/*"]')], ['extra path already covered', ...mapEdit(appPaths, '["src/**", "src/*"]')], ['narrows physical production', fixtureMap({ budget: undefined, productionbudget: 20 }), fixtureMap({ budget: undefined, productionbudget: 20, production: [] }), 'app drops production path ' + main], ['adds production path', ...mapEdit(production, 'production = ["src/**"]'), 'app adds production path src/**'], ['drops test path', fixtureMap({ tests: [testFile] }), map, 'app drops test path ' + testFile],
  ['equivalent recursive path replaces two depth ranges', ...recursive('["src/*", "src/*/**"]')], ['equivalent recursive path replaces three depth ranges', ...recursive('["src/*", "src/*/*", "src/*/*/**"]')], ['recursive path adds a missing intermediate depth', ...recursive('["src/*", "src/*/*/**"]'), 'app adds path src/**'],
  ['literal name cannot cover a wildcard at the same depth', ...recursive('["src/main.js", "src/*/**"]'), 'app adds path src/**'], ['lower budget', ...mapEdit(defaultBudget, 'budget = 1'), 'budget requires signed review'], ['erases uses', fixtureMap(privateUse), map, ['use binding ["app","name:project.write","project"]', reduction('reachIns')[0]], true],
  ...Object.entries(claims).map(([key, values]) => ['erases ' + key, fixtureMap({}, { [key]: values }), fixtureMap({ [key]: [] }, { [key]: values }), ...reduction('duplicateOwners')]),
  ['deletes command and config claims', fixtureMap({}, claims), fixtureMap({ commands: [], config: [] }, claims), ...reduction('duplicateOwners', '2 -> 0')], ['replaces a role', fixtureMap({}, { role: 'app' }), fixtureMap({}, { role: 'caller' }), ...reduction('duplicateOwners')], ['removes an empty component', map + future, map, ...reduction('components', '3 -> 2')],
  ...[
    ['same public binding', bound, bound], ['additional public binding', bound, bindingMap(uses(read, peek))], ['unlisted source call', emptyBindings, emptyBindings], ['delete public binding', bound, emptyBindings, lostRead], ['delete local binding', localBindings, bindingMap({ ...exportsOf(read), ...uses() }, exportsOf(peek)), 'use binding ["app","name:store.read","app"]'],
    ['substitute equally legal token', bound, bindingMap(uses(peek)), lostRead], ['transfer public name from store to app', bound, localBindings, lostRead], ['rename provider', bound, bindingMap({}, {}, {}, ['app', 'provider']), lostRead], ['rename caller', bound, bindingMap({}, {}, {}, ['client']), lostRead],
    ['split public name to existing owner', bound, bindingMap({}, exportsOf(peek), exportsOf(read)), lostRead], ['merge store into app', bound, bindingMap({ paths: ['src/**', ...storePaths], production: [main, storeApi],
      ...exportsOf(read, peek), deps: ['archive'] }, null, { deps: [] }), lostRead],
    ['rename token everywhere', bound, bindingMap(uses(get), exportsOf(get, peek)), lostRead], ['reassign caller path and use', bound, bindingMap({ ...callerPath, ...uses() }, {}, { ...takeCallerPath, ...uses(read) }), lostRead], ['reassign caller path only', bound, bindingMap(callerPath, {}, takeCallerPath), 'archive adds path src/**'], ['relocate actual caller and use', bound, bindingMap(uses(), {}, uses(read)), undefined, { [main]: null, [movedCaller]: witness[main] }],
  ].map(([name, before, after, finding, change]) => [name, before, after, finding, false, change ?? {}]),
]) scenario((ownership ? 'map-only ownership: ' : 'map loosening: ') + name, f => {
  f.edit({ [mapFile]: before, ...(sourceChange ? witness : {}) }); if (!sourceChange) f.expect(0, 'init');
  doesNotMatch(messages(f.check('unknown', undefined, { [mapFile]: after })), /^LOOSENED /m);
  const base = f.baseline({ [mapFile]: before });
  const checkMap = ref => {
    const receipt = f.check(ref ? (finding ? 'fail' : 'pass') : 'unknown', ref, ref ? undefined : { [mapFile]: after });
    if (finding) ok([finding].flat().every(item => receipt.diagnostics.includes('LOOSENED ' + item)), messages(receipt));
    else doesNotMatch(messages(receipt), /^LOOSENED /m);
    return receipt;
  };
  if (!sourceChange) checkMap();
  if (name === 'raised budget') {
    const head = f.commit('Raise owner limit'), { budget } = f.check(1, base);
    deepEqual(budget, budgetEdge(f, base, head, [['app', 20, 21]]));
    signBudget(f, { ...budget, changes: [] }); f.check(1, base); for (const valid of [false, true]) { signBudget(f, budget, valid); f.check(valid ? 'pass' : 1, base); }
  }
  if (!ownership && !sourceChange) return;
  const changes = sourceChange ?? { [projectPage]: f.read(projectPage) + '\nUpdated notes.\n' };
  if (ownership || before !== after) f.commit('Edit map and fixture', { [mapFile]: after, ...changes });
  const receipt = checkMap(base);
  if (ownership) return f.review(base, Number(name === 'removes an empty component'), { [main]: 'const consolidated = true;\n' }, 'Change implementation');
  const { base: prior, candidate } = receipt;
  deepEqual([prior, candidate].map(snapshot => snapshot.totals.reachIns), [0, 0]);
  if (name !== 'transfer public name from store to app') return;
  deepEqual([candidate.totals, candidate.findings], [prior.totals, prior.findings]);
  sameOwners(receipt, ['app', 'archive', 'store']);
});
for (const [fields, count] of [[{}, 0], [privateUse, 1]]) scenario('unknown coverage resolving to ' + count, f => {
  const receipt = f.review(f.baseline({ [mapFile]: fixtureMap({ uses: undefined }) }), 'unknown', { [mapFile]: fixtureMap(fields) }, 'Declare uses');
  deepEqual([receipt.base.totals.reachIns, receipt.candidate.totals.reachIns], [null, count]);
  doesNotMatch(messages(receipt), /REGRESSION reachIns/);
});
const numbered = (prefix, count) => Array.from({ length: count }, (_, index) => prefix + index);
const publicNames = numbered('project.api', 7489), privateKeys = numbered('private.key', 41), ownDocs = numbered('documentation.helper', 8);
const extras = { editing: ['edit.mode', 'edit.limit', 'edit.format'], diagnostics: ['diagnostics.level'] };
const extraKeys = Object.values(extras).flat(), configUses = keys => keys.map(key => 'config:' + key);
const inventory = (docs, extra) => fixtureMap({ uses: uses(...publicNames).uses.concat(configUses(privateKeys)) },
  { ...exportsOf(...publicNames), config: privateKeys.concat(extraKeys), budget: 1e6 }) + [
  ['documentation', { names: ownDocs, uses: docs ? uses(...publicNames.slice(0, 19), ...ownDocs.slice(0, docs)).uses : undefined, config: ['documentation.revision' + docs] }],
  ...Object.entries(extras).map(([name, keys]) => [name, { uses: configUses(extra ? keys : []) }]),
  ...numbered('owner', 22).map(name => [name, {}]),
].map(([name, fields]) => component(name, { paths: [name + '/**'], page: projectPage, deps: ['project'], ...fields })).join('');
function inventorySize(map) {
  const components = map.split('\n[components.').slice(1).map(section => [section.split(']')[0],
    Object.fromEntries(Array.from(section.matchAll(/^(names|config|commands|uses) = (.+)$/gm), ([, key, value]) => [key, [...new Set(JSON.parse(value))]]))]);
  const claims = Object.groupBy(components.flatMap(([owner, { names, config, commands }]) =>
    [...uses(...names).uses, ...configUses(config), ...commands.map(cmd => 'command:' + cmd)].map(token => ({ token, owner }))), claim => claim.token);
  const pairs = components.flatMap(([caller, { uses = [] }]) => uses.map(token => ({ caller, token })));
  const external = pairs.filter(({ caller, token }) => claims[token]?.length === 1 && claims[token][0].owner !== caller);
  return [external.length, ...[pairs, external].map(uses => uses.filter(({ caller }) => caller === 'documentation').length)];
}
for (const [name, baseExtra, candidateExtra, omitDocs, counts, verdict, sizes] of [
  ['seed and adoption', false, false, false, [41, 41], 'pass', [[7549, 26, 19], [7549, 27, 19]]], ['four additional private uses', false, true, false, [41, 45], 'fail', [[7549, 26, 19], [7553, 27, 19]]], ['documentation omitted on both sides', true, true, true, [null, null], 'unknown', [[7534, 0, 0], [7534, 0, 0]]], ['restored documentation with four uses on both sides', true, true, false, [45, 45], 'pass', [[7553, 26, 19], [7553, 27, 19]]],
]) scenario('inventory: ' + name, f => {
  const maps = [baseExtra, candidateExtra].map((extra, index) => inventory(omitDocs ? 0 : 7 + index, extra));
  deepEqual(maps.map(inventorySize), sizes);
  const receipt = f.review(f.baseline({ [mapFile]: maps[0] + '# Seeded\n' }), verdict, { [mapFile]: maps[1] + '# Adopted\n' }, 'Adopt inventory');
  deepEqual([receipt.base, receipt.candidate].map(s => [s.totals.reachIns, s.useCoverage]), counts.map(count => [count, coverage(27)]));
  sameOwners(receipt, ['app', 'documentation', 'editing', 'diagnostics', 'project', ...numbered('owner', 22)]);
  if (verdict === 'fail') for (const key of extraKeys) match(messages(receipt), new RegExp('NEW reachIns/reach_in .*config:' + key));
});
for (const [name, before, after, category, counts, note] of [
  ['structure rises when docs fall', { [appPage]: '# App\n\n### Features\n' }, { [appPage]: appBody, stray: 'x\n' }, 'structure', '0 -> 1'], ['docs rises when structure falls', { stray: 'x\n' }, { stray: null, [projectPage]: projectTitle + '[Missing](missing.md)\n' }, 'docs', '0 -> 1'], ['structure rises from 1 to 2', { stray1: 'x\n' }, { stray2: 'x\n' }, 'structure', '1 -> 2'],
  ['docs rises from 1 to 2', { [appPage]: appBody + '[one](bad)\n' }, { [projectPage]: projectTitle + '[two](bad)\n' }, 'docs', '1 -> 2'], ['owned pages on both sides', { 'docs/orphan1.md': '# Orphan\n' }, { 'docs/orphan2.md': '# Orphan\n' }, 'docs', null],
  ['duplicate owners rise as lines fall', { [main]: 'one\ntwo\n' }, { [main]: 'one\n', [mapFile]: fixtureMap({}, { role: 'app' }) }, 'duplicateOwners', '0 -> 1'], ['reach-ins rise', {}, { [mapFile]: map.replace(use(), use('write')) }, 'reachIns', '0 -> 1'], ['component count with Hull-New still ratchets', {}, { [mapFile]: map + future }, 'components', '2 -> 3', 'Hull-New: future Own isolated work'],
]) scenario('ratchet: ' + name, f => {
  const { base: prior, candidate, diagnostics } = f.review(f.baseline(before), counts ? 1 : 0, after, note && 'Propose ownership\n\n' + note);
  deepEqual(diagnostics.filter(line => line.startsWith('REGRESSION ')), counts ? ['REGRESSION ' + category + ' ' + counts] : []);
  if (!counts) deepEqual([prior.totals.docs, candidate.totals.docs], [0, 0]);
  if (note) ok(diagnostics.includes('LOOSENED budget requires signed review'));
});
scenario('accepted removal advances the ratchet with a stale committed cache', f => {
  const base = f.baseline({ stray: 'bad\n' });
  deepEqual(f.check('unknown', undefined, { stray: null }).candidate.totals, zero);
  deepEqual(f.recorded(), { ...zero, structure: 1, identities: { 'structure/unmapped_file [[],"stray"]': 1 } });
  f.review(base, 0, {}, 'Accept removal without refreshing cache'); match(messages(f.check('unknown', undefined, { stray: 'bad again\n' })), /^REGRESSION structure 0 -> 1$/m);
});
for (const [name, bytes, status, legacy, followUp, ambiguous] of [
  ['counts-only baseline is measured', 'edited\n', 1, true], ['new identity survives an unrelated follow-up commit', 'edited\n', 1, false, true], ['unique unchanged bytes preserve the finding subject', 'original\n', 0], ['ambiguous unchanged bytes give no move exception', 'original\n', 1, false, false, true],
]) scenario('snapshot: ' + name, f => {
  const initial = { old: 'original\n', ...(ambiguous && { duplicate: 'original\n' }) };
  const base = legacy ? f.commit('Legacy baseline', { ...initial, [mapFile]: map.replace(production + '\n', ''), [scoreFile]: '{"structure":1,"docs":0}\n' }) : f.baseline(initial);
  if (legacy) f.check('unknown', undefined, { [mapFile]: map });
  const move = { old: null, new: bytes }, changes = followUp ? { [main]: 'follow-up\n' } : move;
  if (followUp) f.baseline(move);
  const output = messages(f.review(base, status, changes, 'Candidate')); if (status) match(output, /^NEW structure\/unmapped_file \[\[\],"new"\]/m);
  doesNotMatch(output, /^REGRESSION /m);
});
scenario('growing occurrences fail even if category count is equal', f => {
  f.baseline({ [appPage]: '# App\n\n[one](one)\n', [projectPage]: projectTitle + '[other](other)\n' });
  const receipt = f.check('unknown', undefined, { [appPage]: '# App\n\n[one](one) [two](two)\n', [projectPage]: '# Project\n' });
  match(messages(receipt), /^INCREASED docs\/link .* 1 -> 2$/m);
  deepEqual([/^REGRESSION /m.test(messages(receipt)), receipt.candidate.findings['docs/link [["project"],"docs/app.md"]']], [false, 2]);
});
for (const exempt of [false, true]) scenario(exempt ? 'reviewed files keep their token ratio at merge' :
  'a clean merge can regress the test proportion absent on its branch', f => {
  const spec = exempt ? 'src/vendor/*' : testFile, policy = fixtureMap({ tests: [spec], ...(exempt && { nonhandwritten: [main, spec] }) });
  const base = f.baseline({ [mapFile]: policy, [main]: three, ...(exempt && { [spec]: '' }) }), target = f.commit('Reduce production tokens', { [main]: 'one\n' });
  if (exempt) deepEqual(f.check(0, base).deltas.app, delta(0, -2));
  feature(f, base); f.review(base, 'pass', { [spec]: three, [mapFile]: policy + '# Test policy\n' }, 'Add tests');
  const fail = f.check('fail', target), unknown = f.check('unknown', 'missing-ref');
  match(messages(fail), /^REGRESSION test_proportion app 0 -> 2$/m);
  f.git('merge', '--no-edit', target); const trees = f.git('rev-parse', target + '^{tree}', 'HEAD^{tree}').split('\n');
  f.put('.git/index', 'damaged index\n');
  deepEqual([[fail.base.tree, fail.candidate.tree], fail.checker, fail.base.map, fail.candidate.map, fail.paths],
    [trees, checker, sha256(policy), sha256(f.read(mapFile)), [mapFile, spec]]);
  deepEqual(fail.deltas, { app: delta(exempt ? 0 : 3, 0, 3), project: delta() });
  deepEqual([fail.base.findings, fail.candidate.findings], [{}, {}]);
  deepEqual([fail.candidate.totals, unknown.base.totals, unknown.paths], [zero, null, null]);
  f.check('unknown');
});
test('Action: both workflow views pin the integrated checkout and full ancestry', () => [workflow, source('../.github/workflows/hull.yml')].forEach(yaml => {
  doesNotMatch(yaml, /pull_request\.head\.sha/);
  match(yaml, /uses: actions\/checkout@[^\n]+\n\s+with: \{ fetch-depth: 0,/);
}));
test('Action: check step exports the pinned dependency paths', () => matchAll(workflow,
  /^ {10}export +(?:[^\n]+ )?NODE_PATH="\$RUNNER_TEMP\/hull\/node_modules"(?= |$)/m,
  /^ {10}export +(?:[^\n]+ )?HULL_SHFMT="\$RUNNER_TEMP\/hull\/shfmt"(?= |$)/m));
scenario('Action: new branch uses the merge base with the default branch', f => {
  const base = f.baseline({ [mapFile]: fixtureMap({}, { budget: 1e5 }), '.hull/hull.mjs': scorerSource, 'src/tool.sh': 'x', stray: 'x\n' });
  f.git('update-ref', 'refs/remotes/origin/default/lane', f.baseline({ [mapFile]: fixtureMap({ budget: 22 }, { budget: 1e5 }), 'default-only': 'x\n' })); feature(f, base);
  f.baseline({ [mapFile]: fixtureMap({ budget: 21 }, { budget: 1e5 }), 'feature-only': 'x\n' });
  const shell = workflow.split('        run: |\n')[1].replace(/^ {10}/gm, '').replace(/^npm install[\s\S]*?(?=^checker=)/m, '');
  const env = { ...process.env, LC_ALL: 'C', HULL_DEFAULT_BRANCH: 'default/lane' };
  for (const HULL_BASE of ['0'.repeat(40), base]) {
    const result = spawnSync('bash', ['-eo', 'pipefail', '-c', shell], { cwd: f.root, encoding: 'utf8', env: { ...env, HULL_BASE } });
    matchAll(messages(expectResult(result, 1, true)), /^LOOSENED budget requires signed review$/m, /^REGRESSION structure 1 -> 2$/m);
  }
  match(workflow, /^          HULL_DEFAULT_BRANCH: \$\{\{ github\.event\.repository\.default_branch \}\}$/m);
});
const ownedCharge = async bytes => await charge('toml', bytes) + await charge('markdown', appBody) + await charge('markdown', projectDoc('[App](app.md#features)\n'));
const seed = async (app = {}, spare = 0, owner = 'app') => {
  const project = { layer: app.layer };
  return fixtureMap({ budget: 3, ...app }, { ...project, budget: await ownedCharge(fixtureMap(app, project)) + spare }, [owner]);
};
const policy = async (f, base, outcome, app) => f.review(base, outcome, { [mapFile]: await seed(app) }, 'Adopt policy'), survey = { [mapFile]: null, [main]: three, 'old.txt': 'Unowned\n' };
const adoption = (name, run) => scenario('adoption: ' + name, f => run(f, f.commit('Survey', survey)));
for (const physical of [false, true]) for (const cap of [2, 3, 4]) for (const signed of [false, true])
  adoption((physical ? 'physical' : 'ordinary') + ' cap ' + cap + (signed ? ', signed' : ', unsigned'), async (f, base) => {
    const app = physical ? { budget: undefined, productionbudget: cap, nonhandwritten: [main] } : { budget: cap };
    const spare = Number(signed && !physical && cap === 2), owner = !physical && cap >= 3 ? 'constructor' : 'app';
    if (owner === 'constructor') for (const neighbor of ['__proto__', 'toString']) match(messages(f.check('unknown', undefined, { [mapFile]: await seed(app, spare, neighbor) })), /unsupported map syntax/);
    const head = f.commit('Adopt policy', { [mapFile]: await seed(app, spare, owner) }), owned = await ownedCharge(f.read(mapFile));
    const edge = budgetEdge(f, base, head, [[owner, null, physical ? 'production:' + cap : cap], ['project', null, owned + spare]]);
    if (signed) signBudget(f, edge); const fits = cap >= 3 && (cap === 3 || signed), receipt = f.check(fits ? 'pass' : 'fail', base);
    deepEqual([receipt.budget, receipt.deltas, receipt.candidate.findings['structure/unmapped_file [[],"old.txt"]']],
      [edge, { [owner]: delta(physical ? 0 : 3, 3), project: delta(owned) }, 1]);
    if (signed) match(messages(receipt), /^Hull-Budget: /m);
    if (!fits) return match(messages(receipt), cap > 3 ? /budget requires signed review/ : physical ? /production budget contract app/ : /ADOPTION charge exceeds budget app/);
    const within = three + (cap === 4 ? 'fourth\n' : '');
    f.review(head, 'pass', { [main]: within, [projectPage]: projectDoc('[Application](app.md#features)\n') }, 'Stay within cap');
    match(messages(f.review(head, 'fail', { [main]: within + 'extra\n' }, 'Cross cap')), /^NEW structure\/budget_overrun /m);
  });
const newUnmapped = /^NEW structure\/unmapped_file \[\[\],"new\.txt"\] 0 -> 1$/m;
for (const [name, fields, detail, changes] of [
  ['added stray', {}, newUnmapped, { 'new.txt': survey['old.txt'] }], ['renamed stray', {}, newUnmapped, { 'old.txt': null, 'new.txt': survey['old.txt'] }],
  ...[['undeclared uses', { uses: undefined }], ['unresolved use', uses('project.unknown')], ['unknown dependency', { deps: ['missing'] }]]
    .map(([name, fields]) => [name, fields, /unverified_coverage/]),
  ['foreign exemption', { nonhandwritten: [projectPage] }, /nonhandwritten/], ['physical tests exceed production', { budget: undefined, productionbudget: 3, tests: [testFile] }, /^REGRESSION test_proportion app 0 -> 1$/m],
]) adoption(name, async (f, base) => {
  f.edit(changes);
  if (fields.tests) f.put(testFile, three + 'extra\n');
  match(messages(await policy(f, base, fields.tests || changes ? 'fail' : 'unknown', fields)), detail);
  if (!changes) await policy(f, base, 'pass', fields.tests ? { nonhandwritten: [testFile] } : undefined);
});
for (const tip of [true, false]) adoption('history: unreadable ' + (tip ? 'tip' : 'ancestor') + ' subtree', async f => {
  const old = f.commit('Old tree', { 'old/deep/file': 'old\n' }), oid = f.git('rev-parse', old + ':old/deep');
  f.put('old/deep/file', null); const base = tip ? old : f.commit('Remove subtree');
  f.put('.git/objects/' + oid.slice(0, 2) + '/' + oid.slice(2), null);
  await policy(f, base, 'unknown');
});
for (const name of ['same map', 'looser map', 'move', 'case', 'merge', 'graft', 'replace', 'shallow', 'missing commit', 'missing tree', 'shallow first'])
  adoption('history: ' + name, async (f, root) => {
    const missing = name.startsWith('missing'), shallow = name.startsWith('shallow'), fresh = missing || name === 'shallow first';
    const prior = fresh ? f.commit('Old tree', { old: 'old\n' }) : f.baseline({ [mapFile]: await seed() }), moved = { move: 'old/map.toml', case: '.hull/Map.toml' }[name];
    if (name === 'merge') {
      f.git('reset', '--hard', root); f.git('merge', '-s', 'ours', '--no-ff', '--no-edit', prior);
    } else f.commit('Remove original path', fresh ? { old: null } : { [mapFile]: null, [scoreFile]: null, ...(moved && { [moved]: await seed() }) });
    const base = f.git('rev-parse', 'HEAD');
    if (name === 'replace') f.git('replace', base, root);
    if (name === 'graft' || shallow) f.put(shallow ? '.git/shallow' : '.git/info/grafts', base + '\n');
    if (missing) {
      const oid = f.git('rev-parse', prior + '^{' + name.slice(8) + '}'); f.put('.git/objects/' + oid.slice(0, 2) + '/' + oid.slice(2), null);
      match(messages(f.check('unknown', undefined, { [mapFile]: await seed() })), /fatal|error/i);
    }
    const diagnostic = shallow ? /incomplete target history/ : missing ? /fatal|error/i : /target history contains/;
    match(messages(await policy(f, base, 'unknown', { budget: name === 'looser map' ? 4 : 3 })), diagnostic);
  });
for (const [name, file] of [
  ['deletion', mapFile], ['absent'], ['directory', mapFile + '/nested'], ['case variant', '.hull/Map.toml'], ['symlink', '.hull/alternate'], ['gitlink', mapFile], ['parent gitlink', '.hull'],
]) adoption('regular canonical map: ' + name, async (f, root) => {
  const base = name === 'deletion' ? f.commit('Adopt policy', { [mapFile]: await seed() }) : root;
  if (name.endsWith('gitlink')) {
    f.index('160000', root, file); f.git('commit', '-qm', 'Add gitlink');
  } else if (file) {
    if (name === 'symlink') fs.symlinkSync('alternate', path.join(f.root, mapFile));
    f.commit('Alter policy path', { [file]: name === 'deletion' ? null : await seed() });
  }
  match(messages(f.check('unknown', base)), /expected a regular file at \.hull\/map\.toml/);
  f.git('reset', '--hard', root); await policy(f, root, 'pass');
});
for (const offTarget of [true, false]) adoption(offTarget ? 'off-target policy' : 'transient candidate policy', async (f, root) => {
  feature(f, root); f.commit('Draft policy', { [mapFile]: map });
  if (offTarget) f.git('checkout', 'main'); else f.commit('Discard draft', { [mapFile]: null });
  await policy(f, root, 'pass');
  if (!offTarget) return;
  f.git('merge', '-s', 'ours', '--no-edit', 'feature'); await policy(f, f.commit('Remove merged policy', { [mapFile]: null }), 'unknown');
});
for (const [name, file, data, fault] of [['index', '.git/index', 'bad'], ['file', 'docs/note.txt', 'note', ['readFileSync', 'note.txt', 'EIO']]])
  scenario('init refuses an unreadable ' + name, f => {
    f.put(file, data);
    const result = f.runScorer(['init', '--state', '.hull'], fault && importFault(fault, false));
    deepEqual([result.status, fs.existsSync(path.join(f.root, scoreFile))], [1, false]);
  });
for (const [option, value] of [['--root', ''], ['--state', '--example']]) scenario('invalid operand for ' + option, f => {
  f.put('--example/map.toml', map);
  match(f.expect(1, 'init', option, value).stderr, /invalid option/);
});
scenario('init --state refuses a symlinked map', (f, t) => {
  const state = fs.mkdtempSync(f.root + '-state-'), real = path.join(state, 'real.toml'), file = path.join(state, 'map.toml');
  t.after(() => fs.rmSync(state, { recursive: true, force: true }));
  fs.writeFileSync(real, map); fs.symlinkSync('real.toml', file); f.expect(1, 'init', '--state', state);
  equal(fs.existsSync(path.join(state, 'score.json')), false);
  fs.renameSync(real, file);
  const before = f.git('status', '--porcelain'); f.expect(0, 'init', '--root', f.root, '--state', state);
  deepEqual(JSON.parse(fs.readFileSync(path.join(state, 'score.json'), 'utf8')), { ...zero, identities: {} });
  deepEqual([f.git('status', '--porcelain'), fs.existsSync(path.join(f.root, scoreFile))], [before, false]);
});
for (const [name, before, after, diagnostic] of [
  ['misowned test declaration', 'tests = []', 'tests = ["docs/app.md"]', /invalid tests paths for component app/], ['unsupported wildcard', 'src/**', 'src/*.js'], ['backslash in declared path', '["src/**"]', '["src/**","win\\\\name"]', /invalid map fields/], ['noncanonical path', 'src/**', 'src/../**'], ['extra wildcard path', '["src/**"]', '["src/**", "lib/*.js"]'], ['interior recursion', '["src/**"]', '["src/**/x"]'], ['dot segment', '".gitignore"', '"./.gitignore"'], ['empty segment', '".gitignore"', '"a//b"'], ['parent segment', '".gitignore"', '"../x"'], ['spaced token', '["npm test"]', '["npm test "]'], ['control token', '["npm test"]', '["npm\\ttest"]'], ['string list', 'commands = ["npm test"]', 'commands = "npm test"'], ['role spelling', 'role = "app"', 'role = "App"'], ['missing role', 'role = "app"\n', ''], ['wildcard production', production, 'production = ["src/*.js"]'], ['non-Markdown page', appPageField, 'page = "src/main.js"'], ['overlapping test and production', 'tests = []', 'tests = ["src/main.js"]'], ['top-level key', 'docs = [', 'mystery = 1\ndocs = ['], ['duplicate component', '[components.app]', '[components.project]\nrole = "x"\npaths = ["x/**"]\nbudget = 1\n[components.app]'],
  ...[['foreign exemption', '20\nnonhandwritten = ["docs/app.md"]'], ['absent literal exemption', '20\nnonhandwritten = ["src/*"]'],
    ['unknown keys', '20\nmystery = []'], ['noninteger budget', '"20"'], ['ambiguous budget unit', '20\nproductionbudget = 20'],
    ['duplicate field', '20\nbudget = 20'], ['duplicate layer', '20\nlayer = 1\nlayer = 1', /duplicate map key layer/],
    ['missing layer', '20\nlayer = 1', /invalid layer/]].map(([name, value, diagnostic]) => [name, defaultBudget, 'budget = ' + value, diagnostic]),
]) scenario('invalid map: ' + name, f => {
  f.alter(before, after); const { stderr } = f.expect(1, 'init');
  if (diagnostic) match(stderr, diagnostic);
  equal(fs.existsSync(path.join(f.root, scoreFile)), false);
});
test('init contract: malformed map exception is documented', () => {
  match(source('../skill/SKILL.md'), /A malformed map fails validation before the score is written\./); match(scorerSource, /\/\/ .*A malformed map fails validation before the baseline write\./);
});
scenario('outside consumer installs Hull from the template', f => {
  f.baseline({ [mapFile]: source('../template/map.toml'), '.hull/hull.mjs': scorerSource,
    '.github/workflows/hull.yml': workflow, 'README.md': projectTitle, [appPage]: null, [projectPage]: null });
  deepEqual(f.recorded(), { ...zero, components: 1, identities: {} });
  execFileSync(process.execPath, ['.hull/hull.mjs', 'check'], { cwd: f.root });
});
test('cold grammar charges initialize the parser once', () => {
  const child = spawnSync(process.execPath, ['--test-name-pattern=50 statements$', '-e', `const { Parser } = require('web-tree-sitter'), { init } = Parser;
    let ready;
    Parser.init = () => { console.error('init'); return ready ??= init.call(Parser); };
    import(process.argv[1]);`, import.meta.filename], { encoding: 'utf8' });
  equal(expectResult(child, 0).stderr, 'init\n');
});
scenario('Bash refuses missing, tampered and directory shfmt paths', f => {
  const base = f.baseline(), file = path.join(f.root, '.git/shfmt');
  fs.writeFileSync(file, '#!/bin/sh\nexec "$PINNED_SHFMT" "$@"\n', { mode: 0o755 });
  f.commit('Add Bash', { 'src/a.sh': 'echo hello\n' });
  const rows = [file + '.missing', file, path.dirname(file)];
  deepEqual(rows.map(HULL_SHFMT => {
    const env = { ...process.env, PINNED_SHFMT: process.env.HULL_SHFMT, HULL_SHFMT };
    const result = spawnSync(process.execPath, [scorer, 'check', '--base', base], { cwd: f.root, encoding: 'utf8', env });
    ifError(result.error);
    return [result.status, messages(JSON.parse(result.stdout))];
  }), rows.map(() => [1, 'unpinned dependency shfmt: set HULL_SHFMT to mvdan/sh v3.12.0']));
});
const body = (n, line, glue) => Array.from({ length: n }, (_, i) => line(i)).join(glue), js = n => body(n, i => `console.log(${i})`, ';'), sh = n => body(n, i => `echo s${i}`, '; ');
const b64 = s => Buffer.from(s).toString('base64'), hex = s => Buffer.from(s).toString('hex');
const punctuation = s => [...Buffer.from(s)].map(b => [6, 4, 2, 0].map(k => '!()+'[(b >> k) & 3]).join('')).join('');
const attacks = n => [
  ['JS plain', 'javascript', js(n) + '\n'], ['atob', 'javascript', `eval(atob(${JSON.stringify(b64(js(n)))}));\n`], ['hex Buffer', 'javascript', `eval(Buffer.from(${JSON.stringify(hex(js(n)))},"hex").toString());\n`],
  ['punctuation-only string', 'javascript', `eval(d(${JSON.stringify(punctuation(js(n)))}));\n`], ['hex in a text file', 'text', hex(js(n)) + '\n'],
  ['JS reads its block comment', 'javascript', `eval(require('fs').readFileSync(__filename,'utf8').split('/*!')[2].split('*/')[0]);\n/*!${js(n)}*/\n`],
  ['identifier payload', 'javascript', `function _${hex(js(n))}(){};eval(Buffer.from(_${hex(js(n))}.name.slice(1),'hex')+'');\n`], ['BigInt payload', 'javascript', `eval(Buffer.from(0x${hex(js(n))}n.toString(16),'hex')+'');\n`],
  ['Bash plain', 'bash', sh(n) + '\n'], ['xxd pipe', 'bash', `echo ${hex(sh(n))} | xxd -r -p | bash\n`],
];
const charged = { 50: [150, 68, 105, 200, 99, 150, 209, 106, 100, 66], 5000: [15000, 7410, 11118, 22225, 11112, 15000, 22235, 11119, 10000, 7366] };
for (const n of [50, 5000]) test('charge grows with the body: ' + n + ' statements', async () => {
  const rows = attacks(n), charges = await Promise.all(rows.map(([, lang, source]) => charge(lang, source)));
  deepEqual(charges, charged[n]);
  rows.forEach(([name], index) => { if (!name.endsWith('plain')) ok(charges[index] >= 0.45 * charges[name.startsWith('JS') || index < 8 ? 0 : 8], name); });
});
const quote = s => "'" + s.replaceAll("'", "'\\''") + "'", program = js(50), script = sh(50);
const quotedProgram = quote(program), quotedScript = quote(script);
const seeded = seed => () => { seed = (seed + 0x6d2b79f5) >>> 0; let t = Math.imul(seed ^ (seed >>> 15), 1 | seed); t = (t + Math.imul(t ^ (t >>> 7), 61 | t)) ^ t; return ((t ^ (t >>> 14)) >>> 0) / 4294967296; };
const values = ['alpha beta', 'one two three four five six', 'x', 'path to a file', 'a1 b2 c3 d4 e5 f6 g7 h8 i9', 'tab separated words here'];
const requotings = {
  javascript: { make: literal => `const f = (a) => ${literal};\n`, quotes: ["'", '"', '`'], join: ' + ', escapes: ['\\x20', '\\u0020', '\\u{20}'] },
  python: { make: literal => `f = lambda a: ${literal}\n`, quotes: ["'", '"', "'''", '"""'], join: ' ', escapes: ['\\x20', '\\u0020'] },
  bash: { make: literal => `echo ${literal}\n`, quotes: ["'", '"'], join: '', escapes: [] },
};
for (const seed of [421597698, 20261202]) for (const [lang, { make, quotes, join, escapes }] of Object.entries(requotings)) test('re-quoting and file bytes: ' + lang + ' seed ' + seed, async () => {
  const random = seeded(seed), pick = list => list[Math.floor(random() * list.length)];
  for (const value of values) {
    const canonical = await charge(lang, make("'" + value + "'"));
    for (let trial = 0; trial < 40; trial++) {
      const cuts = [0, ...[...value].map((_, index) => index).filter(index => index && random() < 0.15), value.length];
      const parts = cuts.slice(1).map((end, index) => value.slice(cuts[index], end)).map(part => {
        const mark = pick(quotes), text = escapes.length ? [...part].map(character => character === ' ' && random() < 0.5 ? pick(escapes) : character).join('') : part;
        return mark + text + mark;
      });
      const source = make(parts.join(join));
      equal(await charge(lang, source), Math.max(canonical, Math.ceil(Buffer.byteLength(source) / 16)), source);
    }
  }
});
const layouts = [
  ['javascript', 'const a = f(1, 2, [3, "x y"]);\nif (a) { g(a); }\n', 'const a =\n  f(\n    1,\n    2,\n    [ 3,\n      "x y" ]);\n\n\nif (a)\n{\n  g(a)\n  ;\n}\n'],
  ['bash', 'echo "a b" | grep c\nfor x in 1 2; do echo $x; done\n', 'echo   "a b" \\\n  | grep c\n\nfor x in 1 2\ndo\n  echo $x\ndone\n'], ['python', 'f(1, [2, 3])\nx = {"a": 1}\n', 'f(1,\n  [2,\n   3])\n\nx = {\n    "a": 1\n}\n'],
  ['toml', 'a = [1, 2]\n[t]\nb = "c d"\n', 'a = [\n  1,\n  2,\n]\n\n\n[t]\nb   =   "c d"\n'], ['yaml', 'a: [1, 2]\nb: c d\n', 'a:\n  - 1\n  - 2\nb:   c d\n'], ['json', '{"a":[1,2],"b":"c d"}', '{\n  "a": [\n    1,\n    2\n  ],\n  "b": "c d"\n}\n'],
];
layouts.push(['javascript', scorerSource.replace(/^ *\/\/.*/gm, ''), scorerSource]);
test('ordinary layout preserves charge', async () => {
  for (const [lang, compact, spread] of layouts) equal(await charge(lang, spread), await charge(lang, compact), lang);
});
test('code hidden in comments costs as plain code', async () => {
  const sed = 'eval "$(sed -n s/^#!!//p ', read = at => 'eval(require("fs").readFileSync(' + at + ') + "")';
  for (const [lang, mark, ...rows] of [['bash', '#!!', sed + '$0)"', 'f=$0\n' + sed + '$f)"', 'eval "$(cut -c4- $0)"', 'eval "$(perl -pe s/^#!!// $0)"', sed + 'r1.sh)"'], ['toml', '#!!', 'a = 1'], ['yaml', '#!!', 'a: 1'], ['jq', '#!!', '.a'], ['gitignore', '#!!', 'a/'], ['kotlin', '//', 'f(1)'], ['rust', '//', 'fn f() {}'],
    ['javascript', '//!', read('__filename'), read('new URL(import.meta.url)'), 'const me = import.meta.filename;\n' + read('me'), read('process.argv.at(1)')],
    ['python', '#!!', 'me = __file__\nexec(open(me).read()[3:])', 'import inspect, sys\nexec(inspect.getsource(sys.modules[__name__])[3:])']])
    for (const row of rows) equal(await charge(lang, row + script.replace(/^|; /g, '\n' + mark) + '\n'), 100, row);
});
test('leaf charges', async () => {
  const raw = '...............\\U00110000';
  const rows = {
    javascript: [
      [program + '\n', 150], [`eval(${JSON.stringify(program)});\n`, 151], [`new Function(${JSON.stringify(program)})();\n`, 152],
      [`require('child_process').execSync(${JSON.stringify('node -e ' + quotedProgram)});\n`, 155], [`require('child_process').spawnSync('node',[${JSON.stringify('--eval=' + program)}]);\n`, 155],
      ['x;\n'], ['//\nx;\n', 1], ['const a = [];\n', 2],
      [`x("${'abcdefgh'.repeat(10)}");\n`, 6],
      [`${'q'.repeat(160)};\n`, 11],
      ["`................${x}`; `a${x}b`; 'a'-'b'; f('a'/*c*/+'b')", 9],
      ["`\\7${o}\\b00O`;\n.1_0;\n/qqqqqqqqqqqqqqq/", 7],
      ["", 0], ["\u00a0".repeat(8) + ";", 2], ["\ufeffx;  \t\t\r\r\n\n\n   ", 2],
    ],
    bash: [
      [' '],
      [`node -e ${quotedProgram}\n`, 152], [`node --eval=${quotedProgram}\n`, 152], [`printf %s ${quotedProgram} | node\n`, 153],
      [`node <<<${quotedProgram}\n`, 151], [script + '\n', 100], [`bash -c ${quotedScript}\n`, 102],
      [`"$BASH" -c ${quotedScript}\n`, 103], [`nohup bash -c ${quotedScript}\n`, 103], [`xargs bash -c ${quotedScript}\n`, 103],
      [`bash -c -- ${quotedScript}\n`, 103], [`bash -s <<<${quotedScript}\n`, 102], [`echo ${quotedScript} | bash\n`, 102],
      [`bash <(printf %s ${quotedScript})\n`, 104], [`X=${quotedScript}\nbash -c "$X"\n`, 105], [`bash <<'EOF'\n${script.replaceAll('; ', '\n')}\nEOF\n`, 103],
      ["'" + raw + "'", 2],
      ["cat ${a//} <<!\n...........\\\n\\\\.\\\\\\x4\\\n1\n!\n\".............\\\\\\\\\\\n\\\nx41\" a\\\\\\\n\\\\\\\nb $?${#}\n", 14],
      ["echo $'...............\\\\x21' # note here\n", 3],
      ["X= f \"a\\qb\" $'a\\0b' `` $'\\U00110000' $'abc def\\q' $'\\xff'\necho $((a[n+1]))\ncat <<END\nxxxxxxxxxxxxxx\\$\nEND\n", 27],
      ["$'a\\uE000b'\nt<<END\na${x}b\nEND\n\"\\\\\\\\\\\\\\\\\\\\\\\\\\\\\\\\\\\\\\\\\\\\\\\\\\\\\\\\\\\\\\\\$(f)\\\\\\\\\\\\\\\\\\\\\\\\\\\\\\\\\\\\\\\\\\\\\\\\\\\\\\\\\\\\\\\\\"\n$'qqqqqqqqqqqqqqqq\\x4'\n\\U0000041\\U00000041\n$'1\\111'\n1''", 20],
      ["$'a\\U0010FFFFb'\nt<<'END'\nqqqqqqqqqqqqqq\\`\nEND\n1.5_$''\n$'a\\x4A'\"\\xAb\"\nlocal y\n#c _\nf(){ \"\";}\n$'1\\uD8001'\n$'\\u041\\\\1'\nt<<END\nqqqqqqqqqqqqqq\\`\nEND\n$'a\\u4b'\"\\u04ab\"\nA=()\nt<<END\n$z)a b\nEND\n$'\\u'\n\"0\\0\"", 31],
      ["local y=\n😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀$'\\q'\n$'\\11\\11'\n$'a\\U4b'\n$'a\\x4b'\n$'f\\xfff'\n$'😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀😀'\n\"qqqqqqqqqqqqqqq\\\"\"\n\"qqqqqqqqqqqqqqq\\$\"\n$'qqqqqqqqqqqqqqqq\\''\n$'qqqqqqqqqqqqqqqq\\?'", 22],
      ["o\\ \\ \\ \\ \\ \\ \\ \\ \n'1\\1'\n$'\n\n\n\n\n\n\n\n\n\n\n\n\n\n\n\n\\\n'\n$'a\\bb'\n$'a\\Eb'\n$'a\\vb'\n\"x\\x\"\n$'a\\\\\\f\\nb\\\\\\tc\\\\\\nd\\\\\\r\\ne'\n$'aaaaaaaaaaaaaaaa\\a'\n$'eeeeeeeeeeeeeeee\\e'", 20],
      ["$'qqqqqqqqqqqqqqqq\\\"'\n$'a\\uDFFFb'\n$'qqqqqqqqqqqqqqqq\\u4'\n$'1\\4\\U1F600'\n\"q$(f)q\"\nt<<\"END\"\nqqqqqqqqqqqqqq\\`\nEND\nt<<\\END\nqqqqqqqqqqqqqq\\`\nEND\nt<<END\nqqqqqqqqqqqqqqqq\\\\\nEND\nt<<END\nqqqqqqqqqqqqq\\\n  \nEND", 29],
      ["#!/bin/sh\n[[ a ]]\n\nt<<END\nqqqqqqqqqqqqqqq\\`\nEND", 6],
    ],
    text: [
      [program + '\n', 150], [script.replaceAll('; ', '\n') + '\n', 100],
      [raw, 2], ...['\\u{110000}', '\\uD800', '\\x00', '\\\n'].map(suffix => ['...............' + suffix, 2]),
      ['one two three\n', 3], ['東京都中央図書館', 2], ['𠀀'.repeat(5), 2],
      ['😀😀😀😀abcdefghijkl'.repeat(4) + '\n', 8],
      ["a\\x41b a\\U00110000b", 3],
      ["\\uD8000O0\\\n1\n0Xe5\\u{D00}\n0b_\n1_\\\n#\\x41\\xff\na\\uFF21b\n0X_\n0B1\n0o7\n\\u{a}\n1.51.57", 11],
      ["a\\uD801\\uDC00b", 2],
    ],
    markdown: [
      [raw, 2], ['`..........&amp;`', 2],
      ['# Title\n\nSome words here.\n', 4],
      ["a\\_b&#98;&amp;"],
      ["&nbsp;s;&#xD00;\nq&#XA;\na&#98;c\n&apos;_&lt;\na&gt;b\n&b;٣", 8],
      ["&quot;&quot;"],
      ["\\\\\\\\\\\\\\\\\\\\\\\\\\\\\\\\\\\\", 2],
      ["&lt;"], ["&apos;"], ["&amp;"], ["&nbsp;"],
      ["qqqqqqqqqqqqqq\\'\n", 2], ["qqqqqqqqqqqqqq\\?\n", 2], ["qqqqqqqqqqqqqq\\{\n", 2],
    ],
    python: [
      ["r'" + raw + "'", 2], ["rb'" + raw + "'", 2],
      ["('a' b'b')+'c'; r'\\n a'; f'a {y} b'; ('a' \\\n)+'b'", 10],
      ["(\"\\U0.2.5e+7\"'\\n\\7')\n((''#\n'')+'')\n\"T\\bF\\aG\"\n(R\"\\0v\"\"\\101\\r0\"\"\")\n(fb''+'')\n(bf''+'')\n('')+(rb'+''')\n'5\\u{0}'''\n(' \\ \\ \\ ''\\ \\ \\ \\ \\ ')\n('\n\n\n\n\n\n\n\n\n\n\n\n\n\n\n\n\\\n')\n''\"E\\v1\"", 21],
      ["(Br'''''')+(b'''\\e\\u{F600}0''')\n(''#c d\n\"2.5+٣٤\\ \\f\")\n('')\n(f\"7{y}\")+(\"5\")\n('E\\n'\"1\")\n(\"q\\t2\")(\"\")\n(\"\"#\n\"\\71U\"\"\")\n(\"\")(\"\\u{41\\f0\")\n''\"\"", 19],
      ["('''\\t0\\r\\t\\v{''')+(B\"\\U0001F600\")\n('')(\"u\\e0\")", 5],
    ],
    rust: [
      [' '], [' '.repeat(17), 2],
      ["fn f(){}", 3],
      ["macro_rules! m { ($x:expr) => { f($x,$x) } } m!(\"\"); m!(\"\");", 10],
      ["#[cfg(feature=\"fast\")] fn f<'a>(x:&'a str){}", 9],
      ["fn f(){m!(+ + + +);}", 4],
      ["m!(r#\"a\\u{41}b\"#);", 5],
      ["m!(br##\"a\\u{41}b\"##);", 5],
      ["m!(cr\"a\\u{41}b\");", 5],
      ["m!(\"a\\u{41}b\");", 2],
      ["m!(\"a\\\\u{41}b\");", 5],
      ["m!(\"a\\x5cu{41}b\");", 5],
      ["m!('\\u{10_FFFF}');", 2],
      ["m!(\"a\\u{4_1}b\");", 2],
      ["m!(c\"a\\u{4__1_}b\");", 2],
      ["m!(\"aAb\");", 2],
      ["fn f(){\"a\"+\"b\";}", 4],
      ["m!(b'\\xFF');", 2],
      ["m!(\"a\\\n    b\");", 2],
      ["", 0],
      ["fn f(){}                                                         ", 5],
      ["const LAST: char = '\\u{10_FFFF}';", 3],
      ["const NAME: &str = \"\\u{4_1} \\u{4_1}\";", 4],
      ["///\n//!\n/*!*/ /** */ /* /* */ */ fn f(){}", 3],
      ["m!(r\"\");", 2],
      ["m!(b\"\");", 2],
      ["m!(c\"\");", 2],
      ["fn f(){m!(r#\"a\\u{4_1}b\"#,\"\\u{4_1}\");}", 8],
      ["macro_rules! m { ($($x:ident)/* */ , //\n*) => {}; }", 4],
      ['macro_rules! m { ($($x:ident)"one two three four"*) => {}; }', 4],
      ["macro_rules! m { ($($x:ident) and *) => {}; }", 4],
      ...['b', 'c'].map(prefix => ['m!(' + prefix + '"abcdefghijklmno\r\n");', 2]),
    ],
    kotlin: [
      [' '],
      ['"""' + raw + '"""', 2],
      ["val a = \"\"\"raw\\n\"\"\"\nval b = \"x $y z\"\nval c = 1L + 0xFF", 14],
      ["\"a\"/*a\\U0000004a*/+\"000004a\\U0000004a\"\n\"\"\"$}${x}${x}${x}\"\"\"\n\"\"\".................\"\"\"\na=\"$x\"", 10],
    ],
    toml: [
      ["v='" + raw + "'", 3],
      ["\"application_key\"=\"\"\"a\\\n b\"\"\"", 2],
      ["a='''qqqqqqqqqqqqqqq'''\na=\"\"\"qqqqqqqqqqqqqqq\"\"\"\na=\"\"\"a\\\nqqqqqqqqqq\\u004a\\\n  c\"\"\"\na=\"a^\\U0001F600\"\na='qqqqqqqqqqqqqqqq'\na=\"qqqqqqqqqqqqqqqq\"\nb='²\\a\\U0001F600'\nc=\"\"\"\\uD800 d\"\"\"\ne=1", 19],
      ["a=\"\"\"\\\n\\\n\\\n\\\n\\\n\\\n\\\n\\\n\\\n\\\n\\\n\\\n\\\n\\\n\\\n\\\n\\\n\"\"\"", 3],
    ],
    gitignore: [
      ["a\\ b\n", 2],
      ["!  \\\\ \\\\ \\\\ \\\\ \\\\ \\\\  \n", 2],
    ],
    yaml: [
      [' '],
      ["'" + raw + "'", 2],
      ["%YAML 1.1\n---\na: &x 100000000000000000000000000000000\nb: *x\nc: 1:2", 10],
      ["# c"], ["# note\u2028---", 1],
      ["- {y}", 2],
    ],
    json: [
      ["[[],{}]"], [JSON.stringify(raw), 2], [JSON.stringify('................\0'), 2],
      ["[1.000000000000000,\".............\\\\uD800\\uDC00\\uD800\\\\uDFFF\"]", 4],
      ["[[{\"\":\"1E-3\"}], [[1000000000000000000000,\"\",true],1e00], \"0b2\\\\a\\\\U00000041\"]", 9],
    ],
    jq: [
      [' '],
      ["\"\\\n\\(.x)\\\n\", \"\\u{a}\", \"ffxffxffxffxff\\xff\"", 5],
      ["\"a\\\n a\\x4A\"", 2],
    ],
  };
  for (const [lang, cases] of Object.entries(rows)) for (const [source, tokens = 1] of cases)
    equal(await charge(lang, source), tokens, lang + ' ' + JSON.stringify(source));
});
const twoProduction = 'one;two;', threeTests = 'a;b;c;', fourTests = 'a;b;c;d;', fiveTests = 'a;b;c;d;e;';
for (const [name, parent, child, verdict, growth] of [
  ['tests may equal production', [twoProduction, 'a;b;'], [twoProduction, 'c;d;'], 'pass'], ['tests above production from a clean parent', [twoProduction, 'a;b;'], [twoProduction, threeTests], 'fail', '0 -> 1'],
  ['an inherited excess may stay', ['one;', threeTests], ['one;', 'd;e;f;'], 'pass'], ['an inherited excess may not grow', ['one;', threeTests], ['one;', fourTests], 'fail', '2 -> 3'],
  ['production growth buys test room', ['one;', threeTests], [twoProduction, fourTests], 'pass'], ['an excess may shrink', ['one;', threeTests], ['one;', 'a;'], 'pass'],
]) scenario('test proportion: ' + name, f => {
  f.alter('tests = []', testsField);
  const base = f.baseline({ [main]: parent[0], [testFile]: parent[1] }), receipt = f.review(base, verdict, { [main]: child[0], [testFile]: child[1] }, 'Change tests');
  if (growth) ok(receipt.diagnostics.includes('REGRESSION test_proportion app ' + growth), messages(receipt));
  else doesNotMatch(messages(receipt), /test_proportion/);
});
for (const [field, invalid] of [['testexcess', /invalid map fields for component app/], ['layer', /invalid layer for component app/]])
  scenario('invalid ' + field, f => {
    for (const [index, value] of ['x', 2 ** 53, -1, 1.5].entries())
      match(messages(f.check('unknown', undefined, { [mapFile]: fixtureMap({ [field]: value }) })),
        index < 2 ? invalid : /unsupported map syntax/);
  });
const excessMap = testexcess => fixtureMap({ tests: [testFile], testexcess });
const excessBase = (f, ceiling, tests) => f.baseline({ [mapFile]: excessMap(ceiling), [main]: 'one;', [testFile]: tests });
for (const [name, value, verdict, diagnostic, signed, ceiling, tests = threeTests] of [
  ['unsigned raise', 4, 'fail', /signed review/], ['signed raise', 4, 'pass', /^/, true],
  ['ceiling', 3, 'fail', /app 3 -> 4/, true],
  ['lowered ceiling', 2, 'fail', /^REGRESSION test_proportion app 2 -> 4$/m, false, 4, fiveTests],
  ['unchanged ceiling', 5, 'pass', null, false, 5, fourTests],
]) scenario('test excess: ' + name, f => {
  const base = excessBase(f, ceiling, tests);
  const edits = diagnostic ? { [mapFile]: excessMap(value), [testFile]: fiveTests } : { [main]: twoProduction };
  const head = f.commit('Change excess', edits);
  if (signed) signBudget(f, budgetEdge(f, base, head, [['app', 'testexcess:2', 'testexcess:' + value]]));
  const output = messages(f.check(verdict, base));
  if (diagnostic) match(output, diagnostic);
  else doesNotMatch(output, /LOOSENED|REGRESSION/);
});
const layerZero = ['layer:project', null, 0];
for (const [name, app, changes] of [
  ['test excess', { testexcess: 2 }, [['app', 'testexcess:0', 'testexcess:2']]],
  ['layer', { layer: 0 }, [['layer:app', null, 0], layerZero]],
]) for (const signed of [false, true]) adoption(name + (signed ? ': signed declaration' : ': unsigned declaration'), async (f, base) => {
  const head = f.commit('Adopt policy', { [mapFile]: await seed(app) }), owned = await ownedCharge(f.read(mapFile));
  if (signed) signBudget(f, budgetEdge(f, base, head, [['app', null, 3], ['project', null, owned], ...changes]));
  match(messages(f.check(signed ? 'pass' : 'fail', base)), signed ? /^Hull-Budget: /m : /LOOSENED budget requires signed review/);
});
const ranked = (layer, provider = 0, ...shared) =>
  fixtureMap({ layer }, { layer: provider, paths: [...projectFields.paths, ...shared] });
const down = ranked(1), copy = 'docs/copy.js';
const mixed = ranked(1, 0, testFile), transfer = { [main]: null, [manual]: title };
for (const [name, edits, changes, before = down] of [
  ['migration', { [mapFile]: down }, [['layer:app', null, 1], layerZero], map],
  ['upward', { [mapFile]: ranked(1, 2) }, [['layer:project', 0, 2]]],
  ['peer', { [mapFile]: ranked(0) }, [['layer:app', 1, 0]]],
  ['removed', { [mapFile]: map }],
  ['ambiguous', { ...transfer, [testFile]: 'changed;', [copy]: mainBody, [inert]: null, [qa]: heading },
    [['layer', testFile, 'app,project', 'app,project'], ...[copy, manual].map(file => ['layer', file, [1], 0]), ['layer', qa, 1, 0]], mixed],
  ['equal', transfer, [], ranked(0, 0, main)],
]) scenario('layers: ' + name, f => {
  if (before === mixed) f.edit({ [testFile]: mainBody, [inert]: heading });
  const base = f.commit('Parent', { [mapFile]: before });
  if (before === mixed) f.review(base, 'pass', {
    [mapFile]: mixed.replace(/(\[components\.app\][\s\S]+)(\[components\.project\][\s\S]+)/, '$2$1'),
  }, 'Reorder');
  const receipt = f.review(base, changes ? changes.length ? 'fail' : 'pass' : 'unknown', edits, 'Candidate');
  if (!changes) return match(messages(receipt), /missing layer/);
  if (!changes.length) return;
  deepEqual(receipt.budget.changes, changes);
  signBudget(f, receipt.budget);
  const signed = f.check(name === 'upward' ? 'fail' : 'pass', base);
  if (name === 'upward') {
    match(messages(receipt), /budget requires signed review/);
    match(messages(signed), /^Hull-Budget: .+\nNEW structure\/upward_import /m);
    deepEqual(signed.candidate.findings, { 'structure/upward_import [["app","project"],["app","project"]]': 1 });
  }
});
scenario('test proportion: a new owner starts at zero', f => {
  const base = f.baseline(), extra = component('extra', { paths: ['extra/**'], production: ['extra/main.js'], tests: ['extra/spec.js'], page: appPage });
  match(messages(f.review(base, 'fail', { [mapFile]: map + extra, 'extra/main.js': 'one;', 'extra/spec.js': 'a;b;' }, 'Add owner')), /^REGRESSION test_proportion extra 0 -> 1$/m);
});
for (const [name, target, refused] of [['absolute', '/etc/hostname', true], ['parent escape', '../../outside', true], ['escape and return', '../../hull-return/docs/app.md', true], ['bare parent', '../..', true], ['parent inside the tree', '..', false],
  ['undecodable', Buffer.from([255]), true], ['sibling', 'app.md', false], ['climb inside the tree', 'sub/../app.md', false]]) scenario('link refusal: ' + name, f => {
  fs.symlinkSync(target, path.join(f.root, 'docs/alias'));
  const result = f.expect(refused ? 1 : 0, 'init');
  if (refused) match(result.stderr, /refuse: link leaves the tree: docs\/alias/);
});
scenario('non-text blobs need a nonhandwritten binding', f => {
  f.put('docs/blob.bin', Buffer.from([0, 1]));
  match(f.expect(1, 'init').stderr, /refuse: non-text blob needs a nonhandwritten binding: docs\/blob\.bin/);
  f.alter(projectPageField, 'nonhandwritten = ["docs/blob.bin"]\npage = "docs/project.md"'); f.expect(0, 'init');
});
for (const [name, file, source, message, tokens] of [['parse recovery', 'src/bad.js', 'const = ;\n', /refuse: javascript parse recovery/], ['extension against shebang', 'src/x.js', '#!/bin/bash\necho hi\n', /extension and shebang disagree: src\/x\.js/],
  ["Rust surrogate", "src/bad.rs", "m!('\\u{D_800}');", /invalid Rust Unicode scalar/],
  ["Rust out of range", "src/bad.rs", "m!(\"\\u{11_0000}\");", /invalid Rust Unicode scalar/],
  ['YAML recovery', 'docs/x.yml', 'a: [1\n', /yaml parse recovery/], ['YAML warning', 'docs/x.yml', 'a: !x b\n', /yaml parse recovery/],
  ['YAML error and warning', 'docs/x.yml', '%\n', /yaml parse recovery/], ['invalid JSON', 'docs/x.json', '{"a": 1,}', /JSON/],
  ["bad structure", "src/bad.rs", "fn {", /rust_parse_recovery/, 1],
  ["leading underscore", "src/bad.rs", "m!(\"\\u{_41}\");", /rust_parse_recovery/, 3],
  ["seven digits", "src/bad.rs", "m!(\"\\u{1234567}\");", /rust_parse_recovery/, 3],
  ["separator block", "src/bad.rs", "macro_rules! m { ($($x:ident), /* one two three four */*) => {}; }", /rust_parse_recovery/, 8],
])
  scenario('invalid source: ' + name, async f => {
    f.put(file, source);
    if (tokens === undefined) match(f.expect(1, 'init').stderr, message);
    else {
      match(f.expect(0, 'init').stdout, message);
      deepEqual(f.recorded().identities, { ['structure/rust_parse_recovery [["app"],"' + file + '"]']: 1 });
      equal(await charge('rust', source), tokens);
    }
  });
scenario('a shebang selects the grammar and the charge', f => {
  const list = '["", "", ""]\n', words = '"" "" ""\n';
  for (const ext of ['cjs', 'mjs', 'jq', 'py', 'yaml', 'kt', 'kts']) f.put('src/a.' + ext, list);
  f.edit({
    'src/tool': '#!/usr/bin/env node\nconst a = [1, "two words"];\n',
    'src/a.sh': words, 'src/sh': '#!/bin/sh\n' + words, 'src/a.md': 'a\\_b\n',
    'src/py': '#!/usr/bin/env python3\n' + list, 'src/jq': '#!/usr/bin/env jq\n' + list,
  });
  f.put('src/f.rs', 'fn f(){}');
  const exact = 49;
  f.alter(defaultBudget, 'budget = ' + exact); doesNotMatch(f.expect(0, 'init').stdout, /budget_overrun/);
  f.alter('budget = ' + exact, 'budget = ' + (exact - 1)); match(f.expect(0, 'init').stdout, /structure\/budget_overrun "app" \d+ tokens > \d+/);
});
scenario('a staged rename and chmod charge like the commit', f => {
  const base = f.baseline({ 'src/tool.sh': '#!/bin/bash\necho "a b" # note\n', 'src/lib.js': 'export const a = [];\n' });
  f.git('mv', 'src/tool.sh', 'src/run'); fs.chmodSync(path.join(f.root, 'src/lib.js'), 0o755); f.git('add', '--all');
  const staged = f.check('unknown'); f.git('commit', '-qm', 'Move and chmod');
  const committed = f.check('pass', base), view = receipt => [receipt.deltas, receipt.candidate.totals, receipt.candidate.findings];
  deepEqual(view(staged), view(committed)); deepEqual(committed.deltas.app, delta());
});
for (const [name, file, env] of [['Rust grammar', 'tree-sitter-rust/tree-sitter-rust.wasm'], ['parser file', 'yaml/dist/compose/compose-scalar.js'], ['manifest', 'yaml/package.json'], ['runtime wasm', 'web-tree-sitter/web-tree-sitter.wasm'],
  ['entry condition', 'marked', { NODE_OPTIONS: '-C import' }], ['link', 'yaml/probe-link'], ['nested link', 'yaml/dist/compose'], ['fifo', 'yaml/probe-fifo']]) scenario('a changed dependency is refused: ' + name, f => {
  const modules = path.join(f.root, '.git/node_modules'), target = path.join(modules, file);
  fs.cpSync(dependencyRoot(), modules, { recursive: true }); f.put('docs/x.js', 'const a = 1;\n'); f.put('docs/x.yml', 'a: b\n'); f.put('src/f.rs', 'fn f(){}');
  if (name.endsWith('link')) {
    const destination = name === 'link' ? path.join(f.root, '.git') : target + '2';
    if (name === 'nested link') fs.renameSync(target, destination);
    fs.symlinkSync(destination, target);
  } else if (name === 'fifo') execFileSync('mkfifo', [target]);
  else if (!env) fs.appendFileSync(target, ' ');
  const result = spawnSync(process.execPath, [scorer, 'init'], { cwd: f.root, timeout: 5000, killSignal: 'SIGKILL', encoding: 'utf8', env: { ...process.env, ...env, NODE_PATH: modules } });
  ifError(result.error);
  const pkg = name === 'Rust grammar' ? file : file.split('/')[0], special = name.endsWith('link') || name === 'fifo';
  deepEqual([result.status, result.signal, result.stderr.includes('unpinned dependency ' + pkg + ': install it as Hull template/hull.yml does' + (special ? ': ' + file.slice(pkg.length + 1) : ''))], [1, null, true], result.stderr);
});
