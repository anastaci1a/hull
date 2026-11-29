import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';

const source = file => fs.readFileSync(new URL(file, import.meta.url), 'utf8');
const scorer = path.join(import.meta.dirname, 'hull.mjs');
const workflow = source('../template/hull.yml');
const mapFile = '.hull/map.toml', appPage = 'docs/app.md', projectPage = 'docs/project.md';
const scoreFile = '.hull/score.json', main = 'src/main.js';
const appBody = '# Application\n\n## Features\n', projectTitle = '# Project\n\n';
const testFile = 'src/spec.js', production = 'production = ["src/main.js"]';
function component(name, fields) {
  const defaults = { role: name, production: [], tests: [], commands: [], config: [],
    names: [], deps: [], public: [], uses: [], budget: 20 };
  const rows = Object.entries({ ...defaults, ...fields }).map(([key, value]) => {
    const literal = Array.isArray(value) ? '[' + value.map(item => JSON.stringify(item)).join(', ') + ']' : JSON.stringify(value);
    return key + ' = ' + literal;
  });
  return '\n[components.' + name + ']\n' + rows.join('\n') + '\n';
}
const fixtureMap = (app = {}, project = {}) => 'docs = [\n  "docs/**", # maintained pages\n]\n' + component('app', {
  paths: ['src/**'], production: [main], commands: ['npm test'], config: ['app.mode'], deps: ['project'], page: appPage, ...app,
}) + component('project', {
  paths: ['docs/**', '.hull/**', '.gitignore'], names: ['project.read', 'project.write'],
  public: ['name:project.read'], budget: 100, page: projectPage, ...project,
});
const map = fixtureMap();
const zero = { structure: 0, docs: 0, duplicateOwners: 0, reachIns: 0, components: 2 };
const declaration = '---\nhull_files:\n  - src/main.js\n---\n';
const spacedDeclaration = declaration.replace('  - src/main.js\n', '  - src/main.js\n\n  - src/second.js\n');

