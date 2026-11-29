import fs from 'node:fs';
import path from 'node:path';
import { execFileSync } from 'node:child_process';
import { createHash, randomUUID } from 'node:crypto';
import { createRequire } from 'node:module';

const { Marked } = createRequire(import.meta.url)('marked');
const markdown = new Marked({ gfm: true });
markdown.use({ extensions: [{
  name: 'displayMath', level: 'block', start: source => source.indexOf('$$'),
  tokenizer(source) {
    const match = /^\$\$\n([\s\S]*?)\n\$\$(?:\n|$)/.exec(source);
    if (match) return { type: 'displayMath', raw: match[0], text: match[1] };
  },
}] });

const scoreFile = '.steer/score.json';
const mapFile = '.steer/map.toml';
const categories = ['structure', 'docs'];
const quoted = /"(?:[^"\\\n]|\\(?:["\\bfnrt]|u[0-9a-fA-F]{4}))*"/.source;
const section = '\\[components\\.([a-z][a-z0-9_-]*)\\]';
const assignment = '([a-z]+)[ \\t]*=[ \\t]*(' + quoted + '|\\[(?:' + quoted + '|[\\s,])*\\]|\\d+)';
const mapRow = new RegExp('^(?:' + section + '|' + assignment + ')[ \\t]*(?:\\n|$)');
const textList = value => Array.isArray(value) && value.every(item =>
  typeof item === 'string' && item.trim() === item && item.length > 0 && !/[\x00-\x1f]/.test(item));
const count = value => Number.isSafeInteger(value) && value >= 0;
const relative = file => typeof file === 'string' && !/[\x00-\x1f\\]/.test(file) &&
  file.split('/').every(piece => piece && piece !== '.' && piece !== '..');
const pattern = value => relative(value) && value.split('/').every((piece, index, pieces) =>
  !piece.includes('*') || piece === '*' || (piece === '**' && index === pieces.length - 1));

function parseMap(source, migration) {
  let input = source.replace(/\r\n/g, '\n').replace(
    /"(?:[^"\\\n]|\\.)*"|#[^\n]*/g, token => token.startsWith('#') ? '' : token,
  ).trim();
  const components = Object.create(null);
  const top = Object.create(null);
  let table = top;
  while (input) {
    const row = mapRow.exec(input);
    if (!row) throw new Error('unsupported map syntax near ' + JSON.stringify(input.split('\n')[0]));
    const [match, name, key, value] = row;
    if (name) {
      if (components[name]) throw new Error('duplicate component ' + name);
      table = components[name] = Object.create(null);
    } else {
      if (Object.hasOwn(table, key)) throw new Error('duplicate map key ' + key);
      table[key] = JSON.parse(value.replace(/,\s*\]$/, ']'));
    }
    input = input.slice(match.length).trimStart();
  }
  if (Object.keys(top).length !== 1 || !textList(top.docs) || !top.docs.every(pattern)) {
    throw new Error('map needs a top-level docs array of path patterns');
  }
  if (Object.keys(components).length === 0) throw new Error('map needs at least one component');
  const fields = ['role', 'paths', 'commands', 'config', 'deps', 'budget', 'page', 'production', 'tests'];
  for (const [name, component] of Object.entries(components)) {
    const { role, paths, commands, config, deps, budget, page } = component;
    if (Object.keys(component).some(key => !fields.includes(key)) ||
        !textList([role]) || !textList(paths) || !paths.length || !paths.every(pattern) ||
        !textList(commands) || !textList(config) || !textList(deps) || !count(budget) ||
        (page !== undefined && (!relative(page) || !page.endsWith('.md')))) {
      throw new Error('invalid map fields for component ' + name);
    }
    for (const field of ['production', 'tests']) {
      if (migration) component[field] ??= migration[name]?.[field] ?? [];
      if (!textList(component[field]) ||
          component[field].some(glob => !pattern(glob) || (!migration && addsCoverage(paths, glob)))) {
        throw new Error('invalid ' + field + ' paths for component ' + name);
      }
    }
  }
  return { docs: top.docs, components };
}

