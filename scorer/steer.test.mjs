import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const source = file => fs.readFileSync(new URL(file, import.meta.url), 'utf8');
const scorer = fileURLToPath(new URL('./steer.mjs', import.meta.url));
const workflow = source('../template/steer.yml');
const mapFile = '.steer/map.toml', appPage = 'docs/app.md', projectPage = 'docs/project.md';
function component(name, fields) {
  const defaults = { role: name, production: [], tests: [], commands: [], config: [],
    names: [], deps: [], public: [], uses: [], budget: 20 };
  const rows = Object.entries({ ...defaults, ...fields }).map(([key, value]) => {
    const literal = Array.isArray(value) ? '[' + value.map(item => JSON.stringify(item)).join(', ') + ']' : JSON.stringify(value);
    return key + ' = ' + literal;
  });
  return '\n[components.' + name + ']\n' + rows.join('\n') + '\n';
}
const map = 'docs = [\n  "docs/**", # maintained pages\n]\n' + component('app', {
  paths: ['src/**'], production: ['src/main.js'],
  commands: ['npm test'], config: ['app.mode'], deps: ['project'], page: 'docs/app.md',
}) + component('project', {
  paths: ['docs/**', '.steer/**', '.gitignore'], names: ['project.read', 'project.write'],
  public: ['name:project.read'], budget: 100, page: 'docs/project.md',
});
const zero = { structure: 0, docs: 0, duplicateOwners: 0, reachIns: 0, components: 2 };
const declaration = '---\nsteer_files:\n  - src/main.js\n---\n';
const spacedDeclaration = declaration.replace('  - src/main.js\n', '  - src/main.js\n\n  - src/second.js\n');

