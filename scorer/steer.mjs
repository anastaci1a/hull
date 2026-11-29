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
const assignment = new RegExp(
  '^([a-z]+)[ \\t]*=[ \\t]*(' + quoted + '|\\[(?:' + quoted + '|[\\s,])*\\]|\\d+)[ \\t]*(?:\\n|$)',
);
const textList = value => Array.isArray(value) && value.every(item =>
  typeof item === 'string' && item.trim() === item && item.length > 0 && !/[\x00-\x1f]/.test(item));
const count = value => Number.isSafeInteger(value) && value >= 0;
const relative = file => typeof file === 'string' && !/[\x00-\x1f\\]/.test(file) &&
  file.split('/').every(piece => piece && piece !== '.' && piece !== '..');
const pattern = value => relative(value) && value.split('/').every((piece, index, pieces) =>
  !piece.includes('*') || piece === '*' || (piece === '**' && index === pieces.length - 1));

function parseMap(source) {
  let input = source.replace(/\r\n/g, '\n').replace(
    /"(?:[^"\\\n]|\\.)*"|#[^\n]*/g, token => token.startsWith('#') ? '' : token,
  ).trim();
  const top = Object.create(null), components = Object.create(null);
  let table = top;
  while (input) {
    const section = /^\[components\.([a-z][a-z0-9_-]*)\][ \t]*(?:\n|$)/.exec(input);
    if (section) {
      const name = section[1];
      if (components[name]) throw new Error('duplicate component ' + name);
      table = components[name] = Object.create(null);
      input = input.slice(section[0].length).trimStart();
      continue;
    }
    const field = assignment.exec(input);
    if (!field) throw new Error('unsupported map syntax near ' + JSON.stringify(input.split('\n')[0]));
    const [, key, value] = field;
    if (Object.hasOwn(table, key)) throw new Error('duplicate map key ' + key);
    table[key] = JSON.parse(value.replace(/,\s*\]$/, ']'));
    input = input.slice(field[0].length).trimStart();
  }
  if (Object.keys(top).some(key => key !== 'docs') || !textList(top.docs) || !top.docs.every(pattern)) {
    throw new Error('map needs a top-level docs array of path patterns');
  }
  if (Object.keys(components).length === 0) throw new Error('map needs at least one component');
  const fields = ['role', 'paths', 'commands', 'config', 'deps', 'budget', 'page', 'tests'];
  for (const [name, component] of Object.entries(components)) {
    const { role, paths, commands, config, deps, budget, page, tests = [] } = component;
    if (Object.keys(component).some(key => !fields.includes(key)) ||
        !textList([role]) || !textList(paths) || !paths.length || !paths.every(pattern) ||
        !textList(commands) || !textList(config) || !textList(deps) || !count(budget) ||
        !textList(tests) || !tests.every(pattern) ||
        (page !== undefined && (!relative(page) || !page.endsWith('.md')))) {
      throw new Error('invalid map fields for component ' + name);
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

function git(root, ...args) {
  return execFileSync('git', args, { cwd: root, encoding: 'utf8', maxBuffer: 64 * 1024 * 1024,
    stdio: ['ignore', 'pipe', 'pipe'] });
}

function inventory(root) {
  const names = new Set(git(root, 'ls-files', '-z', '--cached', '--others', '--exclude-standard')
    .split('\0').filter(file => file && file !== scoreFile));
  const files = new Map();
  for (const file of [...names].sort()) {
    const stat = fs.lstatSync(path.join(root, file), { throwIfNoEntry: false });
    if (stat && !stat.isDirectory()) files.set(file, stat);
  }
  return files;
}

function regular(root, file, stat) {
  const absolute = path.join(root, file);
  return stat?.isFile() && fs.realpathSync(absolute) === absolute;
}

function lines(bytes) {
  if (bytes.includes(0) || !bytes.length) return 0;
  let total = bytes.at(-1) === 10 ? 0 : 1;
  for (const byte of bytes) if (byte === 10) total++;
  return total;
}

function duplicateClaims(entries, field, kind, add) {
  const claims = new Map();
  for (const [name, component] of entries) {
    for (const value of component[field]) {
      if (!claims.has(value)) claims.set(value, []);
      claims.get(value).push(name);
    }
  }
  for (const [value, owners] of claims) {
    if (owners.length > 1) add(kind, value, owners.join(', '));
  }
}

function structure(root, files, entries, add) {
  const totals = new Map(entries.map(([name]) => [name, { code: 0, tests: 0 }]));
  for (const [file, stat] of files) {
    const owners = entries.filter(([, component]) => component.paths.some(glob => covers(glob, file, true)));
    if (!owners.length) add('unmapped_file', file);
    if (owners.length > 1) add('duplicate_path', file, owners.map(([name]) => name).join(', '));
    if (!owners.length || !regular(root, file, stat)) continue;
    const length = lines(fs.readFileSync(path.join(root, file)));
    for (const [name, { tests = [] }] of owners) {
      totals.get(name)[tests.some(glob => covers(glob, file, true)) ? 'tests' : 'code'] += length;
    }
  }
  duplicateClaims(entries, 'commands', 'duplicate_command', add);
  duplicateClaims(entries, 'config', 'duplicate_config', add);
  for (const [name, { budget }] of entries) {
    const { code, tests } = totals.get(name), total = code + tests;
    if (total > budget) add('budget_overrun', name, total + ' lines > ' + budget);
    if (tests > code) add('test_proportion', name, tests + ' test lines > ' + code + ' code lines');
  }
}

// Prose and local Markdown checks ported from Localica tools/docs/docs.mjs.
function slug(text) {
  return text.toLowerCase().replace(/<[^>]*>/g, '').replace(/\[([^\]]*)\]\([^)]*\)/g, '$1')
    .replace(/[^\p{L}\p{N}_\-\s]/gu, '').replace(/ /g, '-');
}

