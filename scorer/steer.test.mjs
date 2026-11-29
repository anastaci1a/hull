import assert from 'node:assert/strict';
import { execFileSync, spawnSync } from 'node:child_process';
import fs from 'node:fs';
import { createRequire } from 'node:module';
import os from 'node:os';
import path from 'node:path';
import test from 'node:test';
import { fileURLToPath } from 'node:url';

const scorer = fileURLToPath(new URL('./steer.mjs', import.meta.url));
const template = fs.readFileSync(new URL('../template/map.toml', import.meta.url), 'utf8');
const workflow = fs.readFileSync(new URL('../template/steer.yml', import.meta.url), 'utf8');
const skill = fs.readFileSync(new URL('../skill/SKILL.md', import.meta.url), 'utf8');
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
const spacedDeclaration = declaration.replace('  - src/main.js\n', '  - src/main.js\n\n  - src/second.js\n');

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
  ['test lines exceed code lines', f => {
    f.alter('budget = 20', 'budget = 20\ntests = ["src/spec/**"]');
    f.put('src/spec/example.js', 'one\n');
    assert.deepEqual(f.run('init').score, { structure: 0, docs: 0 });
    f.put('src/spec/example.js', 'one\ntwo\n');
  }, 'test_proportion'],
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
  ['a tracked file replaced by a directory counts only its unmapped leaf', f => {
    f.put('stray', 'x');
    f.commit('Track a file');
    fs.rmSync(path.join(f.root, 'stray'));
    f.put('stray/leaf', 'x');
  }, 'unmapped_file'],
  ['declared dependency edges are deferred', f => f.alter('deps = ["project"]', 'deps = ["missing"]'), null],
];

for (const [name, change, kind] of structureRows) test('structure: ' + name, t => {
  const f = fixture(t);
  change(f);
  const result = f.run('init');
  assert.equal(result.status, 0, result.output);
  assert.deepEqual(result.score, { structure: kind ? 1 : 0, docs: 0 });
  const { identities, ...recorded } = JSON.parse(f.read('.steer/score.json'));
  assert.deepEqual(recorded, result.score);
  assert.equal(identities.length, kind ? 1 : 0);
  if (kind) assert.ok(result.stdout.includes('structure/' + kind + ' '), result.output);
});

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