// The same containment relation matches a literal file and compares two patterns.
function covers(outer, inner, literal = false) {
  const wider = outer.split('/'), narrower = inner.split('/');
  return wider.every((piece, index) => piece === '**' ? index < narrower.length :
    index < narrower.length && (literal || narrower[index] !== '**') &&
    (piece === '*' || piece === narrower[index])) &&
    (wider.at(-1) === '**' || wider.length === narrower.length);
}
function addsCoverage(previous, glob) {
  while (!previous.some(old => covers(old, glob))) {
    if (!glob.endsWith('**')) return true;
    // Split ** into one segment and a deeper tail. Fixed names cannot cover every * value.
    const oneLevel = glob.slice(0, -1);
    if (!previous.some(old => covers(old, oneLevel))) return true;
    glob = oneLevel + '/**';
  }
  return false;
}

const git = (root, ...args) => gitRead(root, args, 'utf8');
const gitRead = (root, args, encoding, input) => execFileSync('git', args, {
  cwd: root, encoding, input, maxBuffer: 64 * 1024 * 1024, stdio: ['pipe', 'pipe', 'pipe'],
});

function inventory(root, tree) {
  if (tree) return gitInventory(root, tree);
  const names = git(root, 'ls-files', '-z', '--cached', '--others', '--exclude-standard').split('\0');
  const files = new Map();
  for (const file of [...new Set(names)].sort()) {
    if (!file) continue;
    const absolute = path.join(root, file);
    const stat = fs.lstatSync(absolute, { throwIfNoEntry: false });
    if (stat?.isSymbolicLink()) files.set(file, { link: fs.readlinkSync(absolute) });
    if (stat?.isFile() && fs.realpathSync(absolute) === absolute) files.set(file, { bytes: fs.readFileSync(absolute) });
  }
  return files;
}
function text(files, file) {
  if (!files.get(file)?.bytes) throw new Error('expected a regular file at ' + file);
  return files.get(file).bytes.toString('utf8');
}
const digestOf = file => file.digest ??= createHash('sha256').update(file.bytes).digest('hex');
function lines(bytes) {
  if (bytes.includes(0) || !bytes.length) return 0;
  let total = bytes.at(-1) === 10 ? 0 : 1;
  for (const byte of bytes) if (byte === 10) total++;
  return total;
}
function duplicateClaims(entries, field, kind, add) {
  const claims = new Map();
  for (const [name, component] of entries) for (const value of component[field]) {
    if (!claims.has(value)) claims.set(value, []);
    claims.get(value).push(name);
  }
  for (const [value, owners] of claims) if (owners.length > 1) add(kind, value, owners.join(', '), owners);
}
const matches = (patterns, file) => patterns.some(glob => covers(glob, file, true));

function structure(files, components, entries, ownersOf, add) {
  const totals = new Map(entries.map(([name]) => [name, { total: 0, production: 0, tests: 0 }]));
  for (const [file, { bytes }] of files) {
    const owners = ownersOf(file);
    if (!owners.length) add('unmapped_file', file);
    if (owners.length > 1) add('duplicate_path', file, owners.join(', '));
    if (!owners.length || !bytes) continue;
    const length = lines(bytes);
    for (const name of owners) {
      const { production, tests } = components[name];
      const counts = totals.get(name);
      const isProduction = matches(production, file);
      const isTest = matches(tests, file);
      if (isProduction && isTest) throw new Error('overlapping production and test paths for ' + name + ': ' + file);
      counts.total += length;
      if (isProduction) counts.production += length;
      if (isTest) counts.tests += length;
    }
  }
  duplicateClaims(entries, 'commands', 'duplicate_command', add);
  duplicateClaims(entries, 'config', 'duplicate_config', add);
  for (const [name, { budget }] of entries) {
    const { total, production, tests } = totals.get(name);
    if (total > budget) add('budget_overrun', name, total + ' lines > ' + budget, [name]);
    if (tests > production) add('test_proportion', name, tests + ' test lines > ' + production + ' production lines', [name]);
  }
}

// Prose and local Markdown checks ported from Localica tools/docs/docs.mjs.
const slug = text => text.toLowerCase().replace(/<[^>]*>/g, '').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
  .replace(/[^\p{L}\p{N}_\-\s]/gu, '').replace(/ /g, '-');