function fixture(t) {
  const root = fs.mkdtempSync(path.join(process.env.STEER_TEST_TMPDIR ?? os.tmpdir(), 'steer-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  const git = (...args) => execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: 'pipe' }).trim();
  function put(name, text) {
    const file = path.join(root, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  }
  const read = name => fs.readFileSync(path.join(root, name), 'utf8');
  const remove = name => fs.rmSync(path.join(root, name));
  function edit(files) {
    for (const [file, content] of Object.entries(files)) content === null ? remove(file) : put(file, content);
  }
  function expect(status, ...args) {
    const result = spawnSync(process.execPath, [scorer, ...args], { cwd: root, encoding: 'utf8' });
    assert.ifError(result.error);
    const output = result.stdout + result.stderr;
    assert.equal(result.status, status, output);
    const measured = /^SCORE (.+)$/m.exec(result.stdout);
    return { ...result, output, score: measured && JSON.parse(measured[1]) };
  }
  function commit(message) {
    git('add', '--all');
    git('-c', 'user.name=Steer Tests', '-c', 'user.email=tests@example.test',
      '-c', 'commit.gpgsign=false', '-c', 'core.hooksPath=/dev/null', 'commit', '-qm', message);
    return git('rev-parse', 'HEAD');
  }
  function alter(old, replacement) {
    const current = read('.steer/map.toml');
    assert.ok(current.includes(old), old);
    put('.steer/map.toml', current.replace(old, replacement));
  }
  function baseline() {
    expect(0, 'init');
    return commit('Install baseline');
  }
  git('init', '-q', '--initial-branch=main', '--template=');
  put('.steer/map.toml', map);
  put('src/main.js', 'const enabled = true;\n');
  put('docs/app.md', '# Application\n\n## Features\n');
  put('docs/project.md', '# Project\n\n[App](app.md#features)\n');
  return { root, git, put, read, remove, edit, expect, commit, alter, baseline };
}

const scenario = (name, run) => test(name, t => run(fixture(t), t));
function tests(f, value, file = 'src/spec.js') {
  f.alter('tests = []', 'tests = [' + JSON.stringify(file) + ']');
  f.put(file, value);
}
const structureRows = [
  ['unmapped file', f => f.put('misc/file.txt', 'one'), 'unmapped_file'],
  ['duplicate path once per item', f => f.alter('"docs/**", ".steer/**"', '"src/**", "src/*", "docs/**", ".steer/**"'),
    ['structure/duplicate_path', 'duplicateOwners/overlapping_paths', 'duplicateOwners/overlapping_paths']],
  ['duplicate command across owners', f => f.alter('commands = []', 'commands = ["npm test"]'), 'duplicateOwners/duplicate_command'],
  ['duplicate role', f => f.alter('role = "project"', 'role = "app"'), 'duplicateOwners/duplicate_role'],
  ['duplicate config across owners', f => f.alter('config = []', 'config = ["app.mode"]'), 'duplicateOwners/duplicate_config'],
  ['duplicate config within an owner', f => f.alter('["app.mode"]', '["app.mode", "app.mode"]'), 'duplicate_config'],
  ['overlap without a matching file', f => f.alter('"docs/**", ".steer/**"', '"src/*/unused", "docs/**", ".steer/**"'),
    'duplicateOwners/overlapping_paths'],
  ['budget counts final unterminated and blank lines', f => {
    f.alter('budget = 20', 'budget = 2');
    f.put('src/main.js', 'first\n\nlast');
  }, 'budget_overrun'],
  ['test lines exceed production', f => tests(f, 'one\ntwo\n', 'src/spec/example.js'), 'test_proportion'],
  ['test and production line equality', f => tests(f, 'one\n'), null],
  ['zero production gives no test allowance', f => {
    f.alter('production = ["src/main.js"]', 'production = []');
    tests(f, 'one\n');
  }, 'test_proportion'],
  ['recursive patterns include nested files', f => f.put('src/one/two/deep.js', 'x'), null],
  ['overlapping patterns under the same owner', f => f.alter('["src/**"]', '["src/**", "src/*"]'), null],
  ['one segment wildcard stops before nested files', f => {
    f.alter('["src/**"]', '["src/*"]');
    f.put('src/nested/deep.js', 'x');
  }, 'unmapped_file'],
  ['ignored files stay outside the inventory', f => f.edit({ '.gitignore': 'ignored/\n', 'ignored/red.js': 'x' }), null],
  ['deleted tracked files leave the inventory', f => {
    f.put('old.txt', 'x');
    f.commit('Track old file');
    f.remove('old.txt');
  }, null],
  ['a tracked file replaced by a directory counts only its unmapped leaf', f => {
    f.put('stray', 'x');
    f.commit('Track a file');
    f.edit({ stray: null, 'stray/leaf': 'x' });
  }, 'unmapped_file'],
  ['unknown dependency', f => f.alter('deps = ["project"]', 'deps = ["missing"]'), 'unverified_coverage', true],
  ['unknown use', f => f.alter('uses = []', 'uses = ["name:project.unknown"]'), 'unverified_coverage', true],
  ['unowned public name', f => f.alter('public = []', 'public = ["name:project.read"]'), 'unverified_coverage', true],
  ['missing declaration', f => f.alter('uses = []\n', ''), 'unverified_coverage', true],
  ['public use with dependency', f => f.alter('uses = []', 'uses = ["name:project.read"]'), null],
  ['distinct private use with dependency', f => f.alter('uses = []', 'uses = ["name:project.write", "name:project.write"]'),
    'reachIns/reach_in'],
  ['public use without dependency', f => {
    f.alter('deps = ["project"]', 'deps = []');
    f.alter('uses = []', 'uses = ["name:project.read"]');
  }, 'reachIns/reach_in'],
];
const docsRows = [
  ['missing component page', f => f.alter('page = "docs/app.md"', ''), ['missing_page', 'orphan_page']],
  ['shared component page leaves only the orphan finding', f => f.alter('page = "docs/project.md"', 'page = "docs/app.md"'), ['orphan_page']],
  ['orphan scope', f => f.put('docs/orphan.md', '# Orphan\n'), ['orphan_page']],
  ['paragraph limit', f => f.put('docs/app.md', f.read('docs/app.md') + '\n' + 'word '.repeat(60)), ['prose']],
  ['bullet limit', f => f.put('docs/app.md', f.read('docs/app.md') + '\n- ' + 'word '.repeat(30)), ['prose']],
  ['table cell limit', f => f.put('docs/app.md', f.read('docs/app.md') + '\n| Header |\n| --- |\n| ' + 'word '.repeat(60) + '|\n'), ['prose']],
  ['missing H1', f => f.put('docs/app.md', '## Features\n'), ['prose']],
  ['heading jump', f => f.put('docs/app.md', '# App\n\n### Features\n'), ['prose']],
  ['math in raw code', f => f.put('docs/app.md', '# App\n\n```text\nx = y\n```\n\n## Features\n'), ['prose']],
  ['display math is recognized', f => f.put('docs/app.md', '# App\n\n$$\nx = y\n$$\n\n## Features\n'), []],
  ['bad local target', f => f.put('docs/project.md', '# Project\n\n[Missing](no.md)\n'), ['link']],
  ['repository-root links from a nested page', f => f.put('docs/project.md',
    '# Project\n\n[Source](/src/main.js)\n\n[App](/docs/app.md#features)\n\n[Root](/)\n'), []],
  ['missing repository-root target', f => f.put('docs/project.md', '# Project\n\n[Missing](/src/no.js)\n'), ['link']],
  ['bad URL escape', f => f.put('docs/project.md', '# Project\n\n[Malformed](%s)\n'), ['link']],
  ['bad anchor', f => f.put('docs/project.md', '# Project\n\n[App](app.md#absent)\n'), ['link']],
  ['duplicate heading anchor', f => f.edit({
    [appPage]: '# App\n\n## Features\n\n## Features\n', [projectPage]: '# Project\n\n[App](app.md#features-1)\n',
  }), []],
  ['missing image alt', f => f.put('docs/project.md', '# Project\n\n![](https://example.test/image.png)\n'), ['link']],
  ['HTML media links', f => f.put('docs/project.md', '# Project\n\n<video src="../src/main.js" poster="missing.png"></video>\n'), ['link']],
  ['no freshness declaration', f => f.put('src/main.js', 'changed\n'), []],
  ['declared file without stamp', f => f.put('docs/app.md', declaration + f.read('docs/app.md')), ['stale_page']],
  ['missing declared file', f => f.put('docs/app.md', declaration.replace('main.js', 'missing.js') + f.read('docs/app.md')), ['stale_page']],
  ['malformed freshness list', f => f.put('docs/app.md', declaration.replace('  - src/main.js', '  src/main.js') + f.read('docs/app.md')), ['stale_page']],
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
    const { identities, ...recorded } = JSON.parse(f.read('.steer/score.json'));
    assert.deepEqual(recorded, result.score);
    assert.equal(Object.values(identities).reduce((total, count) => total + count, 0), expected.length);
    if (unverified) assert.match(f.expect(1, 'check').stdout, /^COVERAGE unverified$/m);
  });
}

for (const [name, change, inputs = declaration, detail = 'missing or mismatched steer_hash'] of [
  ['source bytes', f => f.put('src/main.js', 'changed\n')],
  ['declared path', f => {
    f.put('src/alias.js', f.read('src/main.js'));
    f.put('docs/app.md', f.read('docs/app.md').replace('src/main.js', 'src/alias.js'));
  }],
  ['source after a blank line', f => f.put('src/second.js', 'changed\n'), spacedDeclaration],
  ['missing source named after a blank line', f => f.remove('src/second.js'),
    spacedDeclaration, 'invalid or missing described file src/second.js'],
  ['malformed list row after a blank line', f => f.put('docs/app.md', f.read('docs/app.md')
    .replace('  - src/second.js', 'src/second.js')), spacedDeclaration,
    'expected a file path on each steer_files list row'],
]) scenario('stamp checks a change in ' + name, f => {
  if (inputs === spacedDeclaration) f.put('src/second.js', 'second\n');
  const original = (inputs + f.read('docs/app.md')).replaceAll('\n', '\r\n');
  f.put('docs/app.md', original);
  const stamped = f.expect(0, 'stamp', 'docs/app.md', '--root', 'src');
  const stampedBytes = f.read('docs/app.md');
  assert.match(stampedBytes, /^steer_hash: [a-f0-9]{64}\r$/m);
  assert.equal(stampedBytes.replace(/^steer_hash: [a-f0-9]{64}\r\n/m, ''), original);
  f.baseline();
  f.expect(0, 'check');
  change(f);
  const result = f.expect(1, 'check');
  assert.match(result.stdout, /^docs\/stale_page /m);
  assert.ok(result.stdout.includes(detail), result.output);
  assert.match(result.stderr, /^REGRESSION docs 0 -> 1$/m);
});
for (const [name, change, target] of [
  ['unmapped page', () => {}, 'not-maintained.md'],
  ['page without a declaration', () => {}, 'docs/app.md'],
  ['missing input', f => f.put('docs/app.md', declaration.replace('main.js', 'missing.js') + '# App\n'), 'docs/app.md'],
  ['input outside the project', f => f.put('docs/app.md', declaration.replace('src/main.js', '../main.js') + '# App\n'), 'docs/app.md'],
]) scenario('stamp refuses ' + name, f => {
  change(f);
  const before = f.read('docs/app.md');
  f.expect(1, 'stamp', target);
  assert.equal(f.read('docs/app.md'), before);
});

const appPaths = '["src/**"]';
const future = component('future', { paths: ['future/**'], page: appPage });
for (const [name, before, after, finding, seed] of [
  ['raised budget', 'budget = 20', 'budget = 21', 'app budget 20 -> 21'],
  ['wider path with no new files', appPaths, '["src/**", "unused/**"]', 'app adds path unused/**'],
  ['wildcard broadening', appPaths, '["**"]', 'app adds path **'],
  ['new component', map, map + future, 'new component future needs Hull-New'],
  ['removed docs inventory', '"docs/**",', '', 'drops docs pattern docs/**'],
  ['adds a public name', 'public = []', 'public = ["command:npm test"]', 'app adds public command:npm test'],
  ['adds a dependency', 'deps = []', 'deps = ["app"]', 'project adds deps app'],
  ['narrower path', appPaths, '["src/*"]'],
  ['extra path already covered', appPaths, '["src/**", "src/*"]'],
  ['equivalent recursive path replaces two depth ranges', '["src/*", "src/*/**"]', appPaths, null, true],
  ['equivalent recursive path replaces three depth ranges', '["src/*", "src/*/*", "src/*/*/**"]', appPaths, null, true],
  ['recursive path adds a missing intermediate depth', '["src/*", "src/*/*/**"]', appPaths, 'app adds path src/**', true],
  ['literal name cannot cover a wildcard at the same depth', '["src/main.js", "src/*/**"]', appPaths, 'app adds path src/**', true],
  ['lower budget', 'budget = 20', 'budget = 1'],
]) scenario('map loosening: ' + name, f => {
  if (seed) f.alter(appPaths, before);
  const initial = f.read(mapFile);
  f.expect(0, 'init');
  f.alter(before, after);
  assert.doesNotMatch(f.expect(0, 'check').stdout, /^LOOSENED /m);
  f.put(mapFile, initial);
  f.baseline();
  f.alter(before, after);
  const result = f.expect(finding ? 1 : 0, 'check');
  if (!finding) return assert.doesNotMatch(result.stdout, /^LOOSENED /m);
  assert.ok(result.stdout.includes('LOOSENED ' + finding + '\n'), result.output);
});
scenario('a map-only edit cannot erase a declared use', f => {
  f.alter('uses = []', 'uses = ["name:project.write"]');
  f.baseline();
  f.alter('uses = ["name:project.write"]', 'uses = []');
  assert.match(f.expect(1, 'check').stdout, /^LOOSENED app drops uses without changing owned files$/m);
  f.put('src/main.js', 'const noUse = true;\n');
  f.expect(0, 'check');
});

for (const [name, before, after, category, counts, note] of [
  ['structure rises when docs fall', { 'docs/app.md': '# App\n\n### Features\n' },
    { 'docs/app.md': '# App\n\n## Features\n', stray: 'x\n' }, 'structure', '0 -> 1'],
  ['docs rises when structure falls', { stray: 'x\n' },
    { stray: null, 'docs/project.md': '# Project\n\n[Missing](missing.md)\n' }, 'docs', '0 -> 1'],
  ['structure rises from 1 to 2', { stray1: 'x\n' }, { stray2: 'x\n' }, 'structure', '1 -> 2'],
  ['docs rises from 1 to 2', { 'docs/orphan1.md': '# Orphan\n' }, { 'docs/orphan2.md': '# Orphan\n' }, 'docs', '1 -> 2'],
  ['duplicate owners rise as lines fall', { 'src/main.js': 'one\ntwo\n' },
    { 'src/main.js': 'one\n', [mapFile]: map.replace('role = "project"', 'role = "app"') }, 'duplicateOwners', '0 -> 1'],
  ['reach-ins rise', {},
    { [mapFile]: map.replace('uses = []', 'uses = ["name:project.write"]') }, 'reachIns', '0 -> 1'],
  ['component count with Hull-New still ratchets', {},
    { [mapFile]: map + future }, 'components', '2 -> 3',
    'Hull-New: future Own isolated work'],
]) scenario('ratchet: ' + name, f => {
  f.edit(before);
  const base = f.baseline();
  f.edit(after);
  if (note) f.commit('Propose ownership\n\n' + note);
  else f.baseline();
  const result = f.expect(1, 'check', '--base', base);
  assert.equal(result.stderr.trim(), 'REGRESSION ' + category + ' ' + counts);
  if (note) assert.match(result.stdout, /^Hull-New: future Own isolated work$/m);
});
scenario('accepted removal advances the ratchet with a stale committed cache', f => {
  f.put('stray', 'bad\n');
  const base = f.baseline();
  f.remove('stray');
  assert.deepEqual(f.expect(0, 'check').score, zero);
  assert.deepEqual(JSON.parse(f.read('.steer/score.json')),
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
  const field = 'production = ["src/main.js"]\n';
  if (legacy) {
    f.alter(field, '');
    f.put('.steer/score.json', '{"structure":1,"docs":0}\n');
  }
  const base = legacy ? f.commit('Legacy baseline') : f.baseline();
  if (legacy) {
    f.put('.steer/map.toml', map);
    f.expect(0, 'check');
  }
  f.edit({ old: null, new: bytes });
  if (followUp) {
    f.baseline();
    f.put('src/main.js', 'follow-up\n');
  }
  f.commit('Candidate');
  const result = f.expect(status, 'check', '--base', base);
  if (status) assert.match(result.stdout, /^NEW structure\/unmapped_file \[\[\],"new"\]/m);
  assert.doesNotMatch(result.stderr, /^REGRESSION /m);
});
scenario('growing occurrences fail even if category count is equal', f => {
  f.edit({ 'docs/app.md': '# App\n\n[one](one)\n', 'docs/project.md': '# Project\n\n[other](other)\n' });
  f.baseline();
  f.edit({ 'docs/app.md': '# App\n\n[one](one) [two](two)\n', 'docs/project.md': '# Project\n' });
  const result = f.expect(1, 'check');
  assert.match(result.stdout, /^INCREASED docs\/link .* 1 -> 2$/m);
  assert.doesNotMatch(result.stderr, /^REGRESSION /m);
});
scenario('a clean merge can add a test-proportion finding absent on its branch', f => {
  f.alter('tests = []', 'tests = ["src/spec.js"]');
  f.put('src/main.js', 'one\ntwo\nthree\n');
  const base = f.baseline();
  f.put('src/main.js', 'one\n');
  const target = f.commit('Reduce production lines');
  f.git('checkout', '-qb', 'feature', base);
  f.put('src/spec.js', 'one\ntwo\nthree\n');
  f.commit('Add tests');
  f.expect(0, 'check', '--base', base);
  assert.match(f.expect(1, 'check', '--base', target).stdout, /^NEW structure\/test_proportion /m);
  assert.doesNotMatch(workflow, /pull_request\.head\.sha/);
  assert.doesNotMatch(source('../.github/workflows/steer.yml'), /pull_request\.head\.sha/);
});

scenario('Action: new branch uses the merge base with the default branch', f => {
  f.alter('budget = 100', 'budget = 1000');
  f.put('.steer/steer.mjs', source('./steer.mjs'));
  f.put('stray', 'x\n');
  const base = f.baseline();
  f.put('default-only', 'x\n');
  f.alter('budget = 20', 'budget = 22');
  f.git('update-ref', 'refs/remotes/origin/default/lane', f.baseline());
  f.git('checkout', '-qb', 'feature', base);
  f.put('feature-only', 'x\n');
  f.alter('budget = 20', 'budget = 21');
  f.baseline();

  const runner = path.join(f.root, '.git', 'runner');
  const modules = path.join(runner, 'steer', 'node_modules');
  fs.mkdirSync(modules, { recursive: true });
  const marked = createRequire(import.meta.url).resolve('marked/package.json');
  fs.symlinkSync(path.dirname(marked), path.join(modules, 'marked'), 'dir');
  const shell = workflow.split('        run: |\n')[1].replace(/^ {10}/gm, '');
  for (const eventBase of ['0'.repeat(40), base]) {
    const result = spawnSync('bash', ['-e', '-c', 'npm() { :; }\n' + shell], {
      cwd: f.root, encoding: 'utf8', env: {
        ...process.env, RUNNER_TEMP: runner, STEER_BASE: eventBase, STEER_DEFAULT_BRANCH: 'default/lane',
      },
    });
    assert.ifError(result.error);
    assert.equal(result.status, 1, result.stdout + result.stderr);
    assert.match(result.stdout, /^LOOSENED app budget 20 -> 21$/m);
    assert.match(result.stderr, /^REGRESSION structure 1 -> 2$/m);
  }
  assert.match(workflow, /^          STEER_DEFAULT_BRANCH: \$\{\{ github\.event\.repository\.default_branch \}\}$/m);
});
scenario('first baseline commit and explicit base without Steer', f => {
  f.remove('.steer/map.toml');
  const base = f.commit('Survey');
  f.put('.steer/map.toml', map);
  f.baseline();
  const candidate = f.expect(0, 'check', '--base', base);
  assert.doesNotMatch(candidate.stdout, /^LOOSENED /m);
  f.expect(1, 'check', '--base', 'missing-ref');
});
scenario('init using another state directory leaves the checkout alone', (f, t) => {
  const state = fs.mkdtempSync(path.join(path.dirname(f.root), 'steer-external-'));
  t.after(() => fs.rmSync(state, { recursive: true, force: true }));
  fs.writeFileSync(path.join(state, 'map.toml'), map);
  const before = f.git('status', '--porcelain');
  f.expect(0, 'init', '--root', f.root, '--state', state);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(state, 'score.json'), 'utf8')), { ...zero, identities: {} });
  assert.equal(f.git('status', '--porcelain'), before);
  assert.equal(fs.existsSync(path.join(f.root, '.steer/score.json')), false);
});
for (const [name, replacement, diagnostic] of [
  ['misowned test declaration', value => value.replace('tests = []', 'tests = ["docs/app.md"]'), /invalid tests paths for component app/],
  ['unknown keys', value => value.replace('budget = 20', 'budget = 20\nmystery = []')],
  ['unsupported wildcard', value => value.replace('src/**', 'src/*.js')],
  ['noncanonical path', value => value.replace('src/**', 'src/../**')],
  ['noninteger budget', value => value.replace('budget = 20', 'budget = "20"')],
  ['duplicate field', value => value.replace('budget = 20', 'budget = 20\nbudget = 20')],
]) scenario('invalid map: ' + name, f => {
  f.put('.steer/map.toml', replacement(map));
  const result = f.expect(1, 'init');
  if (diagnostic) assert.match(result.stderr, diagnostic);
  assert.equal(fs.existsSync(path.join(f.root, '.steer/score.json')), false);
});
test('init contract: malformed map exception is documented', () => {
  assert.match(source('../skill/SKILL.md'), /A malformed map fails validation before the score is written\./);
  assert.match(source('./steer.mjs'), /\/\/ .*A malformed map fails validation before the baseline write\./);
});
scenario('template map parses', f => {
  f.put(mapFile, source('../template/map.toml'));
  f.expect(0, 'init');
});