function words(text) {
  return text.replace(/\[([^\]]+)\]\([^)]*\)/g, '$1').replace(/<[^>]*>/g, '')
    .trim().split(/\s+/).filter(Boolean).length;
}

function proseErrors(source, file) {
  const errors = [];
  let content = source.replace(/<!--[\s\S]*?-->/g, '');
  if (file === 'DOCUMENTATION.md') {
    content = content.replace(/## Required standard\n[\s\S]*?(?=\n## Scope and review)/, '');
  }
  function limit(text, size, label) {
    const length = words(text);
    if (length >= size) errors.push(label + ' has ' + length + ' words: ' + text.slice(0, 70));
  }
  function visit(tokens) {
    for (const token of tokens) {
      const { type, text } = token;
      if (type === 'paragraph') limit(text, 60, 'paragraph');
      if (type === 'list') for (const item of token.items) limit(item.text, 30, 'bullet');
      if (type === 'table') for (const row of token.rows) for (const cell of row) {
        limit(cell.text, 60, 'table cell');
      }
      if (type === 'blockquote') visit(token.tokens);
      if (type === 'code' && /[=∇∈]/.test(text) && (!token.lang || token.lang === 'text')) {
        errors.push('mathematical code block needs display LaTeX');
      }
    }
  }
  visit(markdown.lexer(content));
  if (/\b(?:Ana|Anastacia|Anastaciia|Anastasia)\b/i.test(content.replace(/https?:\/\/[^\s)]+/g, ''))) {
    errors.push('personal name in maintained prose');
  }
  if (/\x60[^\x60\n]*(?:\s=\s|∈|∇)[^\x60\n]*\x60/.test(content)) errors.push('inline formula needs display LaTeX');
  return errors;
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
  if (header?.index === 0) {
    return { open: header[1], meta: header[2], close: header[3], body: source.slice(header[0].length) };
  }
  return { meta: '', body: source };
}

function existingPath(absolute) {
  try {
    return fs.realpathSync(absolute);
  } catch (error) {
    if (['ENOENT', 'ENOTDIR', 'ELOOP'].includes(error.code)) return undefined;
    throw error;
  }
}

function docLinks(root, source, file, tokens, readHeadings, add) {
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
    const resolved = target && path.resolve(root, target);
    const real = resolved?.startsWith(root + path.sep) || resolved === root
      ? existingPath(resolved) : undefined;
    if (!real || (real !== root && !real.startsWith(root + path.sep))) {
      add('link', file, 'missing local target ' + ref.href);
    } else if (fragment && target.endsWith('.md') && !readHeadings(real).has(fragment)) {
      add('link', file, 'missing fragment ' + ref.href);
    }
  }
}