function fixture(t) {
  const root = fs.mkdtempSync(path.join(process.env.HULL_TEST_TMPDIR ?? os.tmpdir(), 'hull-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: 'pipe' }).trim();
  function put(name, text) {
    const file = path.join(root, name);
    if (text === null) return fs.rmSync(file);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  }
  const read = name => fs.readFileSync(path.join(root, name), 'utf8');
  const recorded = () => JSON.parse(read(scoreFile));
  const edit = files => Object.entries(files).forEach(([file, content]) => put(file, content));
  function expect(status, ...args) {
    const result = spawnSync(process.execPath, [scorer, ...args], { cwd: root, encoding: 'utf8' });
    assert.ifError(result.error);
    const output = result.stdout + result.stderr;
    assert.equal(result.status, status, output);
    const measured = /^SCORE (.+)$/m.exec(result.stdout);
    return { ...result, output, score: measured && JSON.parse(measured[1]) };
  }
  function commit(message, changes = {}) {
    edit(changes);
    git('add', '--all');
    git('-c', 'user.name=Hull Tests', '-c', 'user.email=tests@example.test',
      '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', 'commit', '-qm', message);
    return git('rev-parse', 'HEAD');
  }
  function alter(old, replacement, file = mapFile) {
    const current = read(file);
    assert.ok(current.includes(old), old);
    put(file, current.replace(old, replacement));
  }
  function baseline(changes = {}) {
    edit(changes);
    expect(0, 'init');
    return commit('Install baseline');
  }
  git('init', '-q', '--initial-branch=main', '--template=');
  edit({ [mapFile]: map, [main]: 'const enabled = true;\n', [appPage]: appBody,
    [projectPage]: projectTitle + '[App](app.md#features)\n' });
  return { root, git, put, read, recorded, edit, expect, commit, alter, baseline };
}
const scenario = (name, run) => test(name, t => run(fixture(t), t));
const put = (file, content) => f => f.put(file, content);
const alter = (before, after, changes = {}) => f => {
  f.alter(before, after);
  f.edit(changes);
};
const testsField = file => 'tests = [' + JSON.stringify(file) + ']';
const tracked = (before, after) => f => {
  f.commit('Track fixtures', before);
  f.edit(after);
};
const use = (...names) => 'uses = [' + names.map(name => JSON.stringify('name:project.' + name)).join(', ') + ']';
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
  ['test lines exceed production', alter('tests = []', testsField(testFile), { [testFile]: 'one\ntwo\n' }), 'test_proportion'],
  ['test and production line equality', alter('tests = []', testsField(testFile), { [testFile]: 'one\n' }), null],
  ['zero production gives no test allowance',
    alter(production + '\ntests = []', 'production = []\n' + testsField(testFile), { [testFile]: 'one\n' }), 'test_proportion'],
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
  ['missing component page', f => f.alter('page = "docs/app.md"', ''), ['missing_page', 'orphan_page']],
  ['shared component page leaves only the orphan finding', f => f.alter('page = "docs/project.md"', 'page = "docs/app.md"'), ['orphan_page']],
  ['orphan scope', put('docs/orphan.md', '# Orphan\n'), 'orphan_page'],
  ['paragraph limit', put(appPage, appBody + '\n' + 'word '.repeat(60)), 'prose'],
  ['bullet limit', put(appPage, appBody + '\n- ' + 'word '.repeat(30)), 'prose'],
  ['table cell limit', put(appPage, appBody + '\n| Header |\n| --- |\n| ' + 'word '.repeat(60) + '|\n'), 'prose'],
  ['missing H1', put(appPage, '## Features\n'), 'prose'],
  ['heading jump', put(appPage, '# App\n\n### Features\n'), 'prose'],
  ['math in raw code', put(appPage, '# App\n\n```text\nx = y\n```\n\n## Features\n'), 'prose'],
  ['display math is recognized', put(appPage, '# App\n\n$$\nx = y\n$$\n\n## Features\n')],
  ['bad local target', put(projectPage, projectTitle + '[Missing](no.md)\n'), 'link'],
  ['repository-root links from a nested page',
    put(projectPage, projectTitle + '[Source](/src/main.js)\n\n[App](/docs/app.md#features)\n\n[Root](/)\n')],
  ['missing repository-root target', put(projectPage, projectTitle + '[Missing](/src/no.js)\n'), 'link'],
  ['bad URL escape', put(projectPage, projectTitle + '[Malformed](%s)\n'), 'link'],
  ['bad anchor', put(projectPage, projectTitle + '[App](app.md#absent)\n'), 'link'],
  ['duplicate heading anchor', f => f.edit({
    [appPage]: '# App\n\n## Features\n\n## Features\n', [projectPage]: projectTitle + '[App](app.md#features-1)\n',
  })],
  ['missing image alt', put(projectPage, projectTitle + '![](https://example.test/image.png)\n'), 'link'],
  ['HTML media links', put(projectPage, projectTitle + '<video src="../src/main.js" poster="missing.png"></video>\n'), 'link'],
  ['no freshness declaration', put(main, 'changed\n')],
  ['declared file without stamp', put(appPage, declaration + appBody), 'stale_page'],
  ['missing declared file', put(appPage, declaration.replace('main.js', 'missing.js') + appBody), 'stale_page'],
  ['malformed freshness list', put(appPage, declaration.replace('  - src/main.js', '  src/main.js') + appBody), 'stale_page'],
];
for (const [category, rows] of [['structure', structureRows], ['docs', docsRows]]) {
  for (const [name, change, kinds, unverified] of rows) scenario(category + ': ' + name, f => {
    change(f);
    const result = f.expect(0, 'init');
    const expected = [kinds].flat().filter(Boolean).map(kind => kind.includes('/') ? kind : category + '/' + kind).sort();
    const score = { ...zero };
    for (const kind of expected) score[kind.split('/')[0]]++;
    if (unverified) score.reachIns = null;
    assert.deepEqual(result.score, score, result.output);
    assert.deepEqual([...result.stdout.matchAll(/^(\w+\/\w+) /gm)].map(match => match[1]).sort(), expected);
    const { identities, ...recorded } = f.recorded();
    assert.deepEqual(recorded, result.score);
    assert.equal(Object.values(identities).reduce((total, count) => total + count, 0), expected.length);
    if (unverified) assert.match(f.expect(1, 'check').stdout, /^COVERAGE unverified$/m);
  });
}
for (const [name, change, inputs = declaration, detail = 'missing or mismatched hull_hash'] of [
  ['source bytes', put(main, 'changed\n')],
  ['declared path', f => {
    f.put('src/alias.js', f.read('src/main.js'));
    f.alter(main, 'src/alias.js', appPage);
  }],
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
  f.expect(0, 'check');
  change(f);
  const result = f.expect(1, 'check');
  assert.match(result.stdout, /^docs\/stale_page /m);
  assert.ok(result.stdout.includes(detail), result.output);
  assert.match(result.stderr, /^REGRESSION docs 0 -> 1$/m);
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
const mapEdit = (before, after, initial = map) => [initial, initial.replace(before, after)];
const recursive = before => mapEdit(before, appPaths, map.replace(appPaths, before));
const privateUse = { uses: ['name:project.write'] };
const publicUse = { uses: ['name:project.read'] };
const claims = { commands: ['npm test'], config: ['app.mode'] };
const reduction = (category, counts = '1 -> 0') => [category + ' ' + counts + ' without changing implementation', true];
for (const [name, before, after, finding, ownership] of [
  ['raised budget', ...mapEdit('budget = 20', 'budget = 21'), 'app budget 20 -> 21'],
  ['wider path with no new files', ...mapEdit(appPaths, '["src/**", "unused/**"]'), 'app adds path unused/**'],
  ['wildcard broadening', ...mapEdit(appPaths, '["**"]'), 'app adds path **'],
  ['new component', map, map + future, 'new component future needs Hull-New'],
  ['removed docs inventory', ...mapEdit('"docs/**",', ''), 'drops docs pattern docs/**'],
  ['adds a public name', fixtureMap(privateUse),
    fixtureMap(privateUse, { public: [...publicUse.uses, ...privateUse.uses] }), ...reduction('reachIns')],
  ['adds a dependency', fixtureMap({ ...publicUse, deps: [] }), fixtureMap(publicUse), ...reduction('reachIns')],
  ['narrower path', ...mapEdit(appPaths, '["src/*"]')],
  ['extra path already covered', ...mapEdit(appPaths, '["src/**", "src/*"]')],
  ['equivalent recursive path replaces two depth ranges', ...recursive('["src/*", "src/*/**"]')],
  ['equivalent recursive path replaces three depth ranges', ...recursive('["src/*", "src/*/*", "src/*/*/**"]')],
  ['recursive path adds a missing intermediate depth', ...recursive('["src/*", "src/*/*/**"]'), 'app adds path src/**'],
  ['literal name cannot cover a wildcard at the same depth', ...recursive('["src/main.js", "src/*/**"]'), 'app adds path src/**'],
  ['lower budget', ...mapEdit('budget = 20', 'budget = 1')],
  ['erases uses', fixtureMap(privateUse), map, ...reduction('reachIns')],
  ...Object.keys(claims).map(field => ['erases ' + field, fixtureMap({}, { [field]: claims[field] }),
    fixtureMap({ [field]: [] }, { [field]: claims[field] }), ...reduction('duplicateOwners')]),
  ['deletes command and config claims', fixtureMap({}, claims),
    fixtureMap({ commands: [], config: [] }, claims), ...reduction('duplicateOwners', '2 -> 0')],
  ['replaces a role', fixtureMap({}, { role: 'app' }), fixtureMap({}, { role: 'caller' }), ...reduction('duplicateOwners')],
  ['removes an empty component', map + future, map, ...reduction('components', '3 -> 2')],
]) scenario((ownership ? 'map-only ownership: ' : 'map loosening: ') + name, f => {
  f.put(mapFile, before);
  f.expect(0, 'init');
  f.put(mapFile, after);
  assert.doesNotMatch(f.expect(0, 'check').stdout, /^LOOSENED /m);
  const base = f.baseline({ [mapFile]: before });
  f.put(mapFile, after);
  const checkMap = (...args) => {
    const { stdout } = f.expect(finding ? 1 : 0, 'check', ...args);
    assert.ok(finding ? stdout.split('\n').includes('LOOSENED ' + finding) : !/^LOOSENED /m.test(stdout), stdout);
  };
  checkMap();
  if (!ownership) return;
  f.commit('Edit map and documentation', { [projectPage]: f.read(projectPage) + '\nUpdated notes.\n' });
  checkMap('--base', base);
  f.commit('Change implementation', { [main]: 'const consolidated = true;\n' });
  f.expect(0, 'check', '--base', base);
});

for (const [name, before, after, category, counts, note] of [
  ['structure rises when docs fall', { [appPage]: '# App\n\n### Features\n' }, { [appPage]: appBody, stray: 'x\n' }, 'structure', '0 -> 1'],
  ['docs rises when structure falls', { stray: 'x\n' }, { stray: null, [projectPage]: projectTitle + '[Missing](missing.md)\n' }, 'docs', '0 -> 1'],
  ['structure rises from 1 to 2', { stray1: 'x\n' }, { stray2: 'x\n' }, 'structure', '1 -> 2'],
  ['docs rises from 1 to 2', { 'docs/orphan1.md': '# Orphan\n' }, { 'docs/orphan2.md': '# Orphan\n' }, 'docs', '1 -> 2'],
  ['duplicate owners rise as lines fall', { [main]: 'one\ntwo\n' }, { [main]: 'one\n', [mapFile]: fixtureMap({}, { role: 'app' }) }, 'duplicateOwners', '0 -> 1'],
  ['reach-ins rise', {}, { [mapFile]: map.replace(use(), use('write')) }, 'reachIns', '0 -> 1'],
  ['component count with Hull-New still ratchets', {}, { [mapFile]: map + future }, 'components', '2 -> 3',
    'Hull-New: future Own isolated work'],
]) scenario('ratchet: ' + name, f => {
  const base = f.baseline(before);
  if (note) f.commit('Propose ownership\n\n' + note, after);
  else f.baseline(after);
  const result = f.expect(1, 'check', '--base', base);
  assert.equal(result.stderr.trim(), 'REGRESSION ' + category + ' ' + counts);
  if (note) assert.match(result.stdout, /^Hull-New: future Own isolated work$/m);
});
scenario('accepted removal advances the ratchet with a stale committed cache', f => {
  const base = f.baseline({ stray: 'bad\n' });
  f.put('stray', null);
  assert.deepEqual(f.expect(0, 'check').score, zero);
  assert.deepEqual(f.recorded(),
    { ...zero, structure: 1, identities: { 'structure/unmapped_file [[],"stray"]': 1 } });
  f.commit('Accept removal without refreshing cache');
  f.expect(0, 'check', '--base', base);
  f.put('stray', 'bad again\n');
  assert.match(f.expect(1, 'check').stderr, /^REGRESSION structure 0 -> 1$/m);
});
for (const [name, bytes, status, legacy, followUp, ambiguous] of [
  ['counts-only baseline is measured', 'edited\n', 1, true],
  ['new identity survives an unrelated follow-up commit', 'edited\n', 1, false, true],
  ['unique unchanged bytes preserve the finding subject', 'original\n', 0],
  ['ambiguous unchanged bytes give no move exception', 'original\n', 1, false, false, true],
]) scenario('snapshot: ' + name, f => {
  f.put('old', 'original\n');
  if (ambiguous) f.put('duplicate', 'original\n');
  if (legacy) {
    f.alter(production + '\n', '');
    f.put(scoreFile, '{"structure":1,"docs":0}\n');
  }
  const base = legacy ? f.commit('Legacy baseline') : f.baseline();
  if (legacy) {
    f.put(mapFile, map);
    f.expect(0, 'check');
  }
  f.edit({ old: null, new: bytes });
  if (followUp) f.baseline();
  f.commit('Candidate', followUp ? { [main]: 'follow-up\n' } : {});
  const result = f.expect(status, 'check', '--base', base);
  if (status) assert.match(result.stdout, /^NEW structure\/unmapped_file \[\[\],"new"\]/m);
  assert.doesNotMatch(result.stderr, /^REGRESSION /m);
});
scenario('growing occurrences fail even if category count is equal', f => {
  f.baseline({ [appPage]: '# App\n\n[one](one)\n', [projectPage]: projectTitle + '[other](other)\n' });
  f.edit({ 'docs/app.md': '# App\n\n[one](one) [two](two)\n', 'docs/project.md': '# Project\n' });
  const result = f.expect(1, 'check');
  assert.match(result.stdout, /^INCREASED docs\/link .* 1 -> 2$/m);
  assert.doesNotMatch(result.stderr, /^REGRESSION /m);
});
scenario('a clean merge can add a test-proportion finding absent on its branch', f => {
  f.alter('tests = []', testsField(testFile));
  const base = f.baseline({ [main]: 'one\ntwo\nthree\n' });
  const target = f.commit('Reduce production lines', { [main]: 'one\n' });
  f.git('checkout', '-qb', 'feature', base);
  f.commit('Add tests', { [testFile]: 'one\ntwo\nthree\n' });
  f.expect(0, 'check', '--base', base);
  assert.match(f.expect(1, 'check', '--base', target).stdout, /^NEW structure\/test_proportion /m);
  assert.doesNotMatch(workflow, /pull_request\.head\.sha/);
  assert.doesNotMatch(source('../.github/workflows/hull.yml'), /pull_request\.head\.sha/);
});
scenario('Action: new branch uses the merge base with the default branch', f => {
  f.alter('budget = 100', 'budget = 1000');
  const base = f.baseline({ '.hull/hull.mjs': source('./hull.mjs'), stray: 'x\n' });
  f.alter('budget = 20', 'budget = 22');
  f.git('update-ref', 'refs/remotes/origin/default/lane', f.baseline({ 'default-only': 'x\n' }));
  f.git('checkout', '-qb', 'feature', base);
  f.alter('budget = 20', 'budget = 21');
  f.baseline({ 'feature-only': 'x\n' });

  const runner = path.join(f.root, '.git', 'runner');
  const modules = path.join(runner, 'hull', 'node_modules');
  fs.mkdirSync(modules, { recursive: true });
  const marked = createRequire(import.meta.url).resolve('marked/package.json');
  fs.symlinkSync(path.dirname(marked), path.join(modules, 'marked'), 'dir');
  const shell = workflow.split('        run: |\n')[1].replace(/^ {10}/gm, '');
  for (const eventBase of ['0'.repeat(40), base]) {
    const result = spawnSync('bash', ['-e', '-c', 'npm() { :; }\n' + shell], {
      cwd: f.root, encoding: 'utf8', env: {
        ...process.env, RUNNER_TEMP: runner, HULL_BASE: eventBase, HULL_DEFAULT_BRANCH: 'default/lane',
      },
    });
    assert.ifError(result.error);
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.match(result.stdout, /^LOOSENED app budget 20 -> 21$/m);
    assert.match(result.stderr, /^REGRESSION structure 1 -> 2$/m);
  }
  assert.match(workflow, /^          HULL_DEFAULT_BRANCH: \$\{\{ github\.event\.repository\.default_branch \}\}$/m);
});
scenario('first baseline commit and explicit base without Hull', f => {
  const base = f.commit('Survey', { [mapFile]: null });
  f.baseline({ [mapFile]: map });
  assert.doesNotMatch(f.expect(0, 'check', '--base', base).stdout, /^LOOSENED /m);
  f.expect(1, 'check', '--base', 'missing-ref');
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
  ['misowned test declaration', 'tests = []', 'tests = ["docs/app.md"]', /invalid tests paths for component app/],
  ['unknown keys', 'budget = 20', 'budget = 20\nmystery = []'],
  ['unsupported wildcard', 'src/**', 'src/*.js'],
  ['noncanonical path', 'src/**', 'src/../**'],
  ['noninteger budget', 'budget = 20', 'budget = "20"'],
  ['duplicate field', 'budget = 20', 'budget = 20\nbudget = 20'],
]) scenario('invalid map: ' + name, f => {
  f.alter(before, after);
  const result = f.expect(1, 'init');
  if (diagnostic) assert.match(result.stderr, diagnostic);
  assert.equal(fs.existsSync(path.join(f.root, '.hull/score.json')), false);
});
test('init contract: malformed map exception is documented', () => {
  assert.match(source('../skill/SKILL.md'), /A malformed map fails validation before the score is written\./);
  assert.match(source('./hull.mjs'), /\/\/ .*A malformed map fails validation before the baseline write\./);
});
scenario('outside consumer installs Hull from the template', f => {
  f.baseline({ [mapFile]: source('../template/map.toml'), '.hull/hull.mjs': source('./hull.mjs'),
    '.github/workflows/hull.yml': workflow, 'README.md': projectTitle, [appPage]: null, [projectPage]: null });
  assert.deepEqual(f.recorded(), { ...zero, components: 1, identities: {} });
  execFileSync(process.execPath, ['.hull/hull.mjs', 'check'], { cwd: f.root });
});
