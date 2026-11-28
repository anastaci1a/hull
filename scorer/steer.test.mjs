import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const scorer = fileURLToPath(new URL('./steer.mjs', import.meta.url));
const template = fs.readFileSync(new URL('../template/map.toml', import.meta.url), 'utf8');
const map = `docs = [
  "docs/**", # maintained pages
]

[components.app]
role = "Own the app # and tests."
paths = ["src/**"]
commands = ["test"]
config = ["app.mode"]
deps = ["project"]
budget = 20
page = "docs/app.md"

[components.project]
role = "Own the repository."
paths = ["docs/**", ".steer/**", ".gitignore"]
commands = []
config = []
deps = []
budget = 100
page = "docs/project.md"
`;
const declaration = '---\nsteer_files:\n  - src/main.js\n---\n';

function fixture(t) {
  const root = fs.mkdtempSync(path.join(process.env.STEER_TEST_TMPDIR ?? os.tmpdir(), 'steer-test-'));
  t.after(() => fs.rmSync(root, { recursive: true, force: true }));
  function git(...args) {
    return execFileSync('git', args, { cwd: root, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe'] }).trim();
  }
  function put(name, text) {
    const file = path.join(root, name);
    fs.mkdirSync(path.dirname(file), { recursive: true });
    fs.writeFileSync(file, text);
  }
  function read(name) {
    return fs.readFileSync(path.join(root, name), 'utf8');
  }
  function run(...args) {
    const result = spawnSync(process.execPath, [scorer, ...args], { cwd: root, encoding: 'utf8' });
    assert.ifError(result.error);
    assert.strictEqual(result.signal, null);
    const measured = /^SCORE (.+)$/m.exec(result.stdout);
    return {
      status: result.status, stdout: result.stdout, stderr: result.stderr,
      output: result.stdout + result.stderr,
      score: measured && JSON.parse(measured[1]),
    };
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
    const result = run('init');
    assert.equal(result.status, 0, result.output);
    return commit('Install baseline');
  }
  git('init', '-q', '--initial-branch=main', '--template=');
  put('.steer/map.toml', map);
  put('src/main.js', 'const enabled = true;\n');
  put('docs/app.md', '# Application\n\n## Features\n');
  put('docs/project.md', '# Project\n\n[App](app.md#features)\n');
  return { root, git, put, read, run, commit, alter, baseline };
}

const structureRows = [
  ['unmapped file', f => f.put('misc/file.txt', 'one'), 'unmapped_file'],
  ['duplicate path once per item', f => f.alter('"docs/**", ".steer/**"', '"src/**", "src/*", "docs/**", ".steer/**"'), 'duplicate_path'],
  ['duplicate command across owners', f => f.alter('commands = []', 'commands = ["test"]'), 'duplicate_command'],
  ['duplicate config within an owner', f => f.alter('["app.mode"]', '["app.mode", "app.mode"]'), 'duplicate_config'],
  ['budget counts final unterminated and blank lines', f => {
    f.alter('budget = 20', 'budget = 2');
    f.put('src/main.js', 'first\n\nlast');
  }, 'budget_overrun'],
  ['recursive patterns include nested files', f => f.put('src/one/two/deep.js', 'x'), null],
  ['overlapping patterns under the same owner', f => f.alter('["src/**"]', '["src/**", "src/*"]'), null],
  ['one segment wildcard stops before nested files', f => {
    f.alter('["src/**"]', '["src/*"]');
    f.put('src/nested/deep.js', 'x');
  }, 'unmapped_file'],
  ['ignored files stay outside the inventory', f => {
    f.put('.gitignore', 'ignored/\n');
    f.put('ignored/red.js', 'x');
  }, null],
  ['deleted tracked files leave the inventory', f => {
    f.put('old.txt', 'x');
    f.commit('Track old file');
    fs.rmSync(path.join(f.root, 'old.txt'));
  }, null],
  ['declared dependency edges are deferred', f => f.alter('deps = ["project"]', 'deps = ["missing"]'), null],
];

for (const [name, change, kind] of structureRows) test('structure: ' + name, t => {
  const f = fixture(t);
  change(f);
  const result = f.run('init');
  assert.equal(result.status, 0, result.output);
  assert.deepEqual(result.score, { structure: kind ? 1 : 0, docs: 0 });
  assert.deepEqual(JSON.parse(f.read('.steer/score.json')), result.score);
  if (kind) assert.ok(result.stdout.includes('structure/' + kind + ' '), result.output);
});

const docsRows = [
  ['missing component page', f => f.alter('page = "docs/app.md"', ''), ['missing_page', 'orphan_page']],
  ['same page claimed twice', f => f.alter('page = "docs/project.md"', 'page = "docs/app.md"'), ['duplicate_page', 'orphan_page']],
  ['orphan scope', f => f.put('docs/orphan.md', '# Orphan\n'), ['orphan_page']],
  ['paragraph limit', f => f.put('docs/app.md', f.read('docs/app.md') + '\n' + 'word '.repeat(60)), ['prose']],
  ['bullet limit', f => f.put('docs/app.md', f.read('docs/app.md') + '\n- ' + 'word '.repeat(30)), ['prose']],
  ['table cell limit', f => f.put('docs/app.md', f.read('docs/app.md') + '\n| Header |\n| --- |\n| ' + 'word '.repeat(60) + '|\n'), ['prose']],
  ['missing H1', f => f.put('docs/app.md', '## Features\n'), ['prose']],
  ['heading jump', f => f.put('docs/app.md', '# App\n\n### Features\n'), ['prose']],
  ['math in raw code', f => f.put('docs/app.md', '# App\n\n```text\nx = y\n```\n\n## Features\n'), ['prose']],
  ['display math is recognized', f => f.put('docs/app.md', '# App\n\n$$\nx = y\n$$\n\n## Features\n'), []],
  ['bad local target', f => f.put('docs/project.md', '# Project\n\n[Missing](no.md)\n'), ['link']],
  ['bad URL escape', f => f.put('docs/project.md', '# Project\n\n[Malformed](%s)\n'), ['link']],
  ['bad anchor', f => f.put('docs/project.md', '# Project\n\n[App](app.md#absent)\n'), ['link']],
  ['duplicate heading anchor', f => {
    f.put('docs/app.md', '# App\n\n## Features\n\n## Features\n');
    f.put('docs/project.md', '# Project\n\n[App](app.md#features-1)\n');
  }, []],
  ['missing image alt', f => f.put('docs/project.md', '# Project\n\n![](https://example.test/image.png)\n'), ['link']],
  ['HTML media links', f => f.put('docs/project.md', '# Project\n\n<video src="../src/main.js" poster="missing.png"></video>\n'), ['link']],
  ['no freshness declaration', f => f.put('src/main.js', 'changed\n'), []],
  ['declared file without stamp', f => f.put('docs/app.md', declaration + f.read('docs/app.md')), ['stale_page']],
  ['missing declared file', f => f.put('docs/app.md', declaration.replace('main.js', 'missing.js') + f.read('docs/app.md')), ['stale_page']],
  ['malformed freshness list', f => f.put('docs/app.md', declaration.replace('  - src/main.js', '  src/main.js') + f.read('docs/app.md')), ['stale_page']],
];

for (const [name, change, kinds] of docsRows) test('docs: ' + name, t => {
  const f = fixture(t);
  change(f);
  const result = f.run('init');
  assert.equal(result.status, 0, result.output);
  assert.deepEqual(result.score, { structure: 0, docs: kinds.length }, result.output);
  assert.deepEqual([...result.stdout.matchAll(/^docs\/(\w+) /gm)].map(match => match[1]).sort(), kinds.sort());
});

for (const [name, change] of [
  ['source bytes', f => f.put('src/main.js', 'changed\n')],
  ['declared path', f => {
    f.put('src/alias.js', f.read('src/main.js'));
    f.put('docs/app.md', f.read('docs/app.md').replace('src/main.js', 'src/alias.js'));
  }],
]) test('stamp checks a change in ' + name, t => {
  const f = fixture(t);
  const original = (declaration + f.read('docs/app.md')).replaceAll('\n', '\r\n');
  f.put('docs/app.md', original);
  const stamped = f.run('stamp', 'docs/app.md', '--root', 'src');
  assert.equal(stamped.status, 0, stamped.output);
  const stampedBytes = f.read('docs/app.md');
  assert.match(stampedBytes, /^steer_hash: [a-f0-9]{64}\r$/m);
  assert.equal(stampedBytes.replace(/^steer_hash: [a-f0-9]{64}\r\n/m, ''), original);
  f.baseline();
  assert.equal(f.run('check').status, 0);
  change(f);
  const result = f.run('check');
  assert.equal(result.status, 1, result.output);
  assert.match(result.stdout, /^docs\/stale_page /m);
  assert.match(result.stderr, /^REGRESSION docs 0 -> 1$/m);
});

for (const [name, change, target] of [
  ['unmapped page', () => {}, 'not-maintained.md'],
  ['page without a declaration', () => {}, 'docs/app.md'],
  ['missing input', f => f.put('docs/app.md', declaration.replace('main.js', 'missing.js') + '# App\n'), 'docs/app.md'],
  ['input outside the project', f => f.put('docs/app.md', declaration.replace('src/main.js', '../main.js') + '# App\n'), 'docs/app.md'],
]) test('stamp refuses ' + name, t => {
  const f = fixture(t);
  change(f);
  const before = f.read('docs/app.md');
  assert.equal(f.run('stamp', target).status, 1);
  assert.equal(f.read('docs/app.md'), before);
});

const mapRows = [
  ['raised budget', f => f.alter('budget = 20', 'budget = 21'), 'app budget 20 -> 21'],
  ['wider path with no new paths in checkout', f => f.alter('["src/**"]', '["src/**", "unused/**"]'), 'app adds path unused/**'],
  ['wildcard broadening', f => f.alter('["src/**"]', '["**"]'), 'app adds path **'],
  ['new component', f => f.put('.steer/map.toml', f.read('.steer/map.toml') +
    '\n[components.future]\nrole = "Own future files."\npaths = ["future/**"]\ncommands = []\nconfig = []\ndeps = []\nbudget = 10\n'), 'new component future'],
  ['removed docs inventory', f => f.alter('"docs/**",', ''), 'docs removes coverage for docs/**'],
  ['narrower path', f => f.alter('["src/**"]', '["src/*"]'), null],
  ['extra path already covered', f => f.alter('["src/**"]', '["src/**", "src/*"]'), null],
  ['lower budget', f => f.alter('budget = 20', 'budget = 1'), null],
];

for (const [name, change, finding] of mapRows) test('map loosening: ' + name, t => {
  const f = fixture(t);
  assert.equal(f.run('init').status, 0);
  change(f);
  assert.doesNotMatch(f.run('check').stdout, /^LOOSENED /m);
  f.put('.steer/map.toml', map);
  f.baseline();
  change(f);
  const result = f.run('check');
  if (finding) assert.ok(result.stdout.includes('LOOSENED ' + finding + '\n'), result.output);
  else assert.doesNotMatch(result.stdout, /^LOOSENED /m);
});

for (const [name, change, category] of [
  ['structure rises when docs fall', f => {
    f.put('docs/app.md', '# App\n\n## Features\n');
    f.put('stray', 'x\n');
  }, 'structure'],
  ['docs rises when structure falls', f => {
    fs.rmSync(path.join(f.root, 'stray'));
    f.put('docs/project.md', '# Project\n\n[Missing](missing.md)\n');
    f.put('docs/app.md', '# App\n\n## Features\n');
  }, null],
]) test('ratchet: ' + name, t => {
  const f = fixture(t);
  if (category === 'structure') f.put('docs/app.md', '# App\n\n### Features\n');
  else f.put('stray', 'x\n');
  const base = f.baseline();
  change(f);
  const candidate = f.run('init');
  assert.equal(candidate.status, 0, candidate.output);
  f.commit('Record proposed score');
  const result = f.run('check', '--base', base);
  assert.equal(result.status, 1, result.output);
  assert.ok(result.stderr.includes('REGRESSION ' + (category ?? 'docs')), result.output);
});

test('ratchet advances with the measured candidate score', t => {
  const f = fixture(t);
  f.put('stray', 'bad\n');
  const base = f.baseline();
  fs.rmSync(path.join(f.root, 'stray'));
  const stale = f.run('check', '--base', base);
  assert.equal(stale.status, 1, stale.output);
  assert.match(stale.stderr, /^RECEIPT structure /m);
  assert.equal(f.run('init').status, 0);
  const ready = f.run('check', '--base', base);
  assert.equal(ready.status, 0, ready.output);
  f.commit('Reduce score');
  f.put('stray', 'bad again\n');
  assert.match(f.run('check').stderr, /^REGRESSION structure 0 -> 1$/m);
});

test('first baseline commit and explicit base without Steer', t => {
  const f = fixture(t);
  const base = f.commit('Survey');
  assert.equal(f.run('init').status, 0);
  const candidate = f.run('check', '--base', base);
  assert.equal(candidate.status, 0, candidate.output);
  assert.doesNotMatch(candidate.stdout, /^LOOSENED /m);
  assert.equal(f.run('check', '--base', 'missing-ref').status, 1);
});

test('init using another state directory leaves the checkout alone', t => {
  const f = fixture(t);
  const state = fs.mkdtempSync(path.join(path.dirname(f.root), 'steer-external-'));
  t.after(() => fs.rmSync(state, { recursive: true, force: true }));
  fs.writeFileSync(path.join(state, 'map.toml'), map);
  const before = f.git('status', '--porcelain');
  const result = f.run('init', '--root', f.root, '--state', state);
  assert.equal(result.status, 0, result.output);
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(state, 'score.json'), 'utf8')), { structure: 0, docs: 0 });
  assert.equal(f.git('status', '--porcelain'), before);
  assert.equal(fs.existsSync(path.join(f.root, '.steer/score.json')), false);
});

for (const [name, replacement] of [
  ['unknown keys', value => value.replace('budget = 20', 'budget = 20\nmystery = []')],
  ['unsupported wildcard', value => value.replace('src/**', 'src/*.js')],
  ['noncanonical path', value => value.replace('src/**', 'src/../**')],
  ['noninteger budget', value => value.replace('budget = 20', 'budget = "20"')],
  ['duplicate field', value => value.replace('budget = 20', 'budget = 20\nbudget = 20')],
]) test('invalid map: ' + name, t => {
  const f = fixture(t);
  f.put('.steer/map.toml', replacement(map));
  const result = f.run('init');
  assert.equal(result.status, 1, result.output);
  assert.equal(fs.existsSync(path.join(f.root, '.steer/score.json')), false);
});

test('template map parses', t => {
  const f = fixture(t);
  f.put('.steer/map.toml', template);
  const result = f.run('init');
  assert.equal(result.status, 0, result.output);
});