function freshness(root, files, file, meta) {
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
    if (!relative(input) || input === file || !regular(root, input, files.get(input))) {
      throw new Error('invalid or missing described file ' + String(input));
    }
    const digest = createHash('sha256').update(fs.readFileSync(path.join(root, input))).digest('hex');
    hash.update(JSON.stringify([input, digest]) + '\n');
  }
  return { hash: hash.digest('hex'), rows, index: hashes[0] ?? rows.length };
}

function maintained(root, files, map) {
  const claims = new Set(Object.values(map.components).map(component => component.page));
  const pages = new Set([...files].filter(([file, stat]) => file.endsWith('.md') &&
    (claims.has(file) || map.docs.some(glob => covers(glob, file, true))) && regular(root, file, stat))
    .map(([file]) => file));
  return { pages, claims };
}

function documentation(root, files, map, entries, add) {
  const { pages, claims } = maintained(root, files, map);
  for (const [name, { page }] of entries) {
    if (!pages.has(page)) add('missing_page', name, page);
  }
  const cache = new Map();
  function readHeadings(real) {
    if (!cache.has(real)) {
      const tokens = fs.statSync(real).isFile() ? markdown.lexer(splitPage(fs.readFileSync(real, 'utf8')).body) : [];
      cache.set(real, headings(tokens));
    }
    return cache.get(real);
  }
  for (const file of pages) {
    if (!claims.has(file)) add('orphan_page', file);
    const absolute = path.join(root, file);
    const { meta, body } = splitPage(fs.readFileSync(absolute, 'utf8'));
    const tokens = markdown.lexer(body);
    cache.set(absolute, headings(tokens));
    for (const error of proseErrors(body.replace(/\r\n/g, '\n'), file)) add('prose', file, error);
    const hs = tokens.filter(token => token.type === 'heading');
    if (hs.filter(h => h.depth === 1).length !== 1) add('prose', file, 'expected one H1');
    for (let i = 1; i < hs.length; i++) {
      if (hs[i].depth > hs[i - 1].depth + 1) add('prose', file, 'skipped heading level: ' + hs[i].text);
    }
    docLinks(root, body, file, tokens, readHeadings, add);
    try {
      const stamp = freshness(root, files, file, meta);
      if (stamp && stamp.rows[stamp.index]?.trimEnd() !== 'steer_hash: ' + stamp.hash) {
        add('stale_page', file, 'missing or mismatched steer_hash');
      }
    } catch (error) {
      add('stale_page', file, error.message);
    }
  }
}

function loosening(before, after) {
  const changes = [];
  for (const [name, component] of Object.entries(after.components)) {
    const previous = before.components[name];
    if (!previous) {
      changes.push('new component ' + name);
      continue;
    }
    if (component.budget > previous.budget) {
      changes.push(name + ' budget ' + previous.budget + ' -> ' + component.budget);
    }
    for (const glob of component.paths) {
      if (addsCoverage(previous.paths, glob)) changes.push(name + ' adds path ' + glob);
    }
  }
  return changes;
}

function readScore(source) {
  const score = JSON.parse(source);
  const hasIdentities = score && Object.hasOwn(score, 'identities');
  if (!score || Object.keys(score).length !== categories.length + Number(hasIdentities) ||
      !categories.every(key => count(score[key])) || (hasIdentities && !textList(score.identities))) {
    throw new Error('score.json needs non-negative structure and docs integers and optional identities');
  }
  return score;
}