const words = text => text.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/<[^>]*>/g, '')
  .trim().split(/\s+/).filter(Boolean).length;

function prose(source, file, report) {
  let content = source.replace(/<!--[\s\S]*?-->/g, '');
  if (file === 'DOCUMENTATION.md') {
    content = content.replace(/## Required standard\n[\s\S]*?(?=\n## Scope and review)/, '');
  }
  function limit(text, size, label) {
    const length = words(text);
    if (length >= size) report(label + ' has ' + length + ' words: ' + text.slice(0, 70));
  }
  function visit(tokens) {
    for (const token of tokens) {
      const { type, text } = token;
      if (type === 'paragraph') limit(text, 60, 'paragraph');
      if (type === 'list') for (const item of token.items) limit(item.text, 30, 'bullet');
      if (type === 'table') for (const cell of token.rows.flat()) limit(cell.text, 60, 'table cell');
      if (type === 'blockquote') visit(token.tokens);
      if (type === 'code' && /[=∇∈]/.test(text) && (!token.lang || token.lang === 'text')) {
        report('mathematical code block needs display LaTeX');
      }
    }
  }
  visit(markdown.lexer(content));
  if (/\b(?:Ana|Anastacia|Anastaciia|Anastasia)\b/i.test(content.replace(/https?:\/\/[^\s)]+/g, '')))
    report('personal name in maintained prose');
  if (/\x60[^\x60\n]*(?:\s=\s|∈|∇)[^\x60\n]*\x60/.test(content)) report('inline formula needs display LaTeX');
}
function references(source, tokens) {
  const refs = [];
  markdown.walkTokens(tokens, token => {
    if (token.type === 'link' || token.type === 'image') {
      refs.push({ href: token.href, image: token.type === 'image', alt: token.text });
    }
  });
  for (const [tag] of source.matchAll(/<(?:a|img|source|video)\b[^>]*>/g)) {
    for (const match of tag.matchAll(/(?:\s)(?:href|src|poster)=["']([^"']+)["']/g)) {
      refs.push({ href: match[1], image: tag.startsWith('<img'), alt: /\balt=["']([^"']*)/.exec(tag)?.[1] });
    }
  }
  return refs;
}
function headings(tokens) {
  const ids = new Set(), seen = new Map();
  for (const token of tokens) {
    if (token.type !== 'heading') continue;
    const id = slug(token.text), previous = seen.get(id) || 0;
    seen.set(id, previous + 1);
    ids.add(id + (previous ? '-' + previous : ''));
  }
  return ids;
}
function localTarget(file, href) {
  const [location, fragment] = href.split('#');
  const decoded = decodeURIComponent(location.split('?')[0]);
  if (decoded.includes('\\') || decoded.includes('\0')) return {};
  const target = !decoded ? file : decoded.startsWith('/')
    ? path.posix.normalize(decoded).slice(1) || '.'
    : path.posix.join(path.posix.dirname(file), decoded);
  return { target, fragment: fragment ? decodeURIComponent(fragment) : '' };
}
function splitPage(source) {
  const header = /^(---\r?\n)([\s\S]*?)^(---(?:\r?\n|$))/m.exec(source);
  if (header?.index !== 0) return { meta: '', body: source };
  const [full, open, meta, close] = header;
  return { open, meta, close, body: source.slice(full.length) };
}
function resolve(files, dirs, target, depth = 0) {
  target = target.replace(/\/$/, '');
  if (depth >= 40 || (target !== '.' && !relative(target))) return;
  for (let part = target; part !== '.'; part = path.posix.dirname(part)) {
    const link = files.get(part)?.link;
    if (link === undefined) continue;
    if (!link || path.posix.isAbsolute(link)) return;
    const next = path.posix.join(path.posix.dirname(part), link, target.slice(part.length));
    return resolve(files, dirs, next, depth + 1);
  }
  if (files.has(target) || dirs.has(target)) return target;
}
function docLinks(files, dirs, source, file, tokens, readHeadings, add) {
  for (const ref of references(source, tokens)) {
    if (ref.image && !ref.alt?.trim()) add('link', file, 'image lacks description');
    if (/^(?:https?:|mailto:)/.test(ref.href)) continue;
    let link;
    try {
      link = localTarget(file, ref.href);
    } catch {
      add('link', file, 'invalid local link ' + ref.href);
      continue;
    }
    const { target, fragment } = link;
    const real = target && resolve(files, dirs, target);
    if (!real) add('link', file, 'missing local target ' + ref.href);
    else if (fragment && target.endsWith('.md') && !readHeadings(real).has(fragment))
      add('link', file, 'missing fragment ' + ref.href);
  }
}
function freshness(files, file, meta) {
  const rows = meta.split(/(?<=\n)/);
  const starts = rows.flatMap((row, index) => /^steer_files[ \t]*:/.test(row) ? [index] : []);
  if (!starts.length) return null;
  const hashes = rows.flatMap((row, index) => /^steer_hash[ \t]*:/.test(row) ? [index] : []);
  const index = starts[0], inputs = [];
  if (starts.length !== 1 || hashes.length > 1 || !/^steer_files:[ \t]*\r?\n$/.test(rows[index])) {
    throw new Error('expected one steer_files block list and at most one steer_hash');
  }
  for (const row of rows.slice(index + 1)) {
    if (/^\s*(?:#|$)/.test(row)) continue;
    if (/^(?!\s|-(?:\s|$)).+?:(?:\s|$)/.test(row)) break;
    const item = /^ *-[ \t]+(.+?)\s*$/.exec(row);
    if (!item) throw new Error('expected a file path on each steer_files list row');
    inputs.push(item[1].startsWith('"') ? JSON.parse(item[1]) : item[1]);
  }
  if (!inputs.length) throw new Error('steer_files requires at least one path');
  const hash = createHash('sha256');
  for (const input of [...new Set(inputs)].sort()) {
    if (!relative(input) || input === file || !files.get(input)?.bytes) {
      throw new Error('invalid or missing described file ' + String(input));
    }
    hash.update(JSON.stringify([input, digestOf(files.get(input))]) + '\n');
  }
  return { hash: hash.digest('hex'), rows, index: hashes[0] ?? rows.length };
}
function maintained(files, map) {
  const claims = new Set(Object.values(map.components).map(component => component.page));
  const pages = new Set([...files].filter(([file, { bytes }]) =>
    bytes && file.endsWith('.md') && (claims.has(file) || matches(map.docs, file)))
    .map(([file]) => file));
  return { pages, claims };
}
function documentation(files, map, entries, add) {
  const { pages, claims } = maintained(files, map);
  for (const [name, { page }] of entries) if (!pages.has(page)) add('missing_page', name, page, [name]);
  const cache = new Map();
  const dirs = new Set(['.']);
  for (const file of files.keys()) for (let dir = path.posix.dirname(file); !dirs.has(dir); dir = path.posix.dirname(dir))
    dirs.add(dir);
  function readHeadings(real) {
    if (!cache.has(real)) {
      const tokens = files.get(real)?.bytes ? markdown.lexer(splitPage(text(files, real)).body) : [];
      cache.set(real, headings(tokens));
    }
    return cache.get(real);
  }
  for (const file of pages) {
    if (!claims.has(file)) add('orphan_page', file);
    const { meta, body } = splitPage(text(files, file));
    const tokens = markdown.lexer(body);
    cache.set(file, headings(tokens));
    prose(body.replace(/\r\n/g, '\n'), file, detail => add('prose', file, detail));
    const hs = tokens.filter(token => token.type === 'heading');
    if (hs.filter(h => h.depth === 1).length !== 1) add('prose', file, 'expected one H1');
    for (let i = 1; i < hs.length; i++) if (hs[i].depth > hs[i - 1].depth + 1)
      add('prose', file, 'skipped heading level: ' + hs[i].text);
    docLinks(files, dirs, body, file, tokens, readHeadings, add);
    try {
      const stamp = freshness(files, file, meta);
      if (stamp && stamp.rows[stamp.index]?.trimEnd() !== 'steer_hash: ' + stamp.hash)
        add('stale_page', file, 'missing or mismatched steer_hash');
    } catch (error) {
      add('stale_page', file, error.message);
    }
  }
}

function* loosening(before, after) {
  for (const [name, component] of Object.entries(after.components)) {
    const previous = before.components[name];
    if (!previous) {
      yield 'new component ' + name;
      continue;
    }
    if (component.budget > previous.budget) yield name + ' budget ' + previous.budget + ' -> ' + component.budget;
    for (const glob of component.paths) if (addsCoverage(previous.paths, glob)) yield name + ' adds path ' + glob;
  }
}

function commit(root, ref) {
  if (ref) return git(root, 'rev-parse', '--verify', '--end-of-options', ref + '^{commit}').trim();
  try {
    return git(root, 'rev-parse', '--verify', 'HEAD').trim();
  } catch (error) {
    if (!git(root, 'for-each-ref', git(root, 'symbolic-ref', 'HEAD').trim()).trim()) return null;
    throw error;
  }
}

// Read raw blobs so checkout filters and export attributes cannot change the measurement.
function gitInventory(root, tree) {
  const files = new Map();
  const entries = git(root, 'ls-tree', '-rz', tree).split('\0').map(row =>
    /^(\d+) blob (\w+)\t([\s\S]+)$/.exec(row)).filter(Boolean);
  if (!entries.length) return files;
  const body = gitRead(root, ['cat-file', '--batch'], null, entries.map(row => row[2]).join('\n') + '\n');
  let start = 0;
  for (const [, mode, oid, file] of entries) {
    const end = body.indexOf(10, start);
    const size = Number(body.toString('ascii', start, end).split(' ')[2]);
    if (!count(size) || size >= body.length - end) throw new Error('unreadable Git blob ' + oid);
    const bytes = body.subarray(end + 1, end + 1 + size);
    files.set(file, mode === '120000' ? { link: bytes.toString('utf8') } : { bytes });
    start = end + size + 2;
  }
  return files;
}

function moves(before, after) {
  function index(files) {
    const byHash = new Map();
    for (const [file, entry] of files) {
      const hash = entry.bytes ? digestOf(entry) : 'link:' + entry.link;
      byHash.set(hash, byHash.has(hash) ? null : file);
    }
    return byHash;
  }
  const old = index(before);
  const moved = new Map();
  for (const [hash, file] of index(after)) {
    const prior = old.get(hash);
    if (file && prior && !after.has(prior) && !before.has(file)) moved.set(file, prior);
  }
  return moved;
}

function measure(files, map, moved = new Map(), print = false) {
  const entries = Object.keys(map.components).sort().map(name => [name, map.components[name]]);
  const ownersOf = file => entries.filter(([, component]) => matches(component.paths, file)).map(([name]) => name);
  const score = { structure: 0, docs: 0 };
  const occurrences = new Map();
  const report = category => (kind, subject, detail, owners) => {
    score[category]++;
    const rule = category + '/' + kind;
    const identity = rule + ' ' + JSON.stringify([
      owners ? [...new Set(owners)].sort() : ownersOf(subject), owners ? subject : moved.get(subject) ?? subject,
    ]);
    occurrences.set(identity, (occurrences.get(identity) ?? 0) + 1);
    if (print) console.log(rule, JSON.stringify(subject), detail ?? '');
  };
  structure(files, map.components, entries, ownersOf, report('structure'));
  documentation(files, map, entries, report('docs'));
  return { score, occurrences };
}

function readState(file) {
  if (!fs.lstatSync(file).isFile()) throw new Error('expected a regular file at ' + file);
  return fs.readFileSync(file, 'utf8');
}
function atomicWrite(file, content) {
  const current = fs.lstatSync(file, { throwIfNoEntry: false });
  if (current && !current.isFile()) throw new Error('expected a regular file at ' + file);
  const temp = file + '.' + randomUUID() + '.tmp';
  try {
    fs.writeFileSync(temp, content, { flag: 'wx', mode: current ? current.mode & 0o777 : 0o666 });
    if (current) fs.chmodSync(temp, current.mode & 0o777);
    fs.renameSync(temp, file);
  } finally {
    fs.rmSync(temp, { force: true });
  }
}
function stampPages(root, files, map, requested) {
  const { pages } = maintained(files, map);
  const changes = requested.map(file => {
    if (!pages.has(file)) throw new Error('expected a maintained Markdown page: ' + file);
    const absolute = path.join(root, file);
    const { open, meta, close, body } = splitPage(text(files, file));
    const stamp = freshness(files, file, meta);
    if (!stamp) throw new Error('no steer_files list in ' + file);
    const line = 'steer_hash: ' + stamp.hash + (open.endsWith('\r\n') ? '\r\n' : '\n');
    stamp.rows[stamp.index] = line;
    return [absolute, open + stamp.rows.join('') + close + body];
  });
  for (const [file, content] of changes) atomicWrite(file, content);
}

function main(args) {
  const [verb = 'check', ...tail] = args;
  const options = new Map(), pages = [];
  for (let index = 0; index < tail.length; index++) {
    const arg = tail[index];
    if (arg.startsWith('--')) {
      const value = tail[++index];
      if (!['--root', '--state', '--base'].includes(arg) || !value || value.startsWith('--') || options.has(arg)) {
        throw new Error('invalid option ' + arg);
      }
      options.set(arg, value);
    } else pages.push(arg);
  }
  const ref = options.get('--base');
  const alternate = options.get('--state');
  if (!['check', 'init', 'stamp'].includes(verb) || (verb === 'stamp') !== Boolean(pages.length) ||
      (alternate && verb !== 'init') || (ref && verb !== 'check')) {
    throw new Error('usage: steer.mjs check [--base REF] | init [--state DIR] | stamp PAGE... (each accepts --root DIR)');
  }
  const repo = fs.realpathSync(git(path.resolve(options.get('--root') ?? '.'), 'rev-parse', '--show-toplevel').trim());
  const head = verb === 'check' && commit(repo);
  const target = ref ? commit(repo, ref) : head;
  const tree = ref && git(repo, 'merge-tree', '--write-tree', target, head).trim();
  const state = path.resolve(alternate ?? path.join(repo, '.steer'));
  if (!tree && !alternate && fs.realpathSync(state) !== state) throw new Error('.steer must be a project directory');
  const files = inventory(repo, tree);
  // Init records score findings. A malformed map fails validation before the baseline write.
  const map = parseMap(alternate ? readState(path.join(state, 'map.toml')) : text(files, mapFile));
  files.delete(scoreFile);
  if (verb === 'stamp') return stampPages(repo, files, map, pages);
  const before = target ? inventory(repo, target) : new Map();
  if (!before.has(mapFile) && before.has(scoreFile)) throw new Error('accepted tree lacks ' + mapFile);
  before.delete(scoreFile);
  const priorMap = before.has(mapFile) && parseMap(text(before, mapFile), map.components);
  const previous = priorMap && measure(before, priorMap);
  const { score, occurrences } = measure(files, map, previous ? moves(before, files) : undefined, true);
  console.log('SCORE ' + JSON.stringify(score));
  const receipt = path.join(state, 'score.json');
  if (verb === 'init') return atomicWrite(receipt,
    JSON.stringify({ ...score, identities: Object.fromEntries(occurrences) }, null, 2) + '\n');
  if (!previous) return;
  function fail(message, write = console.log) {
    write(message);
    process.exitCode = 1;
  }
  for (const change of loosening(priorMap, map)) fail('LOOSENED ' + change);
  for (const [identity, amount] of occurrences) {
    const limit = previous.occurrences.get(identity) ?? 0;
    if (amount <= limit) continue;
    fail((limit ? 'INCREASED ' : 'NEW ') + identity + ' ' + limit + ' -> ' + amount);
  }
  for (const category of categories) {
    if (score[category] > previous.score[category])
      fail('REGRESSION ' + category + ' ' + previous.score[category] + ' -> ' + score[category], console.error);
  }
}

try {
  main(process.argv.slice(2));
} catch (error) {
  console.error(error.stderr?.trim() || error.stdout?.trim() || error.message);
  process.exitCode = 1;
}
