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
function expectResult(result, status, check = false) {
  const { stdout, stderr } = result;
  assert.ifError(result.error);
  assert.equal(result.status, status, stdout + stderr);
  if (check) assert.equal(stderr, '');
  return check ? JSON.parse(stdout) : result;
}
const scorer = path.join(import.meta.dirname, 'hull.mjs'), scorerSource = fs.readFileSync(scorer, 'utf8');
const workflow = source('../template/hull.yml');
const mapFile = '.hull/map.toml', appPage = 'docs/app.md', projectPage = 'docs/project.md';
const scoreFile = '.hull/score.json', main = 'src/main.js';
const appBody = '# Application\n\n## Features\n', projectTitle = '# Project\n\n';
const testFile = 'src/spec.js', production = 'production = ["src/main.js"]';
const field = (key, value) => key + ' = ' + (Array.isArray(value)
  ? '[' + value.map(item => JSON.stringify(item)).join(', ') + ']' : JSON.stringify(value));
function component(name, fields) {
  const defaults = { role: name, production: [], tests: [], commands: [], config: [],
    names: [], deps: [], public: [], uses: [], budget: 20 };
  const rows = Object.entries({ ...defaults, ...fields }).map(([key, value]) => value === undefined ? '' : field(key, value));
  return '\n[components.' + name + ']\n' + rows.join('\n') + '\n';
}
const fixtureMap = (app = {}, project = {}, [caller = 'app', provider = 'project'] = []) =>
  'docs = [\n  "docs/**", # maintained pages\n]\n' + component(caller, {
  paths: ['src/**'], production: [main], commands: ['npm test'], config: ['app.mode'], deps: ['project'], page: appPage, ...app,
}) + (project ? component(provider, {
  paths: ['docs/**', '.hull/**', '.gitignore'], names: ['project.read', 'project.write'],
  public: ['name:project.read'], budget: 100, page: projectPage, ...project,
}) : '');
const map = fixtureMap();
const zero = { structure: 0, docs: 0, duplicateOwners: 0, reachIns: 0, components: 2 };
const coverage = uncheckedCallerInventories => ({ basis: 'declared', uncheckedCallerInventories });
const declaration = '---\nhull_files:\n  - src/main.js\n---\n';
const spacedDeclaration = declaration.replace('  - src/main.js\n', '  - src/main.js\n\n  - src/second.js\n');
const scenario = (name, run) => test(name, t => {
  const root = fs.mkdtempSync(path.join(process.env.HULL_TEST_TMPDIR ?? os.tmpdir(), 'hull-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', [
    '-c', 'user.name=Hull Tests', '-c', 'user.email=tests@example.test',
    '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', ...args,
  ], { cwd: root, encoding: 'utf8', stdio: 'pipe' }).trim();
  function put(name, text) {
    const file = path.join(root, name);
    if (text === null) return fs.rmSync(file);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  }
  const read = name => fs.readFileSync(path.join(root, name), 'utf8');
  const recorded = () => JSON.parse(read(scoreFile));
  const edit = (files = {}) => Object.entries(files).forEach(([file, content]) => put(file, content));
  const expect = (status, verb, ...args) => expectResult(
    spawnSync(process.execPath, [scorer, verb, ...args], { cwd: root, encoding: 'utf8', env: { ...process.env, HULL_REVIEW_KEY: publicKey } }), status, verb === 'check');
  const check = (status, base) => expect(status, 'check', ...(base ? ['--base', base] : []));
  function commit(message, changes, initialize = false) {
    edit(changes);
    if (initialize) expect(0, 'init');
    git('add', '--all');
    git('commit', '-qm', message);
    return git('rev-parse', 'HEAD');
  }
  function alter(old, replacement, file = mapFile, changes) {
    const current = read(file);
    assert.ok(current.includes(old), old);
    edit({ [file]: current.replace(old, replacement), ...changes });
  }
  const baseline = changes => commit('Install baseline', changes, true);
  function review(base, status, changes, message = 'Install baseline') {
    commit(message, changes, message === 'Install baseline');
    return check(status, base);
  }
  git('init', '-q', '--initial-branch=main', '--template=');
  edit({ [mapFile]: map, [main]: 'const enabled = true;\n', [appPage]: appBody,
    [projectPage]: projectTitle + '[App](app.md#features)\n' });
  return run({ root, git, put, read, recorded, edit, expect, check, commit, alter, baseline, review }, t);
});
const put = (file, content) => f => f.put(file, content);
const alter = (before, after, changes) => f => f.alter(before, after, mapFile, changes);
const testsField = field('tests', [testFile]);
const tracked = (before, after) => f => {
  f.commit('Track fixtures', before);
  f.edit(after);
};
const use = (...names) => field('uses', names.map(name => 'name:project.' + name));
const projectLink = body => put(projectPage, projectTitle + body);
const feature = (f, base) => f.git('checkout', '-qb', 'feature', base);
const structureRows = [
  ['unmapped file', put('misc/file.txt', 'one'), 'unmapped_file'],
  ['duplicate path once per item', alter('"docs/**", ".hull/**"', '"src/**", "src/*", "docs/**", ".hull/**"'),
    ['structure/duplicate_path', 'duplicateOwners/overlapping_paths', 'duplicateOwners/overlapping_paths']],
  ['duplicate command across owners', alter('commands = []', 'commands = ["npm test"]'), 'duplicateOwners/duplicate_command'],
  ['duplicate role', alter('role = "project"', 'role = "app"'), 'duplicateOwners/duplicate_role'],
  ['duplicate config across owners', alter('config = []', 'config = ["app.mode"]'), 'duplicateOwners/duplicate_config'],
  ['duplicate config within an owner', alter('["app.mode"]', '["app.mode", "app.mode"]'), 'duplicate_config'],
  ['overlap without a matching file', alter('"docs/**", ".hull/**"', '"src/*/unused", "docs/**", ".hull/**"'),
    'duplicateOwners/overlapping_paths'],
  ['budget counts final unterminated and blank lines', alter('budget = 20', 'budget = 2', { [main]: 'first\n\nlast' }), 'budget_overrun'],
  ['test lines exceed production', alter('tests = []', testsField, { [testFile]: 'one\ntwo\n' }), 'test_proportion'],
  ['test and production line equality', alter('tests = []', testsField, { [testFile]: 'one\n' }), null],
  ['zero production gives no test allowance',
    alter(production + '\ntests = []', 'production = []\n' + testsField, { [testFile]: 'one\n' }), 'test_proportion'],
  ['recursive patterns include nested files', put('src/one/two/deep.js', 'x'), null],
  ['overlapping patterns under the same owner', alter('["src/**"]', '["src/**", "src/*"]'), null],
  ['one segment wildcard stops before nested files', alter('["src/**"]', '["src/*"]', { 'src/nested/deep.js': 'x' }), 'unmapped_file'],
  ['ignored files stay outside the inventory', f => f.edit({ '.gitignore': 'ignored/\n', 'ignored/red.js': 'x' }), null],
  ['deleted tracked files leave the inventory', tracked({ 'old.txt': 'x' }, { 'old.txt': null }), null],
  ['a tracked file replaced by a directory counts only its unmapped leaf',
    tracked({ stray: 'x' }, { stray: null, 'stray/leaf': 'x' }), 'unmapped_file'],
  ['unknown dependency', alter('deps = ["project"]', 'deps = ["missing"]'), 'unverified_coverage', true],
  ['unknown use', alter(use(), use('unknown')), 'unverified_coverage', true],
  ['unowned public name', alter('public = []', 'public = ["name:project.read"]'), 'unverified_coverage', true],
  ['missing declaration', alter('uses = []\n', ''), 'unverified_coverage', true],
  ['public use with dependency', alter(use(), use('read')), null],
  ['distinct private use with dependency', alter(use(), use('write', 'write')), 'reachIns/reach_in'],
  ['public use without dependency', alter('deps = ["project"]\npublic = []\n' + use(), 'deps = []\npublic = []\n' + use('read')), 'reachIns/reach_in'],
];
const docsRows = [
  ['missing component page', alter('page = "docs/app.md"', ''), 'missing_page'],
  ['shared component page keeps its canonical claim', alter('page = "docs/project.md"', 'page = "docs/app.md"')],
  ['owned auxiliary page', put('docs/orphan.md', '# Orphan\n')],
  ['unowned Markdown', put('loose/page.md', '# Page\n'), ['structure/unmapped_file', 'orphan_page']],
  ['owned page outside legacy selectors is checked', put('src/deep/extra.MARKDOWN', '# Extra\n\n[missing](bad)\n'), 'link'],
  ['canonical outside docs', alter('page = "docs/app.md"', 'page = "src/page.md"', { 'src/page.md': '# Page\n' })],
  ['paragraph limit', put(appPage, appBody + '\n' + 'word '.repeat(60)), 'prose'],
  ['bullet limit', put(appPage, appBody + '\n- ' + 'word '.repeat(30)), 'prose'],
  ['table cell limit', put(appPage, appBody + '\n| Header |\n| --- |\n| ' + 'word '.repeat(60) + '|\n'), 'prose'],
  ['missing H1', put(appPage, '## Features\n'), 'prose'],
  ['heading jump', put(appPage, '# App\n\n### Features\n'), 'prose'],
  ['math in raw code', put(appPage, '# App\n\n```text\nx = y\n```\n\n## Features\n'), 'prose'],
  ['display math is recognized', put(appPage, '# App\n\n$$\nx = y\n$$\n\n## Features\n')],
  ['bad local target', projectLink('[Missing](no.md)\n'), 'link'],
  ['repository-root links from a nested page',
    projectLink('[Source](/src/main.js)\n\n[App](/docs/app.md#features)\n\n[Root](/)\n')],
  ['missing repository-root target', projectLink('[Missing](/src/no.js)\n'), 'link'],
  ['nonregular Markdown cannot evade selection', f => fs.symlinkSync('main.js',path.join(f.root,'src/alias.md')), 'link'],
  ['bad URL escape', projectLink('[Malformed](%s)\n'), 'link'],
  ['bad anchor', projectLink('[App](app.md#absent)\n'), 'link'],
  ['duplicate heading anchor', f => f.edit({
    [appPage]: '# App\n\n## Features\n\n## Features\n', [projectPage]: projectTitle + '[App](app.md#features-1)\n',
  })],
  ['missing image alt', projectLink('![](https://example.test/image.png)\n'), 'link'],
  ['HTML media links', projectLink('<video src="../src/main.js" poster="missing.png"></video>\n'), 'link'],
  ['no freshness declaration', put(main, 'changed\n')],
  ['declared file without stamp', put(appPage, declaration + appBody), 'stale_page'],
  ['missing declared file', put(appPage, declaration.replace('main.js', 'missing.js') + appBody), 'stale_page'],
  ['malformed freshness list', put(appPage, declaration.replace('  - src/main.js', '  src/main.js') + appBody), 'stale_page'],
];
for (const [category, rows] of [['structure', structureRows], ['docs', docsRows]]) {
  for (const [name, change, kinds, unverified] of rows) scenario(category + ': ' + name, f => {
    change(f);
    const { stdout, stderr } = f.expect(0, 'init');
    const expected = [kinds].flat().filter(Boolean).map(kind => kind.includes('/') ? kind : category + '/' + kind).sort();
    const score = { ...zero };
    for (const kind of expected) score[kind.split('/')[0]]++;
    if (unverified) score.reachIns = null;
    assert.equal(/^COVERAGE (.+)$/m.exec(stdout)?.[1], JSON.stringify(coverage(score.components)), stdout);
    assert.deepEqual(JSON.parse(/^SCORE (.+)$/m.exec(stdout)[1]), score, stdout + stderr);
    assert.deepEqual([...stdout.matchAll(/^(\w+\/\w+) /gm)].map(match => match[1]).sort(), expected);
    const { identities, ...recorded } = f.recorded();
    assert.deepEqual(recorded, score);
    assert.equal(Object.values(identities).reduce((total, count) => total + count, 0), expected.length);
    if (unverified) assert.equal(f.check(1).candidate.totals.reachIns, null);
  });
}
for (const [name, change, inputs = declaration, detail = 'missing or mismatched hull_hash'] of [
  ['source bytes', put(main, 'changed\n')],
  ['declared path', f => f.alter(main, 'src/alias.js', appPage, { 'src/alias.js': f.read(main) })],
  ['source after a blank line', put('src/second.js', 'changed\n'), spacedDeclaration],
  ['missing source named after a blank line', put('src/second.js', null),
    spacedDeclaration, 'invalid or missing described file src/second.js'],
  ['malformed list row after a blank line', f => f.alter('  - src/second.js', 'src/second.js', appPage),
    spacedDeclaration, 'expected a file path on each hull_files list row'],
]) scenario('stamp checks a change in ' + name, f => {
  if (inputs === spacedDeclaration) f.put('src/second.js', 'second\n');
  const original = (inputs + appBody).replaceAll('\n', '\r\n');
  f.put(appPage, original);
  f.expect(0, 'stamp', appPage, '--root', 'src');
  const stampedBytes = f.read(appPage);
  assert.match(stampedBytes, /^hull_hash: [a-f0-9]{64}\r$/m);
  assert.equal(stampedBytes.replace(/^hull_hash: [a-f0-9]{64}\r\n/m, ''), original);
  f.baseline();
  f.check(0);
  change(f);
  const output = messages(f.check(1));
  matchAll(output, /^docs\/stale_page /m, /^REGRESSION docs 0 -> 1$/m);
  assert.ok(output.includes(detail), output);
});
for (const [name, input, target = appPage] of [
  ['unmapped page', null, 'not-maintained.md'],
  ['page without a declaration'],
  ['missing input', 'src/missing.js'],
  ['input outside the project', '../main.js'],
]) scenario('stamp refuses ' + name, f => {
  if (input) f.put(appPage, declaration.replace(main, input) + '# App\n');
  const before = f.read(appPage);
  f.expect(1, 'stamp', target);
  assert.equal(f.read(appPage), before);
});
const appPaths = '["src/**"]';
const future = component('future', { paths: ['future/**'], page: appPage });
const mapEdit = (before, after) => [map, map.replace(before, after)];
const recursive = before => mapEdit(appPaths, before).reverse();
const privateUse = { uses: ['name:project.write'] };
const publicUse = { uses: ['name:project.read'] };
const claims = { commands: ['npm test'], config: ['app.mode'] };
const reduction = (category, counts = '1 -> 0') => [category + ' ' + counts + ' without changing implementation', true];
const flatCharges = (receipt, owners) => assert.deepEqual(
  Object.entries(receipt.deltas).map(([owner, { total }]) => [owner, total]), owners.toSorted().map(owner => [owner, 0]));
const storeApi = 'store/api.mjs', movedCaller = 'archive/main.js';
const read = 'store.read', peek = 'store.peek', get = 'store.get';
const uses = (...names) => ({ uses: names.map(name => 'name:' + name) });
const exportsOf = (...names) => ({ names, public: uses(...names).uses });
const storePaths = ['store/**', 'docs/**', '.hull/**', '.gitignore'];
const bindingMap = (app = {}, store = {}, archive = {}, [caller = 'app', provider = 'store'] = []) =>
  fixtureMap({ deps: [provider, 'archive'], ...uses(read), ...app },
    store && { paths: storePaths, production: [storeApi], ...exportsOf(read, peek), ...store }, [caller, provider]) +
  component('archive', { paths: ['archive/**'], production: ['archive/**'], deps: [provider], page: projectPage, ...archive });
const bound = bindingMap(), lostRead = 'use binding ["app","name:store.read","store"]';
const emptyBindings = bindingMap(uses()), localBindings = bindingMap(exportsOf(read), exportsOf(peek));
const witness = { [main]: 'import { read } from "../store/api.mjs";\nexport const value = read();\n',
  [storeApi]: 'export const read = () => 7;\n' };
const callerPath = { paths: ['src/keep.js'], production: [] };
const takeCallerPath = { paths: ['archive/**', 'src/**'], production: ['archive/**', main] };
for (const [name, before, after, finding, ownership, sourceChange] of [
  ['exempts accepted source', map, fixtureMap({ nonhandwritten: [main] }), 'app adds nonhandwritten path ' + main],
  ['contracts an exemption', fixtureMap({ nonhandwritten: [main] }), map],
  ['raised budget', ...mapEdit('budget = 20', 'budget = 21'), 'budget requires signed review'],
  ['wider path with no new files', ...mapEdit(appPaths, '["src/**", "unused/**"]'), 'app adds path unused/**'],
  ['wildcard broadening', ...mapEdit(appPaths, '["**"]'), 'app adds path **'],
  ['new component', map, map + future, 'budget requires signed review'],
  ['removed docs inventory', ...mapEdit('"docs/**",', '')],
  ['adds a public name', fixtureMap(privateUse),
    fixtureMap(privateUse, { public: [...publicUse.uses, ...privateUse.uses] }), ...reduction('reachIns')],
  ['adds a dependency', fixtureMap({ ...publicUse, deps: [] }), fixtureMap(publicUse), ...reduction('reachIns')],
  ['narrower path', ...mapEdit(appPaths, '["src/*"]')],
  ['extra path already covered', ...mapEdit(appPaths, '["src/**", "src/*"]')],
  ['equivalent recursive path replaces two depth ranges', ...recursive('["src/*", "src/*/**"]')],
  ['equivalent recursive path replaces three depth ranges', ...recursive('["src/*", "src/*/*", "src/*/*/**"]')],
  ['recursive path adds a missing intermediate depth', ...recursive('["src/*", "src/*/*/**"]'), 'app adds path src/**'],
  ['literal name cannot cover a wildcard at the same depth', ...recursive('["src/main.js", "src/*/**"]'), 'app adds path src/**'],
  ['lower budget', ...mapEdit('budget = 20', 'budget = 1'), 'budget requires signed review'],
  ['erases uses', fixtureMap(privateUse), map, ['use binding ["app","name:project.write","project"]', reduction('reachIns')[0]], true],
  ...Object.keys(claims).map(field => ['erases ' + field, fixtureMap({}, { [field]: claims[field] }),
    fixtureMap({ [field]: [] }, { [field]: claims[field] }), ...reduction('duplicateOwners')]),
  ['deletes command and config claims', fixtureMap({}, claims),
    fixtureMap({ commands: [], config: [] }, claims), ...reduction('duplicateOwners', '2 -> 0')],
  ['replaces a role', fixtureMap({}, { role: 'app' }), fixtureMap({}, { role: 'caller' }), ...reduction('duplicateOwners')],
  ['removes an empty component', map + future, map, ...reduction('components', '3 -> 2')],
  ...[
    ['same public binding', bound, bound],
    ['additional public binding', bound, bindingMap(uses(read, peek))],
    ['unlisted source call', emptyBindings, emptyBindings],
    ['delete public binding', bound, emptyBindings, lostRead],
    ['delete local binding', localBindings,
      bindingMap({ ...exportsOf(read), ...uses() }, exportsOf(peek)), 'use binding ["app","name:store.read","app"]'],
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
  f.put(mapFile, after);
  assert.doesNotMatch(messages(f.check(0)), /^LOOSENED /m);
  const base = f.baseline({ [mapFile]: before });
  f.put(mapFile, after);
  const checkMap = (...args) => {
    const receipt = f.expect(finding ? 1 : 0, 'check', ...args);
    if (args.length) assert.equal(receipt.verdict, finding ? 'fail' : 'pass');
    if (finding) assert.ok([finding].flat().every(item => receipt.diagnostics.includes('LOOSENED ' + item)), messages(receipt));
    else assert.doesNotMatch(messages(receipt), /^LOOSENED /m);
    return receipt;
  };
  if (!sourceChange) checkMap();
  if (name === 'raised budget') {
    const head = f.commit('Raise owner limit');
    const { budget } = f.check(1, base);
    assert.deepEqual(budget, { parent: base, candidate: head, tree: f.git('rev-parse', 'HEAD^{tree}'), checker: sha256(scorerSource), changes: [['app', 20, 21]] });
    const body = JSON.stringify(budget) + ' Approved fixture increase';
    const signature = sign(null, Buffer.from(body), privateKey).toString('base64');
    const tag = 'hull-budget/' + base + '/' + head;
    f.git('tag', '-a', tag, head, '-m', 'AAAA ' + body);
    f.check(1, base);
    f.git('tag', '-fa', tag, head, '-m', signature + ' ' + body);
    assert.equal(f.check(0, base).verdict, 'pass');
  }
  if (!ownership && !sourceChange) return;
  if (ownership || before !== after) f.commit('Edit map and fixture', sourceChange ?? { [projectPage]: f.read(projectPage) + '\nUpdated notes.\n' });
  const receipt = checkMap('--base', base);
  if (ownership) return f.review(base, Number(name === 'removes an empty component'),
    { [main]: 'const consolidated = true;\n' }, 'Change implementation');
  const { base: prior, candidate } = receipt;
  assert.deepEqual([prior.totals.reachIns, candidate.totals.reachIns], [0, 0]);
  if (name === 'transfer public name from store to app') {
    assert.deepEqual([candidate.totals, candidate.findings], [prior.totals, prior.findings]);
    flatCharges(receipt, ['app', 'archive', 'store']);
  }
});
const numbered = (prefix, count) => Array.from({ length: count }, (_, index) => prefix + index);
const publicNames = numbered('project.api', 7489), privateKeys = numbered('private.key', 41);
const extras = { editing: ['edit.mode', 'edit.limit', 'edit.format'], diagnostics: ['diagnostics.level'] };
const extraKeys = Object.values(extras).flat();
const configUses = keys => keys.map(key => 'config:' + key);
const ownDocs = numbered('documentation.helper', 8);
const docUses = count => count ? uses(...publicNames.slice(0, 19), ...ownDocs.slice(0, count)).uses : undefined;
const inventory = (docs, extra) => fixtureMap({ uses: uses(...publicNames).uses.concat(configUses(privateKeys)) },
  { ...exportsOf(...publicNames), config: privateKeys.concat(extraKeys), budget: 200 }) + [
  ['documentation', { names: ownDocs, uses: docUses(docs), config: ['documentation.revision' + docs] }],
  ...Object.entries(extras).map(([name, keys]) => [name, { uses: configUses(extra ? keys : []) }]),
  ...numbered('owner', 22).map(name => [name, {}]),
].map(([name, fields]) => component(name, { paths: [name + '/**'], page: projectPage, deps: ['project'], ...fields })).join('');
function inventorySize(map) {
  const components = map.split('\n[components.').slice(1).map(section => [section.split(']')[0], Object.fromEntries(
    Array.from(section.matchAll(/^(names|config|commands|uses) = (.+)$/gm), ([, key, value]) => [key, [...new Set(JSON.parse(value))]]))]);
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
  const [seed, adoption] = [baseExtra, candidateExtra].map((extra, index) => inventory(omitDocs ? 0 : 7 + index, extra));
  assert.deepEqual([seed, adoption].map(inventorySize), sizes);
  const receipt = f.review(f.baseline({ [mapFile]: seed + '# Seeded\n' }), Number(verdict !== 'pass'),
    { [mapFile]: adoption + '# Adopted\n' }, 'Adopt inventory');
  assert.deepEqual([receipt.verdict, ...[receipt.base, receipt.candidate].map(s => [s.totals.reachIns, s.useCoverage])],
    [verdict, ...counts.map(count => [count, coverage(27)])]);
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
  ['component count with Hull-New still ratchets', {}, { [mapFile]: map + future }, 'components', '2 -> 3',
    'Hull-New: future Own isolated work'],
]) scenario('ratchet: ' + name, f => {
  const base = f.baseline(before);
  const { base: prior, candidate, diagnostics } = f.review(base, counts ? 1 : 0, after, note && 'Propose ownership\n\n' + note);
  assert.deepEqual(diagnostics.filter(line => line.startsWith('REGRESSION ')), counts ? ['REGRESSION ' + category + ' ' + counts] : []);
  if (!counts) assert.deepEqual([prior.totals.docs, candidate.totals.docs], [0, 0]);
  if (note) assert.ok(diagnostics.includes('LOOSENED budget requires signed review'));
});
scenario('accepted removal advances the ratchet with a stale committed cache', f => {
  const base = f.baseline({ stray: 'bad\n' });
  f.put('stray', null);
  assert.deepEqual(f.check(0).candidate.totals, zero);
  assert.deepEqual(f.recorded(),
    { ...zero, structure: 1, identities: { 'structure/unmapped_file [[],"stray"]': 1 } });
  f.review(base, 0, {}, 'Accept removal without refreshing cache');
  f.put('stray', 'bad again\n');
  assert.match(messages(f.check(1)), /^REGRESSION structure 0 -> 1$/m);
});
for (const [name, bytes, status, legacy, followUp, ambiguous] of [
  ['counts-only baseline is measured', 'edited\n', 1, true],
  ['new identity survives an unrelated follow-up commit', 'edited\n', 1, false, true],
  ['unique unchanged bytes preserve the finding subject', 'original\n', 0],
  ['ambiguous unchanged bytes give no move exception', 'original\n', 1, false, false, true],
]) scenario('snapshot: ' + name, f => {
  const initial = ambiguous ? { old: 'original\n', duplicate: 'original\n' } : { old: 'original\n' };
  let base;
  if (legacy) {
    f.alter(production + '\n', '', mapFile, { [scoreFile]: '{"structure":1,"docs":0}\n' });
    base = f.commit('Legacy baseline', initial);
    f.put(mapFile, map);
    f.check(0);
  } else base = f.baseline(initial);
  f.edit({ old: null, new: bytes });
  if (followUp) f.baseline();
  const output = messages(f.review(base, status, followUp ? { [main]: 'follow-up\n' } : {}, 'Candidate'));
  if (status) assert.match(output, /^NEW structure\/unmapped_file \[\[\],"new"\]/m);
  assert.doesNotMatch(output, /^REGRESSION /m);
});
scenario('growing occurrences fail even if category count is equal', f => {
  f.baseline({ [appPage]: '# App\n\n[one](one)\n', [projectPage]: projectTitle + '[other](other)\n' });
  f.edit({ 'docs/app.md': '# App\n\n[one](one) [two](two)\n', 'docs/project.md': '# Project\n' });
  const receipt = f.check(1);
  assert.match(messages(receipt), /^INCREASED docs\/link .* 1 -> 2$/m);
  assert.doesNotMatch(messages(receipt), /^REGRESSION /m);
  assert.equal(receipt.candidate.findings['docs/link [["project"],"docs/app.md"]'], 2);
});
for (const exempt of [false, true]) scenario(exempt ? 'reviewed files retain their physical ratio at merge' :
  'a clean merge can add a test-proportion finding absent on its branch', f => {
  const spec = exempt ? 'src/vendor/*' : testFile;
  const fields = exempt ? { nonhandwritten: [main, spec] } : {};
  f.put(mapFile, fixtureMap({ tests: [spec], ...fields }));
  if (exempt) f.put(spec, '');
  const base = f.baseline({ [main]: 'one\ntwo\nthree\n' });
  const target = f.commit('Reduce production lines', { [main]: 'one\n' });
  if (exempt) assert.deepEqual(f.check(0, base).deltas.app, { total: 0, production: -2, tests: 0 });
  const mapHash = sha256(f.read(mapFile));
  feature(f, base);
  f.commit('Add tests', { [spec]: 'one\ntwo\nthree\n', [mapFile]: f.read(mapFile) + '# Test policy\n' });
  const [pass, fail, unknown] = [[0, base], [1, target], [1, 'missing-ref']]
    .map(([status, ref]) => f.check(status, ref));
  assert.match(messages(fail), /^NEW structure\/test_proportion /m);
  f.git('merge', '--no-edit', target);
  const trees = f.git('rev-parse', target + '^{tree}', 'HEAD^{tree}').split('\n');
  f.put('.git/index', 'damaged index\n');
  assert.deepEqual([fail.base.tree, fail.candidate.tree], trees);
  assert.deepEqual([fail.checker, fail.base.map, fail.candidate.map], [sha256(scorerSource), mapHash, sha256(f.read(mapFile))]);
  assert.deepEqual(fail.paths, [mapFile, spec]);
  assert.deepEqual(fail.deltas, { app: { total: exempt ? 0 : 3, production: 0, tests: 3 }, project: { total: 1, production: 0, tests: 0 } });
  assert.deepEqual([fail.base.findings, fail.candidate.findings], [{}, { 'structure/test_proportion [["app"],"app"]': 1 }]);
  assert.deepEqual(fail.candidate.totals, { ...zero, structure: 1 });
  assert.deepEqual([pass.verdict, fail.verdict, unknown.verdict, unknown.base.totals, unknown.paths], ['pass', 'fail', 'unknown', null, null]);
  assert.equal(f.check(1).verdict, 'unknown');
  for (const yaml of [workflow, source('../.github/workflows/hull.yml')]) assert.doesNotMatch(yaml, /pull_request\.head\.sha/);
});
scenario('Action: new branch uses the merge base with the default branch', f => {
  f.alter('budget = 100', 'budget = 1000');
  const base = f.baseline({ '.hull/hull.mjs': scorerSource, stray: 'x\n' });
  f.alter('budget = 20', 'budget = 22');
  f.git('update-ref', 'refs/remotes/origin/default/lane', f.baseline({ 'default-only': 'x\n' }));
  feature(f, base);
  f.alter('budget = 20', 'budget = 21');
  f.baseline({ 'feature-only': 'x\n' });
  const runner = path.join(f.root, '.git', 'runner'), modules = path.join(runner, 'hull', 'node_modules');
  fs.mkdirSync(modules, { recursive: true });
  const marked = path.dirname(createRequire(import.meta.url).resolve('marked/package.json'));
  fs.symlinkSync(marked, path.join(modules, 'marked'), 'dir');
  const shell = workflow.split('        run: |\n')[1].replace(/^ {10}/gm, '');
  for (const eventBase of ['0'.repeat(40), base]) {
    const env = { ...process.env, LC_ALL: 'C', RUNNER_TEMP: runner, HULL_BASE: eventBase, HULL_DEFAULT_BRANCH: 'default/lane' };
    const result = spawnSync('bash', ['-e', '-c', 'npm() { :; }\n' + shell], { cwd: f.root, encoding: 'utf8', env });
    matchAll(messages(expectResult(result, 1, true)), /^LOOSENED budget requires signed review$/m, /^REGRESSION structure 1 -> 2$/m);
  }
  assert.match(workflow, /^          HULL_DEFAULT_BRANCH: \$\{\{ github\.event\.repository\.default_branch \}\}$/m);
});
scenario('first baseline commit and explicit base without Hull', f => {
  const base = f.commit('Survey', { [mapFile]: null });
  f.baseline({ [mapFile]: map });
  assert.doesNotMatch(messages(f.check(0, base)), /^LOOSENED /m);
  f.check(1, 'missing-ref');
});
scenario('init using another state directory leaves the checkout alone', (f, t) => {
  const state = fs.mkdtempSync(path.join(path.dirname(f.root), 'hull-external-'));
  t.after(() => fs.rmSync(state, { recursive: true, force: true }));
  fs.writeFileSync(path.join(state, 'map.toml'), map);
  const before = f.git('status', '--porcelain');
  f.expect(0, 'init', '--root', f.root, '--state', state);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(state, 'score.json'), 'utf8')), { ...zero, identities: {} });
  assert.equal(f.git('status', '--porcelain'), before);
  assert.equal(fs.existsSync(path.join(f.root, '.hull/score.json')), false);
});
for (const [name, before, after, diagnostic] of [
  ['foreign exemption', 'budget = 20', 'budget = 20\nnonhandwritten = ["docs/app.md"]'],
  ['absent literal exemption', 'budget = 20', 'budget = 20\nnonhandwritten = ["src/*"]'],
  ['misowned test declaration', 'tests = []', 'tests = ["docs/app.md"]', /invalid tests paths for component app/],
  ['unknown keys', 'budget = 20', 'budget = 20\nmystery = []'],
  ['unsupported wildcard', 'src/**', 'src/*.js'],
  ['noncanonical path', 'src/**', 'src/../**'],
  ['noninteger budget', 'budget = 20', 'budget = "20"'],
  ['ambiguous budget unit', 'budget = 20', 'budget = 20\nproductionbudget = 20'],
  ['duplicate field', 'budget = 20', 'budget = 20\nbudget = 20'],
]) scenario('invalid map: ' + name, f => {
  f.alter(before, after);
  const result = f.expect(1, 'init');
  if (diagnostic) assert.match(result.stderr, diagnostic);
  assert.equal(fs.existsSync(path.join(f.root, '.hull/score.json')), false);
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
