import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import { createHash, generateKeyPairSync, sign } from 'node:crypto';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
const source = file => fs.readFileSync(new URL(file, import.meta.url), 'utf8');
const sha256 = bytes => createHash('sha256').update(bytes).digest('hex');
const { privateKey, publicKey } = generateKeyPairSync('ed25519', { publicKeyEncoding: { type: 'spki', format: 'pem' } });
const messages = receipt => receipt.diagnostics.join('\n');
const matchAll = (output, ...patterns) => patterns.forEach(pattern => assert.match(output, pattern));
function expectResult(result, outcome, check = typeof outcome === 'string') {
  assert.ifError(result.error);
  assert.equal(result.status, typeof outcome === 'string' ? Number(outcome !== 'pass') : outcome, result.stdout + result.stderr);
  if (!check) return result;
  assert.equal(result.stderr, '');
  const receipt = JSON.parse(result.stdout);
  if (typeof outcome === 'string') assert.equal(receipt.verdict, outcome, messages(receipt));
  return receipt;
}
const scorer = path.join(import.meta.dirname, 'hull.mjs'), scorerSource = source('./hull.mjs'), workflow = source('../template/hull.yml');
const mapFile = '.hull/map.toml', appPage = 'docs/app.md', projectPage = 'docs/project.md';
const scoreFile = '.hull/score.json', main = 'src/main.js', testFile = 'src/spec.js', production = 'production = ["src/main.js"]';
const appBody = '# Application\n\n## Features\n', projectTitle = '# Project\n\n';
const field = (key, value) => key + ' = ' + (Array.isArray(value) ? '[' + value.map(item => JSON.stringify(item)).join(', ') + ']' : JSON.stringify(value));
function component(name, fields) {
  const defaults = { role: name, production: [], tests: [], commands: [], config: [], names: [], deps: [], public: [], uses: [], budget: 20 };
  const rows = Object.entries({ ...defaults, ...fields }).map(([key, value]) => value === undefined ? '' : field(key, value));
  return '\n[components.' + name + ']\n' + rows.join('\n') + '\n';
}
const appFields = { paths: ['src/**'], production: [main], commands: ['npm test'], config: ['app.mode'], deps: ['project'], page: appPage };
const projectFields = { paths: ['docs/**', '.hull/**', '.gitignore'], names: ['project.read', 'project.write'], public: ['name:project.read'], budget: 100, page: projectPage };
const fixtureMap = (app = {}, project = {}, [caller = 'app', provider = 'project'] = []) => 'docs = [\n  "docs/**", # maintained pages\n]\n' +
  component(caller, { ...appFields, ...app }) + (project ? component(provider, { ...projectFields, ...project }) : '');
