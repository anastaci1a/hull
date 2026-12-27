---
name: hull
description: Install the Hull ratchet for Git structure and maintained Markdown. Extend the owner named by .hull/map.toml.
---
# Hull

## Purpose
Hull scores a Git tree against `.hull/map.toml`. A commit may not raise any finding count or loosen policy without signed review, and each owner it touches must keep a clean page.

## Usage
Use Node 22 or later. Copy Hull's `template/map.toml` to `.hull/map.toml` and `scorer/hull.mjs` to `.hull/hull.mjs`. Ignore `.hull/node_modules/`. Run `npm install --prefix .hull --no-save --package-lock=false --ignore-scripts` with the exact packages from template/hull.yml, then:

```sh
node .hull/hull.mjs stamp README.md && node .hull/hull.mjs init && node .hull/hull.mjs check --base origin/main
```

Set each cap to its measured charge in the first receipt, or obtain signed approval for headroom. A malformed map fails validation before the score is written. Copy `template/hull.yml` with `cp -L` into the approved workflow or job. Rerun init and commit the map, score, scorer and workflow together.

## Interface
- `node scorer/hull.mjs check` or `node .hull/hull.mjs check` compares the checkout with HEAD, or the integrated tree with `--base REF`.
- `node scorer/hull.mjs init` or `node .hull/hull.mjs init` records the score; `--state DIR` reads the map there.
- `node scorer/hull.mjs stamp` or `node .hull/hull.mjs stamp` takes owner pages and rewrites their owners' stamps.
- `node --test scorer/hull.test.mjs` runs Hull's tests.

Hull commands accept `--root DIR`. CI checks the PR merge against its target, or pushes against the previous commit or default branch merge base.

## Dependencies
None among owners. The scorer pins marked, web-tree-sitter, yaml, Prettier's Babel parser and the grammars in template/hull.yml. Bash needs shfmt v3.12.0 at HULL_SHFMT or on PATH.

## Outputs
Check prints one JSON receipt and exits 0 only on a pass:
- `checker`: the scorer's SHA-256.
- `base`, `candidate`: tree, map digest, `findings` by identity, `totals` by category and `useCoverage`.
- `paths`: changed files. `deltas`: token change per owner in total, production and tests.
- `verdict`: pass, fail, or unknown when inventory or use coverage is incomplete.
- `diagnostics`: findings and failures such as NEW, INCREASED, REGRESSION and LOOSENED.
- `budget`: the edge to sign when policy loosens.

Init writes totals and identities to `.hull/score.json`.

## Change a project
Give each Git file, kebab-case role, full command and qualified config key one owner. Use literal segments, *, or terminal **. Check Markdown at every depth. Declare test support in tests. Production excludes docs, config, generated and vendor text.

Give each owner a page with the sections above, in order, each holding visible text; comments, headings and rules do not count. Usage needs a nonempty code example. Interface cites each command and unprefixed public name as inline code, Dependencies each dep.

Owners may share a page, and vendored Hull's owner shares its project's page. Orphan pages lack both claim and owner. A commit must clear page findings of owners it touches and link and prose findings of pages it changes.

Give each owner an empty `stamp` string. After reviewing a page against its owners' production files, run stamp PAGE, which also touches the map's owner. On a stamp conflict, rebase and restamp.

Count static words. Charge at least ceil(UTF-8 bytes / 16) per static value and per file. Track text blobs and in-tree links. Text and Markdown slack can carry live dense text.

An inherited gitlink pin delegates content review to the child repository. Any change to a root .gitmodules name or its entry, including case variants, requires fresh parent review for the pins that remain. If a base tree is malformed, have the parent reviewer accept the repaired tree out of band as the new baseline.

Tests minus production tokens may not exceed the parent’s excess, and a new owner starts at zero. Comments are free up to the file's own visible code size: each file pays the larger of its code, its comments and its code bytes.

Text a grammar cannot place is charged as text; Bash, YAML and JSON refuse instead.

An owner's nonhandwritten list names exact regular files within its paths to leave its total charge, even non-text; other checks still apply. Add one only when the project owner names it, citing that in the map. Never request additions.

List qualified symbols in names. Prefix public and uses with command:, config:, or name:. Cross-owner uses require public names and direct dependencies. Review dynamic uses too. Receipts count all caller inventories as unchecked. Empty uses lists declare zero uses. Missing lists leave reach-ins unknown. Map-only edits must preserve each existing caller, token and resolved owner.

Before changing code, inventory repeated logic, implement it once and use it everywhere, and replace narrower functions with similarly simple generalizations, moving callers and deleting originals. Finding counts, including tokens over budget, must never increase. Lowering duplicate owners, reach-ins or component count by map edit requires accepted production changes or baseline approval. Run init to record the score.

Budget edits, wider ownership paths and nonhandwritten additions share one signed review, checking citations. Approve each added glob including its future matches.

Productionbudget is a strict production ceiling. Raising testexcess, the test-over-production ceiling, needs the same review. The trusted gate pins the project reviewer’s Ed25519 public PEM in HULL_REVIEW_KEY. Sign the emitted budget object as compact JSON, a space and the reason. Annotate tag hull-budget/PARENT/CANDIDATE on CANDIDATE with BASE64_SIGNATURE JSON REASON. Other loosening remains blocked.