for (const [name, change, inputs = declaration, detail = 'missing or mismatched steer_hash'] of [
  ['source bytes', f => f.put('src/main.js', 'changed\n')],
  ['declared path', f => {
    f.put('src/alias.js', f.read('src/main.js'));
    f.put('docs/app.md', f.read('docs/app.md').replace('src/main.js', 'src/alias.js'));
  }],
  ['source after a blank line', f => f.put('src/second.js', 'changed\n'), spacedDeclaration],
  ['missing source named after a blank line', f => fs.rmSync(path.join(f.root, 'src/second.js')),
    spacedDeclaration, 'invalid or missing described file src/second.js'],
  ['malformed list row after a blank line', f => f.put('docs/app.md', f.read('docs/app.md')
    .replace('  - src/second.js', 'src/second.js')), spacedDeclaration,
    'expected a file path on each steer_files list row'],
]) test('stamp checks a change in ' + name, t => {
  const f = fixture(t);
  if (inputs === spacedDeclaration) f.put('src/second.js', 'second\n');
  const original = (inputs + f.read('docs/app.md')).replaceAll('\n', '\r\n');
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
  assert.ok(result.stdout.includes(detail), result.output);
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
  ['removed docs inventory is outside map loosening', f => f.alter('"docs/**",', ''), null],
  ['narrower path', f => f.alter('["src/**"]', '["src/*"]'), null],
  ['extra path already covered', f => f.alter('["src/**"]', '["src/**", "src/*"]'), null],
  ['equivalent recursive path replaces two depth ranges', f => f.alter('["src/*", "src/*/**"]', '["src/**"]'),
    null, '["src/*", "src/*/**"]'],
  ['equivalent recursive path replaces three depth ranges', f => f.alter('["src/*", "src/*/*", "src/*/*/**"]', '["src/**"]'),
    null, '["src/*", "src/*/*", "src/*/*/**"]'],
  ['recursive path adds a missing intermediate depth', f => f.alter('["src/*", "src/*/*/**"]', '["src/**"]'),
    'app adds path src/**', '["src/*", "src/*/*/**"]'],
  ['literal name cannot cover a wildcard at the same depth', f => f.alter('["src/main.js", "src/*/**"]', '["src/**"]'),
    'app adds path src/**', '["src/main.js", "src/*/**"]'],
  ['lower budget', f => f.alter('budget = 20', 'budget = 1'), null],
];

for (const [name, change, finding, priorPaths = '["src/**"]'] of mapRows) test('map loosening: ' + name, t => {
  const f = fixture(t);
  f.alter('["src/**"]', priorPaths);
  const initial = f.read('.steer/map.toml');
  assert.equal(f.run('init').status, 0);
  change(f);
  assert.doesNotMatch(f.run('check').stdout, /^LOOSENED /m);
  f.put('.steer/map.toml', initial);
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
  assert.deepEqual(stale.score, { structure: 0, docs: 0 });
  assert.deepEqual(JSON.parse(f.read('.steer/score.json')),
    { structure: 1, docs: 0, identities: ['structure/unmapped_file "stray"'] });
  assert.equal(stale.status, 0, stale.output);
  assert.equal(f.run('init').status, 0);
  const ready = f.run('check', '--base', base);
  assert.equal(ready.status, 0, ready.output);
  f.commit('Reduce score');
  f.put('stray', 'bad again\n');
  assert.match(f.run('check').stderr, /^REGRESSION structure 0 -> 1$/m);
});

for (const [category, addFinding] of [
  ['structure', (f, i) => f.put('stray' + i, 'x\n')],
  ['docs', (f, i) => f.put('docs/orphan' + i + '.md', '# Orphan\n')],
]) test('ratchet: ' + category + ' rises from 1 to 2', t => {
  const f = fixture(t);
  addFinding(f, 1);
  const base = f.baseline();
  addFinding(f, 2);
  assert.equal(f.run('init').status, 0);
  f.commit('Record proposed score');
  const result = f.run('check', '--base', base);
  assert.equal(result.status, 1, result.output);
  assert.equal(result.stderr.trim(), 'REGRESSION ' + category + ' 1 -> 2');
});

for (const [name, trade] of [
  ['merge rejects a same-count identity swap', null],
  ['accepts a matching trade and rejects a mismatched trade', 'Steer-Trade: structure/unmapped_file "new" for structure/unmapped_file "old for name"'],
]) test('ratchet: ' + name, t => {
  const f = fixture(t);
  f.put('old for name', 'old\n');
  const base = f.baseline();
  fs.rmSync(path.join(f.root, 'old for name'));
  f.put('new', 'new\n');
  assert.equal(f.run('init').status, 0);
  const tip = f.commit(trade ? 'Replace stray path\n\n' + trade : 'Replace stray path');
  if (trade) {
    const accepted = f.run('check', '--base', base);
    assert.equal(accepted.status, 0, accepted.output);
    f.put('src/main.js', 'unrelated\n');
    f.commit('Unrelated change\n\n' + trade);
    assert.match(f.run('check', '--base', base).stderr, /^INVALID TRADE /m);
    f.put('src/main.js', 'changed again\n');
    f.commit('Unrelated change\n\n' + trade.replace('old for name', 'unrelated'));
  } else {
    f.git('checkout', '-qb', 'other', base);
    f.put('src/main.js', 'changed\n');
    f.commit('Update source');
    f.git('checkout', '-q', 'main');
    f.git('-c', 'user.name=Steer Tests', '-c', 'user.email=tests@example.test', 'merge', '--no-edit', 'other');
  }
  const rejected = f.run('check', '--base', trade ? base : tip);
  assert.equal(rejected.status, 1, rejected.output);
  assert.match(rejected.output, trade ? /^INVALID TRADE /m : /^NEW structure\/unmapped_file "new"$/m);
});

test('Action: new branch uses the merge base with the default branch', t => {
  const f = fixture(t);
  f.alter('budget = 100', 'budget = 1000');
  f.put('.steer/steer.mjs', fs.readFileSync(scorer, 'utf8'));
  f.put('stray', 'x\n');
  const base = f.baseline();
  f.put('default-only', 'x\n');
  f.alter('budget = 20', 'budget = 22');
  assert.equal(f.run('init').status, 0);
  f.git('update-ref', 'refs/remotes/origin/default/lane', f.commit('Advance default branch'));
  f.git('checkout', '-qb', 'feature', base);
  f.put('feature-only', 'x\n');
  f.alter('budget = 20', 'budget = 21');
  assert.equal(f.run('init').status, 0);
  f.commit('Record proposed score on new branch');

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
  assert.deepEqual(JSON.parse(fs.readFileSync(path.join(state, 'score.json'), 'utf8')), { structure: 0, docs: 0, identities: [] });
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

test('init contract: malformed map exception is documented', () => {
  assert.match(skill, /A malformed map fails validation before the score is written\./);
  assert.match(fs.readFileSync(scorer, 'utf8'), /\/\/ .*A malformed map fails validation before the baseline write\./);
});

test('template map parses', t => {
  const f = fixture(t);
  f.put('.steer/map.toml', template);
  const result = f.run('init');
  assert.equal(result.status, 0, result.output);
});