const map = fixtureMap(), checker = sha256(scorerSource);
const budgetEdge = (f, parent, candidate, changes) => ({ parent, candidate, tree: f.git('rev-parse', candidate + '^{tree}'), checker, changes });
function signBudget(f, budget, valid = true) {
  const body = JSON.stringify(budget) + ' Approved fixture cap', { parent, candidate } = budget;
  const signature = valid ? sign(null, Buffer.from(body), privateKey).toString('base64') : 'AAAA';
  f.git('tag', '-fa', 'hull-budget/' + parent + '/' + candidate, candidate, '-m', signature + ' ' + body);
}
const zero = { structure: 0, docs: 0, duplicateOwners: 0, reachIns: 0, components: 2 }, coverage = uncheckedCallerInventories => ({ basis: 'declared', uncheckedCallerInventories });
const declaration = '---\nhull_files:\n  - src/main.js\n---\n', spacedDeclaration = declaration.replace('\n---', '\n\n  - src/second.js\n---');
const scenario = (name, run) => test(name, t => {
  const root = fs.mkdtempSync(path.join(process.env.HULL_TEST_TMPDIR ?? os.tmpdir(), 'hull-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const gitOptions = ['-c', 'user.name=Hull Tests', '-c', 'user.email=tests@example.test', '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null'];
  const git = (...args) => execFileSync('git', [...gitOptions, ...args], { cwd: root, encoding: 'utf8', stdio: 'pipe' }).trim();
  function put(name, text) {
    const file = path.join(root, name);
    if (text === null) return fs.rmSync(file);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  }
  const read = name => fs.readFileSync(path.join(root, name), 'utf8'), recorded = () => JSON.parse(read(scoreFile));
  const edit = (files = {}) => Object.entries(files).forEach(([file, content]) => put(file, content));
  const runScorer = (...args) => spawnSync(process.execPath, [scorer, ...args], { cwd: root, encoding: 'utf8', env: { ...process.env, HULL_REVIEW_KEY: publicKey } });
  const expect = (status, verb, ...args) => expectResult(runScorer(verb, ...args), status);
  const check = (result, base, changes) => {
    edit(changes);
    return expectResult(runScorer('check', ...(base ? ['--base', base] : [])), result, true);
  };
  function commit(message, changes) {
    edit(changes);
    if (message === 'Install baseline') expect(0, 'init');
    git('add', '--all');
    git('commit', '-qm', message);
    return git('rev-parse', 'HEAD');
  }
  function alter(old, replacement, file = mapFile, changes) {
    const current = read(file);
    assert.ok(current.includes(old), old);
    edit({ [file]: current.replace(old, replacement), ...changes });
  }
  const baseline = changes => commit('Install baseline', changes);
  function review(base, outcome, changes, message = 'Install baseline') {
    commit(message, changes);
    return check(outcome, base);
  }
  git('init', '-q', '--initial-branch=main', '--template=');
  edit({ [mapFile]: map, [main]: 'const enabled = true;\n', [appPage]: appBody, [projectPage]: projectTitle + '[App](app.md#features)\n' });
  return run({ root, git, put, read, recorded, edit, expect, check, commit, alter, baseline, review }, t);
});
const put = (file, content) => f => f.put(file, content), alter = (before, after, changes) => f => f.alter(before, after, mapFile, changes);
const testsField = field('tests', [testFile]);
const tracked = (before, after) => f => { f.commit('Track fixtures', before); f.edit(after); };
const use = (...names) => field('uses', names.map(name => 'name:project.' + name));
const projectDoc = body => projectTitle + body, projectLink = body => put(projectPage, projectDoc(body));
const feature = (f, base) => f.git('checkout', '-qb', 'feature', base);
const findings = { structure: [
  ['unmapped file', put('misc/file.txt', 'one'), 'unmapped_file'],
  ['duplicate path once per item', alter('"docs/**", ".hull/**"', '"src/**", "src/*", "docs/**", ".hull/**"'),
    ['structure/duplicate_path', 'duplicateOwners/overlapping_paths', 'duplicateOwners/overlapping_paths']],
  ['duplicate command across owners', alter('commands = []', 'commands = ["npm test"]'), 'duplicateOwners/duplicate_command'],
  ['duplicate role', alter('role = "project"', 'role = "app"'), 'duplicateOwners/duplicate_role'],
  ['duplicate config across owners', alter('config = []', 'config = ["app.mode"]'), 'duplicateOwners/duplicate_config'],
  ['duplicate config within an owner', alter('["app.mode"]', '["app.mode", "app.mode"]'), 'duplicate_config'],
  ['overlap without a matching file', alter('"docs/**", ".hull/**"', '"src/*/unused", "docs/**", ".hull/**"'), 'duplicateOwners/overlapping_paths'],
  ['budget counts final unterminated and blank lines', alter('budget = 20', 'budget = 2', { [main]: 'first\n\nlast' }), 'budget_overrun'],
  ['test lines exceed production', alter('tests = []', testsField, { [testFile]: 'one\ntwo\n' }), 'test_proportion'],
  ['test and production line equality', alter('tests = []', testsField, { [testFile]: 'one\n' }), null],
  ['zero production gives no test allowance', alter(production + '\ntests = []', 'production = []\n' + testsField, { [testFile]: 'one\n' }), 'test_proportion'],
  ['recursive patterns include nested files', put('src/one/two/deep.js', 'x'), null], ['overlapping patterns under the same owner', alter('["src/**"]', '["src/**", "src/*"]'), null],
  ['one segment wildcard stops before nested files', alter('["src/**"]', '["src/*"]', { 'src/nested/deep.js': 'x' }), 'unmapped_file'],
  ['ignored files stay outside the inventory', f => f.edit({ '.gitignore': 'ignored/\n', 'ignored/red.js': 'x' }), null],
  ['deleted tracked files leave the inventory', tracked({ 'old.txt': 'x' }, { 'old.txt': null }), null],
  ['a tracked file replaced by a directory counts only its unmapped leaf',
    tracked({ stray: 'x' }, { stray: null, 'stray/leaf': 'x' }), 'unmapped_file'],
  ['unknown dependency', alter('deps = ["project"]', 'deps = ["missing"]'), 'unverified_coverage', true],
  ['unknown use', alter(use(), use('unknown')), 'unverified_coverage', true],
  ['unowned public name', alter('public = []', 'public = ["name:project.read"]'), 'unverified_coverage', true],
  ['missing declaration', alter('uses = []\n', ''), 'unverified_coverage', true],
  ['public use with dependency', alter(use(), use('read')), null], ['distinct private use with dependency', alter(use(), use('write', 'write')), 'reachIns/reach_in'],
  ['public use without dependency', alter('deps = ["project"]\npublic = []\n' + use(), 'deps = []\npublic = []\n' + use('read')), 'reachIns/reach_in'],
], docs: [
  ['missing component page', alter('page = "docs/app.md"', ''), 'missing_page'],
  ['shared component page keeps its canonical claim', alter('page = "docs/project.md"', 'page = "docs/app.md"')],
  ['owned auxiliary page', put('docs/orphan.md', '# Orphan\n')],
  ['unowned Markdown', put('loose/page.md', '# Page\n'), ['structure/unmapped_file', 'orphan_page']],
  ['owned page outside legacy selectors is checked', put('src/deep/extra.MARKDOWN', '# Extra\n\n[missing](bad)\n'), 'link'],
  ['canonical outside docs', alter('page = "docs/app.md"', 'page = "src/page.md"', { 'src/page.md': '# Page\n' })],
  ['paragraph limit', put(appPage, appBody + '\n' + 'word '.repeat(60)), 'prose'],
  ['bullet limit', put(appPage, appBody + '\n- ' + 'word '.repeat(30)), 'prose'],
  ['table cell limit', put(appPage, appBody + '\n| Header |\n| --- |\n| ' + 'word '.repeat(60) + '|\n'), 'prose'],
  ...[['missing H1', '## Features\n'], ['heading jump', '# App\n\n### Features\n']].map(([name, body]) => [name, put(appPage, body), 'prose']),
  ['math in raw code', put(appPage, '# App\n\n```text\nx = y\n```\n\n## Features\n'), 'prose'],
  ['display math is recognized', put(appPage, '# App\n\n$$\nx = y\n$$\n\n## Features\n')],
  ['bad local target', projectLink('[Missing](no.md)\n'), 'link'],
  ['repository-root links from a nested page', projectLink('[Source](/src/main.js)\n\n[App](/docs/app.md#features)\n\n[Root](/)\n')],
  ['missing repository-root target', projectLink('[Missing](/src/no.js)\n'), 'link'],
  ['nonregular Markdown cannot evade selection', f => fs.symlinkSync('main.js',path.join(f.root,'src/alias.md')), 'link'],
  ...[['bad URL escape', '[Malformed](%s)\n'], ['bad anchor', '[App](app.md#absent)\n']].map(([name, body]) => [name, projectLink(body), 'link']),
  ['duplicate heading anchor', f => f.edit({ [appPage]: appBody + '\n## Features\n', [projectPage]: projectDoc('[App](app.md#features-1)\n') })],
  ['missing image alt', projectLink('![](https://example.test/image.png)\n'), 'link'],
  ['HTML media links', projectLink('<video src="../src/main.js" poster="missing.png"></video>\n'), 'link'],
  ['no freshness declaration', put(main, 'changed\n')],
  ['declared file without stamp', put(appPage, declaration + appBody), 'stale_page'],
  ['missing declared file', put(appPage, declaration.replace(main, 'src/missing.js') + appBody), 'stale_page'],
  ['malformed freshness list', put(appPage, declaration.replace('  - ', '  ') + appBody), 'stale_page'],
] };
for (const [category, rows] of Object.entries(findings)) for (const [name, change, kinds, unverified] of rows) scenario(category + ': ' + name, f => {
    change(f);
    const { stdout, stderr } = f.expect(0, 'init');
    const expected = [kinds].flat().filter(Boolean).map(kind => kind.includes('/') ? kind : category + '/' + kind).sort();
    const score = { ...zero };
    for (const kind of expected) score[kind.split('/')[0]]++;
    if (unverified) score.reachIns = null;
    const emitted = [...stdout.matchAll(/^(\w+\/\w+) /gm)].map(match => match[1]).sort(), { identities, ...recorded } = f.recorded();
    assert.deepEqual(stdout.trimEnd().split('\n').slice(-2), ['COVERAGE ' + JSON.stringify(coverage(score.components)), 'SCORE ' + JSON.stringify(score)], stdout + stderr);
    assert.deepEqual([emitted, recorded, Object.values(identities).reduce((sum, count) => sum + count, 0)], [expected, score, expected.length]);
    if (unverified) assert.equal(f.check(1).candidate.totals.reachIns, null);
  });
for (const [name, change, inputs = declaration, detail = 'missing or mismatched hull_hash'] of [
  ['source bytes', put(main, 'changed\n')], ['declared path', f => f.alter(main, 'src/alias.js', appPage, { 'src/alias.js': f.read(main) })],
  ['source after a blank line', put('src/second.js', 'changed\n'), spacedDeclaration],
  ['missing source named after a blank line', put('src/second.js', null), spacedDeclaration, 'invalid or missing described file src/second.js'],
  ['malformed list row after a blank line', f => f.alter('  - src/second.js', 'src/second.js', appPage), spacedDeclaration, 'expected a file path on each hull_files list row'],
]) scenario('stamp checks a change in ' + name, f => {
  if (inputs === spacedDeclaration) f.put('src/second.js', 'second\n');
  const original = (inputs + appBody).replaceAll('\n', '\r\n');
  f.put(appPage, original);
  f.expect(0, 'stamp', appPage, '--root', 'src');
  const stampedBytes = f.read(appPage), hash = /^hull_hash: [a-f0-9]{64}\r\n/m;
  assert.match(stampedBytes, hash);
  assert.equal(stampedBytes.replace(hash, ''), original);
  f.baseline();
  f.check('pass');
  change(f);
  const output = messages(f.check(1));
  matchAll(output, /^docs\/stale_page /m, /^REGRESSION docs 0 -> 1$/m);
  assert.ok(output.includes(detail), output);
});
for (const [name, input, target = appPage] of [
  ['unmapped page', null, 'not-maintained.md'], ['page without a declaration'], ['missing input', 'src/missing.js'], ['input outside the project', '../main.js'],
]) scenario('stamp refuses ' + name, f => {
  if (input) f.put(appPage, declaration.replace(main, input) + '# App\n');
  const before = f.read(appPage);
  f.expect(1, 'stamp', target);
  assert.equal(f.read(appPage), before);
});
const appPaths = '["src/**"]', future = component('future', { paths: ['future/**'], page: appPage });
const mapEdit = (before, after) => [map, map.replace(before, after)], recursive = before => mapEdit(appPaths, before).reverse();
const privateUse = { uses: ['name:project.write'] }, publicUse = { uses: ['name:project.read'] };
const claims = { commands: ['npm test'], config: ['app.mode'] };
const reduction = (category, counts = '1 -> 0') => [category + ' ' + counts + ' without changing implementation', true];
const flatCharges = (receipt, owners) => assert.deepEqual(Object.entries(receipt.deltas).map(([owner, lines]) => [owner, lines.total]), owners.toSorted().map(owner => [owner, 0]));
const storeApi = 'store/api.mjs', movedCaller = 'archive/main.js';
const read = 'store.read', peek = 'store.peek', get = 'store.get';
const uses = (...names) => ({ uses: names.map(name => 'name:' + name) }), exportsOf = (...names) => ({ names, public: uses(...names).uses });
const storePaths = ['store/**', 'docs/**', '.hull/**', '.gitignore'];
const bindingMap = (app = {}, store = {}, archive = {}, [caller = 'app', provider = 'store'] = []) =>
  fixtureMap({ deps: [provider, 'archive'], ...uses(read), ...app },
    store && { paths: storePaths, production: [storeApi], ...exportsOf(read, peek), ...store }, [caller, provider]) +
  component('archive', { paths: ['archive/**'], production: ['archive/**'], deps: [provider], page: projectPage, ...archive });
const bound = bindingMap(), lostRead = 'use binding ["app","name:store.read","store"]';
const emptyBindings = bindingMap(uses()), localBindings = bindingMap(exportsOf(read), exportsOf(peek));
const witness = { [main]: 'import { read } from "../store/api.mjs";\nexport const value = read();\n', [storeApi]: 'export const read = () => 7;\n' };
const callerPath = { paths: ['src/keep.js'], production: [] }, takeCallerPath = { paths: ['archive/**', 'src/**'], production: ['archive/**', main] };
for (const [name, before, after, finding, ownership, sourceChange] of [
  ['exempts accepted source', map, fixtureMap({ nonhandwritten: [main] }), 'app adds nonhandwritten path ' + main],
  ['contracts an exemption', fixtureMap({ nonhandwritten: [main] }), map],
  ['raised budget', ...mapEdit('budget = 20', 'budget = 21'), 'budget requires signed review'],
  ['wider path with no new files', ...mapEdit(appPaths, '["src/**", "unused/**"]'), 'app adds path unused/**'],
  ['wildcard broadening', ...mapEdit(appPaths, '["**"]'), 'app adds path **'], ['new component', map, map + future, 'budget requires signed review'],
  ['removed docs inventory', ...mapEdit('"docs/**",', '')],
  ['adds a public name', fixtureMap(privateUse), fixtureMap(privateUse, { public: [...publicUse.uses, ...privateUse.uses] }), ...reduction('reachIns')],
  ['adds a dependency', fixtureMap({ ...publicUse, deps: [] }), fixtureMap(publicUse), ...reduction('reachIns')],
  ['narrower path', ...mapEdit(appPaths, '["src/*"]')], ['extra path already covered', ...mapEdit(appPaths, '["src/**", "src/*"]')],
  ['equivalent recursive path replaces two depth ranges', ...recursive('["src/*", "src/*/**"]')],
  ['equivalent recursive path replaces three depth ranges', ...recursive('["src/*", "src/*/*", "src/*/*/**"]')],
  ['recursive path adds a missing intermediate depth', ...recursive('["src/*", "src/*/*/**"]'), 'app adds path src/**'],
  ['literal name cannot cover a wildcard at the same depth', ...recursive('["src/main.js", "src/*/**"]'), 'app adds path src/**'],
  ['lower budget', ...mapEdit('budget = 20', 'budget = 1'), 'budget requires signed review'],
  ['erases uses', fixtureMap(privateUse), map, ['use binding ["app","name:project.write","project"]', reduction('reachIns')[0]], true],
  ...Object.entries(claims).map(([key, values]) => ['erases ' + key, fixtureMap({}, { [key]: values }), fixtureMap({ [key]: [] }, { [key]: values }), ...reduction('duplicateOwners')]),
  ['deletes command and config claims', fixtureMap({}, claims), fixtureMap({ commands: [], config: [] }, claims), ...reduction('duplicateOwners', '2 -> 0')],
  ['replaces a role', fixtureMap({}, { role: 'app' }), fixtureMap({}, { role: 'caller' }), ...reduction('duplicateOwners')],
  ['removes an empty component', map + future, map, ...reduction('components', '3 -> 2')],
  ...[
    ['same public binding', bound, bound], ['additional public binding', bound, bindingMap(uses(read, peek))],
    ['unlisted source call', emptyBindings, emptyBindings], ['delete public binding', bound, emptyBindings, lostRead],
    ['delete local binding', localBindings, bindingMap({ ...exportsOf(read), ...uses() }, exportsOf(peek)), 'use binding ["app","name:store.read","app"]'],
    ['substitute equally legal token', bound, bindingMap(uses(peek)), lostRead],
    ['transfer public name from store to app', bound, localBindings, lostRead],
    ['rename provider', bound, bindingMap({}, {}, {}, ['app', 'provider']), lostRead],
    ['rename caller', bound, bindingMap({}, {}, {}, ['client']), lostRead],
    ['split public name to existing owner', bound, bindingMap({}, exportsOf(peek), exportsOf(read)), lostRead],
    ['merge store into app', bound, bindingMap({ paths: ['src/**', ...storePaths], production: [main, storeApi],
      ...exportsOf(read, peek), deps: ['archive'] }, null, { deps: [] }), lostRead],
    ['rename token everywhere', bound, bindingMap(uses(get), exportsOf(get, peek)), lostRead],
    ['reassign caller path and use', bound, bindingMap({ ...callerPath, ...uses() }, {}, { ...takeCallerPath, ...uses(read) }), lostRead],
    ['reassign caller path only', bound, bindingMap(callerPath, {}, takeCallerPath), 'archive adds path src/**'],
    ['relocate actual caller and use', bound, bindingMap(uses(), {}, uses(read)), undefined, { [main]: null, [movedCaller]: witness[main] }],
  ].map(([name, before, after, finding, change]) => [name, before, after, finding, false, change ?? {}]),
]) scenario((ownership ? 'map-only ownership: ' : 'map loosening: ') + name, f => {
  f.edit({ [mapFile]: before, ...(sourceChange ? witness : {}) });
  if (!sourceChange) f.expect(0, 'init');
  assert.doesNotMatch(messages(f.check('unknown', undefined, { [mapFile]: after })), /^LOOSENED /m);
  const base = f.baseline({ [mapFile]: before });
  const checkMap = ref => {
    const receipt = f.check(ref ? (finding ? 'fail' : 'pass') : 'unknown', ref, ref ? undefined : { [mapFile]: after });
    if (finding) assert.ok([finding].flat().every(item => receipt.diagnostics.includes('LOOSENED ' + item)), messages(receipt));
    else assert.doesNotMatch(messages(receipt), /^LOOSENED /m);
    return receipt;
  };
  if (!sourceChange) checkMap();
  if (name === 'raised budget') {
    const head = f.commit('Raise owner limit'), { budget } = f.check(1, base);
    assert.deepEqual(budget, budgetEdge(f, base, head, [['app', 20, 21]]));
    for (const valid of [false, true]) {
      signBudget(f, budget, valid);
      f.check(valid ? 'pass' : 1, base);
    }
  }
  if (!ownership && !sourceChange) return;
  const changes = sourceChange ?? { [projectPage]: f.read(projectPage) + '\nUpdated notes.\n' };
  if (ownership || before !== after) f.commit('Edit map and fixture', { [mapFile]: after, ...changes });
  const receipt = checkMap(base);
  if (ownership) return f.review(base, Number(name === 'removes an empty component'), { [main]: 'const consolidated = true;\n' }, 'Change implementation');
  const { base: prior, candidate } = receipt;
  assert.deepEqual([prior, candidate].map(snapshot => snapshot.totals.reachIns), [0, 0]);
  if (name !== 'transfer public name from store to app') return;
  assert.deepEqual([candidate.totals, candidate.findings], [prior.totals, prior.findings]);
  flatCharges(receipt, ['app', 'archive', 'store']);
});
scenario('mapped base unknown coverage resolving to zero exits 1', f => {
  const receipt = f.review(f.baseline({ [mapFile]: fixtureMap({ uses: undefined }) }), 'unknown', { [mapFile]: map }, 'Declare empty uses');
  assert.deepEqual([receipt.base.totals.reachIns, receipt.candidate.totals.reachIns], [null, 0]);
});
const numbered = (prefix, count) => Array.from({ length: count }, (_, index) => prefix + index);
const publicNames = numbered('project.api', 7489), privateKeys = numbered('private.key', 41), ownDocs = numbered('documentation.helper', 8);
const extras = { editing: ['edit.mode', 'edit.limit', 'edit.format'], diagnostics: ['diagnostics.level'] };
const extraKeys = Object.values(extras).flat(), configUses = keys => keys.map(key => 'config:' + key);
const inventory = (docs, extra) => fixtureMap({ uses: uses(...publicNames).uses.concat(configUses(privateKeys)) },
  { ...exportsOf(...publicNames), config: privateKeys.concat(extraKeys), budget: 200 }) + [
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
  ['seed and adoption', false, false, false, [41, 41], 'pass', [[7549, 26, 19], [7549, 27, 19]]],
  ['four additional private uses', false, true, false, [41, 45], 'fail', [[7549, 26, 19], [7553, 27, 19]]],
  ['documentation omitted on both sides', true, true, true, [null, null], 'unknown', [[7534, 0, 0], [7534, 0, 0]]],
  ['restored documentation with four uses on both sides', true, true, false, [45, 45], 'pass', [[7553, 26, 19], [7553, 27, 19]]],
]) scenario('inventory: ' + name, f => {
  const maps = [baseExtra, candidateExtra].map((extra, index) => inventory(omitDocs ? 0 : 7 + index, extra));
  assert.deepEqual(maps.map(inventorySize), sizes);
  const receipt = f.review(f.baseline({ [mapFile]: maps[0] + '# Seeded\n' }), verdict, { [mapFile]: maps[1] + '# Adopted\n' }, 'Adopt inventory');
  assert.deepEqual([receipt.base, receipt.candidate].map(s => [s.totals.reachIns, s.useCoverage]), counts.map(count => [count, coverage(27)]));
  flatCharges(receipt, ['app', 'documentation', 'editing', 'diagnostics', 'project', ...numbered('owner', 22)]);
  if (verdict === 'fail') for (const key of extraKeys) assert.match(messages(receipt), new RegExp('NEW reachIns/reach_in .*config:' + key));
});
for (const [name, before, after, category, counts, note] of [
  ['structure rises when docs fall', { [appPage]: '# App\n\n### Features\n' }, { [appPage]: appBody, stray: 'x\n' }, 'structure', '0 -> 1'],
  ['docs rises when structure falls', { stray: 'x\n' }, { stray: null, [projectPage]: projectTitle + '[Missing](missing.md)\n' }, 'docs', '0 -> 1'],
  ['structure rises from 1 to 2', { stray1: 'x\n' }, { stray2: 'x\n' }, 'structure', '1 -> 2'],
  ['docs rises from 1 to 2', { [appPage]: appBody + '[one](bad)\n' }, { [projectPage]: projectTitle + '[two](bad)\n' }, 'docs', '1 -> 2'],
  ['owned pages on both sides', { 'docs/orphan1.md': '# Orphan\n' }, { 'docs/orphan2.md': '# Orphan\n' }, 'docs', null],
  ['duplicate owners rise as lines fall', { [main]: 'one\ntwo\n' }, { [main]: 'one\n', [mapFile]: fixtureMap({}, { role: 'app' }) }, 'duplicateOwners', '0 -> 1'],
  ['reach-ins rise', {}, { [mapFile]: map.replace(use(), use('write')) }, 'reachIns', '0 -> 1'],
  ['component count with Hull-New still ratchets', {}, { [mapFile]: map + future }, 'components', '2 -> 3', 'Hull-New: future Own isolated work'],
]) scenario('ratchet: ' + name, f => {
  const { base: prior, candidate, diagnostics } = f.review(f.baseline(before), counts ? 1 : 0, after, note && 'Propose ownership\n\n' + note);
  assert.deepEqual(diagnostics.filter(line => line.startsWith('REGRESSION ')), counts ? ['REGRESSION ' + category + ' ' + counts] : []);
  if (!counts) assert.deepEqual([prior.totals.docs, candidate.totals.docs], [0, 0]);
  if (note) assert.ok(diagnostics.includes('LOOSENED budget requires signed review'));
});
scenario('accepted removal advances the ratchet with a stale committed cache', f => {
  const base = f.baseline({ stray: 'bad\n' });
  assert.deepEqual(f.check('unknown', undefined, { stray: null }).candidate.totals, zero);
  assert.deepEqual(f.recorded(), { ...zero, structure: 1, identities: { 'structure/unmapped_file [[],"stray"]': 1 } });
  f.review(base, 0, {}, 'Accept removal without refreshing cache');
  assert.match(messages(f.check('unknown', undefined, { stray: 'bad again\n' })), /^REGRESSION structure 0 -> 1$/m);
});
for (const [name, bytes, status, legacy, followUp, ambiguous] of [
  ['counts-only baseline is measured', 'edited\n', 1, true],
  ['new identity survives an unrelated follow-up commit', 'edited\n', 1, false, true],
  ['unique unchanged bytes preserve the finding subject', 'original\n', 0],
  ['ambiguous unchanged bytes give no move exception', 'original\n', 1, false, false, true],
]) scenario('snapshot: ' + name, f => {
  const initial = { old: 'original\n', ...(ambiguous && { duplicate: 'original\n' }) };
  const base = legacy ? f.commit('Legacy baseline', { ...initial, [mapFile]: map.replace(production + '\n', ''), [scoreFile]: '{"structure":1,"docs":0}\n' }) : f.baseline(initial);
  if (legacy) f.check('unknown', undefined, { [mapFile]: map });
  const move = { old: null, new: bytes }, changes = followUp ? { [main]: 'follow-up\n' } : move;
  if (followUp) f.baseline(move);
  const output = messages(f.review(base, status, changes, 'Candidate'));
  if (status) assert.match(output, /^NEW structure\/unmapped_file \[\[\],"new"\]/m);
  assert.doesNotMatch(output, /^REGRESSION /m);
});
scenario('growing occurrences fail even if category count is equal', f => {
  f.baseline({ [appPage]: '# App\n\n[one](one)\n', [projectPage]: projectTitle + '[other](other)\n' });
  const receipt = f.check('unknown', undefined, { [appPage]: '# App\n\n[one](one) [two](two)\n', [projectPage]: '# Project\n' });
  assert.match(messages(receipt), /^INCREASED docs\/link .* 1 -> 2$/m);
  assert.doesNotMatch(messages(receipt), /^REGRESSION /m);
  assert.equal(receipt.candidate.findings['docs/link [["project"],"docs/app.md"]'], 2);
});
for (const exempt of [false, true]) scenario(exempt ? 'reviewed files retain their physical ratio at merge' :
  'a clean merge can add a test-proportion finding absent on its branch', f => {
  const spec = exempt ? 'src/vendor/*' : testFile;
  const policy = fixtureMap({ tests: [spec], ...(exempt && { nonhandwritten: [main, spec] }) });
  const base = f.baseline({ [mapFile]: policy, [main]: 'one\ntwo\nthree\n', ...(exempt && { [spec]: '' }) });
  const target = f.commit('Reduce production lines', { [main]: 'one\n' });
  if (exempt) assert.deepEqual(f.check(0, base).deltas.app, { total: 0, production: -2, tests: 0 });
  feature(f, base);
  f.commit('Add tests', { [spec]: 'one\ntwo\nthree\n', [mapFile]: policy + '# Test policy\n' });
  f.check('pass', base);
  const fail = f.check('fail', target), unknown = f.check('unknown', 'missing-ref');
  assert.match(messages(fail), /^NEW structure\/test_proportion /m);
  f.git('merge', '--no-edit', target);
  const trees = f.git('rev-parse', target + '^{tree}', 'HEAD^{tree}').split('\n');
  f.put('.git/index', 'damaged index\n');
  assert.deepEqual([fail.base.tree, fail.candidate.tree], trees);
  assert.deepEqual([fail.checker, fail.base.map, fail.candidate.map], [checker, sha256(policy), sha256(f.read(mapFile))]);
  assert.deepEqual(fail.paths, [mapFile, spec]);
  assert.deepEqual(fail.deltas, { app: { total: exempt ? 0 : 3, production: 0, tests: 3 }, project: { total: 1, production: 0, tests: 0 } });
  assert.deepEqual([fail.base.findings, fail.candidate.findings], [{}, { 'structure/test_proportion [["app"],"app"]': 1 }]);
  assert.deepEqual([fail.candidate.totals, unknown.base.totals, unknown.paths], [{ ...zero, structure: 1 }, null, null]);
  f.check('unknown');
});
test('Action: both workflow views pin the integrated checkout and full ancestry', () => [workflow, source('../.github/workflows/hull.yml')].forEach(yaml => {
  assert.doesNotMatch(yaml, /pull_request\.head\.sha/);
  assert.match(yaml, /uses: actions\/checkout@[^\n]+\n\s+with: \{ fetch-depth: 0,/);
}));
scenario('Action: new branch uses the merge base with the default branch', f => {
  const base = f.baseline({ [mapFile]: fixtureMap({}, { budget: 1000 }), '.hull/hull.mjs': scorerSource, stray: 'x\n' });
  f.git('update-ref', 'refs/remotes/origin/default/lane', f.baseline({ [mapFile]: fixtureMap({ budget: 22 }, { budget: 1000 }), 'default-only': 'x\n' }));
  feature(f, base);
  f.baseline({ [mapFile]: fixtureMap({ budget: 21 }, { budget: 1000 }), 'feature-only': 'x\n' });
  const runner = path.join(f.root, '.git'), modules = path.join(runner, 'hull', 'node_modules');
  fs.mkdirSync(modules, { recursive: true });
  fs.symlinkSync(path.dirname(createRequire(import.meta.url).resolve('marked/package.json')), path.join(modules, 'marked'), 'dir');
  const shell = workflow.split('        run: |\n')[1].replace(/^ {10}/gm, '');
  const env = { ...process.env, LC_ALL: 'C', RUNNER_TEMP: runner, HULL_DEFAULT_BRANCH: 'default/lane' };
  for (const HULL_BASE of ['0'.repeat(40), base]) {
    const result = spawnSync('bash', ['-e', '-c', 'npm() { :; }\n' + shell], { cwd: f.root, encoding: 'utf8', env: { ...env, HULL_BASE } });
    matchAll(messages(expectResult(result, 1, true)), /^LOOSENED budget requires signed review$/m, /^REGRESSION structure 1 -> 2$/m);
  }
  assert.match(workflow, /^          HULL_DEFAULT_BRANCH: \$\{\{ github\.event\.repository\.default_branch \}\}$/m);
});
const three = 'one\ntwo\nthree\n', ownedCharge = bytes => bytes.split('\n').length - 1 + 6;
const seed = (app = {}, spare = 0, owner = 'app') => fixtureMap({ budget: 3, ...app }, { budget: ownedCharge(fixtureMap(app)) + spare }, [owner]);
const policy = (f, base, outcome, app) => f.review(base, outcome, { [mapFile]: seed(app) }, 'Adopt policy');
const survey = { [mapFile]: null, [main]: three, stray: 'Unowned\n' };
const adoption = (name, run) => scenario('adoption: ' + name, f => run(f, f.commit('Survey', survey)));
for (const physical of [false, true]) for (const cap of [2, 3, 4]) for (const signed of [false, true])
  adoption((physical ? 'physical' : 'ordinary') + ' cap ' + cap + (signed ? ', signed' : ', unsigned'), (f, base) => {
    const app = physical ? { budget: undefined, productionbudget: cap, nonhandwritten: [main] } : { budget: cap };
    const spare = Number(signed && !physical && cap === 2), owner = !physical && cap >= 3 ? 'constructor' : 'app';
    if (owner === 'constructor') for (const neighbor of ['__proto__', 'toString'])
      assert.match(messages(f.check('unknown', undefined, { [mapFile]: seed(app, spare, neighbor) })), /unsupported map syntax/);
    const head = f.commit('Adopt policy', { [mapFile]: seed(app, spare, owner) }), charge = ownedCharge(f.read(mapFile));
    const edge = budgetEdge(f, base, head, [[owner, null, physical ? 'production:' + cap : cap], ['project', null, charge + spare]]);
    if (signed) signBudget(f, edge);
    const fits = cap >= 3 && (cap === 3 || signed), receipt = f.check(fits ? 'pass' : 'fail', base);
    assert.deepEqual([receipt.budget, receipt.deltas, receipt.candidate.findings['structure/unmapped_file [[],"stray"]']],
      [edge, { [owner]: { total: physical ? 0 : 3, production: 3, tests: 0 }, project: { total: charge, production: 0, tests: 0 } }, 1]);
    if (signed) assert.match(messages(receipt), /^Hull-Budget: /m);
    if (!fits) return assert.match(messages(receipt), cap > 3 ? /budget requires signed review/ : physical ? /production budget contract app/ : /ADOPTION charge exceeds budget app/);
    const within = three + (cap === 4 ? 'fourth\n' : '');
    f.review(head, 'pass', { [main]: within, [projectPage]: projectDoc('[Application](app.md#features)\n') }, 'Stay within cap');
    assert.match(messages(f.review(head, 'fail', { [main]: within + 'extra\n' }, 'Cross cap')), /^NEW structure\/budget_overrun /m);
  });
for (const [name, fields, detail] of [
  ...[['undeclared uses', { uses: undefined }], ['unresolved use', uses('project.unknown')], ['unknown dependency', { deps: ['missing'] }]]
    .map(([name, fields]) => [name, fields, /unverified_coverage/]),
  ['foreign exemption', { nonhandwritten: [projectPage] }, /nonhandwritten/],
  ['physical tests exceed production', { budget: undefined, productionbudget: 3, tests: [testFile] }, /production budget contract app/],
]) adoption(name, (f, base) => {
  if (fields.tests) f.put(testFile, three + 'extra\n');
  assert.match(messages(policy(f, base, fields.tests ? 'fail' : 'unknown', fields)), detail);
  policy(f, base, 'pass', fields.tests ? { nonhandwritten: [testFile] } : undefined);
});
for (const name of ['same map', 'looser map', 'move', 'case', 'merge', 'graft', 'replace', 'shallow', 'missing commit', 'missing tree', 'shallow first'])
  adoption('history: ' + name, (f, root) => {
    const missing = name.startsWith('missing'), shallow = name.startsWith('shallow'), fresh = missing || name === 'shallow first';
    const prior = fresh ? f.commit('Old tree', { old: 'old\n' }) : f.baseline({ [mapFile]: seed() });
    const moved = { move: 'old/map.toml', case: '.hull/Map.toml' }[name];
    if (name === 'merge') {
      f.git('reset', '--hard', root);
      f.git('merge', '-s', 'ours', '--no-ff', '--no-edit', prior);
    } else f.commit('Remove original path', fresh ? { old: null } : { [mapFile]: null, [scoreFile]: null, ...(moved && { [moved]: seed() }) });
    const base = f.git('rev-parse', 'HEAD');
    if (name === 'replace') f.git('replace', base, root);
    if (name === 'graft' || shallow) f.put(shallow ? '.git/shallow' : '.git/info/grafts', base + '\n');
    if (missing) {
      const oid = f.git('rev-parse', prior + '^{' + name.slice(8) + '}');
      f.put('.git/objects/' + oid.slice(0, 2) + '/' + oid.slice(2), null);
      assert.match(messages(f.check('unknown', undefined, { [mapFile]: seed() })), /fatal|error/i);
    }
    const diagnostic = shallow ? /incomplete target history/ : missing ? /fatal|error/i : /target history contains/;
    assert.match(messages(policy(f, base, 'unknown', { budget: name === 'looser map' ? 4 : 3 })), diagnostic);
  });
for (const [name, file] of [
  ['deletion', mapFile], ['absent'], ['directory', mapFile + '/nested'], ['case variant', '.hull/Map.toml'], ['symlink', '.hull/alternate'],
  ['gitlink', mapFile], ['parent gitlink', '.hull'],
]) adoption('regular canonical map: ' + name, (f, root) => {
  const base = name === 'deletion' ? f.commit('Adopt policy', { [mapFile]: seed() }) : root;
  if (name.endsWith('gitlink')) {
    f.git('update-index', '--add', '--cacheinfo', '160000,' + root + ',' + file);
    f.git('commit', '-qm', 'Add gitlink');
  } else if (file) {
    if (name === 'symlink') fs.symlinkSync('alternate', path.join(f.root, mapFile));
    f.commit('Alter policy path', { [file]: name === 'deletion' ? null : seed() });
  }
  assert.match(messages(f.check('unknown', base)), /expected a regular file at \.hull\/map\.toml/);
  f.git('reset', '--hard', root);
  policy(f, root, 'pass');
});
for (const offTarget of [true, false]) adoption(offTarget ? 'off-target policy' : 'transient candidate policy', (f, root) => {
  feature(f, root);
  f.commit('Draft policy', { [mapFile]: map });
  if (offTarget) f.git('checkout', 'main');
  else f.commit('Discard draft', { [mapFile]: null });
  policy(f, root, 'pass');
  if (!offTarget) return;
  f.git('merge', '-s', 'ours', '--no-edit', 'feature');
  policy(f, f.commit('Remove merged policy', { [mapFile]: null }), 'unknown');
});
scenario('init using another state directory leaves the checkout alone', (f, t) => {
  const state = fs.mkdtempSync(path.join(path.dirname(f.root), 'hull-external-'));
  t.after(() => fs.rmSync(state, { recursive: true, force: true }));
  fs.writeFileSync(path.join(state, 'map.toml'), map);
  const before = f.git('status', '--porcelain');
  f.expect(0, 'init', '--root', f.root, '--state', state);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(state, 'score.json'), 'utf8')), { ...zero, identities: {} });
  assert.deepEqual([f.git('status', '--porcelain'), fs.existsSync(path.join(f.root, scoreFile))], [before, false]);
});
for (const [name, before, after, diagnostic] of [
  ['misowned test declaration', 'tests = []', 'tests = ["docs/app.md"]', /invalid tests paths for component app/],
  ['unsupported wildcard', 'src/**', 'src/*.js'], ['noncanonical path', 'src/**', 'src/../**'],
  ...[['foreign exemption', '20\nnonhandwritten = ["docs/app.md"]'], ['absent literal exemption', '20\nnonhandwritten = ["src/*"]'],
    ['unknown keys', '20\nmystery = []'], ['noninteger budget', '"20"'], ['ambiguous budget unit', '20\nproductionbudget = 20'],
    ['duplicate field', '20\nbudget = 20']].map(([name, value]) => [name, 'budget = 20', 'budget = ' + value]),
]) scenario('invalid map: ' + name, f => {
  f.alter(before, after);
  const { stderr } = f.expect(1, 'init');
  if (diagnostic) assert.match(stderr, diagnostic);
  assert.equal(fs.existsSync(path.join(f.root, scoreFile)), false);
});
test('init contract: malformed map exception is documented', () => {
  assert.match(source('../skill/SKILL.md'), /A malformed map fails validation before the score is written\./);
  assert.match(scorerSource, /\/\/ .*A malformed map fails validation before the baseline write\./);
});
scenario('outside consumer installs Hull from the template', f => {
  f.baseline({ [mapFile]: source('../template/map.toml'), '.hull/hull.mjs': scorerSource,
    '.github/workflows/hull.yml': workflow, 'README.md': projectTitle, [appPage]: null, [projectPage]: null });
  assert.deepEqual(f.recorded(), { ...zero, components: 1, identities: {} });
  execFileSync(process.execPath, ['.hull/hull.mjs', 'check'], { cwd: f.root });
});