function baseline(root, ref) {
  let commit;
  try {
    commit = git(root, 'rev-parse', '--verify', '--end-of-options', (ref ?? 'HEAD') + '^{commit}').trim();
  } catch (error) {
    if (ref === undefined && !git(root, 'for-each-ref', '--format=%(refname)',
      git(root, 'symbolic-ref', 'HEAD').trim()).trim()) return null;
    throw error;
  }
  const [parents, ...message] = git(root, 'show', '-s', '--format=%P%n%B', 'HEAD').split('\n');
  const [parent, ...merged] = parents.split(' ');
  if (merged.length) commit = git(root, 'merge-base', '--octopus', parent, ...merged).trim();
  else if (ref) commit = git(root, 'merge-base', 'HEAD', commit).trim();
  if (!git(root, 'ls-tree', '--name-only', commit, '--', scoreFile).trim()) return null;
  return {
    commit, parent, trades: ref || merged.length ? message.filter(line => line.startsWith('Steer-Trade:')) : [],
    score: readScore(git(root, 'show', commit + ':' + scoreFile)),
    map: parseMap(git(root, 'show', commit + ':' + mapFile)),
  };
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
  const { pages } = maintained(root, files, map);
  const changes = requested.map(file => {
    if (!pages.has(file)) throw new Error('expected a maintained Markdown page: ' + file);
    const absolute = path.join(root, file);
    const { open, meta, close, body } = splitPage(fs.readFileSync(absolute, 'utf8'));
    const stamp = freshness(root, files, file, meta);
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
  const ref = options.get('--base'), alternate = options.get('--state');
  if (!['check', 'init', 'stamp'].includes(verb) || (verb === 'stamp') !== Boolean(pages.length) ||
      (alternate && verb !== 'init') || (ref && verb !== 'check')) {
    throw new Error('usage: steer.mjs check [--base REF] | init [--state DIR] | stamp PAGE... (each accepts --root DIR)');
  }
  const root = fs.realpathSync(git(path.resolve(options.get('--root') ?? '.'), 'rev-parse', '--show-toplevel').trim());
  const state = path.resolve(alternate ?? path.join(root, '.steer'));
  if (!alternate && fs.realpathSync(state) !== state) throw new Error('.steer must be a project directory');
  // Init records score findings. A malformed map fails validation before the baseline write.
  const map = parseMap(readState(path.join(state, 'map.toml')));
  const files = inventory(root);
  if (verb === 'stamp') return stampPages(root, files, map, pages);

  const entries = Object.entries(map.components);
  const current = { structure: 0, docs: 0 }, identities = new Map();
  function report(category) {
    return (kind, subject, detail) => {
      current[category]++;
      const identity = category + '/' + kind + ' ' + JSON.stringify(subject);
      identities.set(identity, (identities.get(identity) ?? 0) + 1);
      console.log(identity, detail ?? '');
    };
  }
  structure(root, files, entries, report('structure'));
  documentation(root, files, map, entries, report('docs'));
  console.log('SCORE ' + JSON.stringify(current));
  const receipt = path.join(state, 'score.json');
  if (verb === 'init') return atomicWrite(receipt,
    JSON.stringify({ ...current, identities: [...identities.keys()].sort() }, null, 2) + '\n');

  const previous = baseline(root, ref);
  const recorded = readScore(readState(receipt));
  const limit = previous?.score ?? recorded, known = new Set(limit.identities);
  const measured = new Set(identities.keys()), added = measured.difference(known), removed = known.difference(measured);
  for (const line of previous?.trades ?? []) {
    const [, next, old] = new RegExp('^Steer-Trade: (\\S+ ' + quoted + ') for (\\S+ ' + quoted + ')$').exec(line) ?? [];
    const parent = previous.parent === previous.commit ? known :
      new Set(readScore(git(root, 'show', previous.parent + ':' + scoreFile)).identities);
    if (!added.delete(next) || !removed.delete(old) || parent.has(next) || !parent.has(old) ||
        git(root, 'status', '--porcelain').trim()) throw new Error('INVALID TRADE ' + line);
    current[next.split('/')[0]] -= identities.get(next);
  }
  if (limit.identities && !recorded.identities) throw new Error('score.json identities are required');
  if (limit.identities) for (const identity of added) console.log('NEW ' + identity);
  if (limit.identities && added.size) process.exitCode = 1;
  if (previous) for (const change of loosening(previous.map, map)) console.log('LOOSENED ' + change);
  for (const category of categories) {
    if (current[category] > limit[category]) {
      console.error('REGRESSION ' + category + ' ' + limit[category] + ' -> ' + current[category]);
      process.exitCode = 1;
    }
  }
}

try {
  main(process.argv.slice(2));
} catch (error) {
  console.error(error.stderr?.trim() || error.message);
  process.exitCode = 1;
}
