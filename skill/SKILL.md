---
name: hull
description: Install the Hull ratchet for Git structure and maintained Markdown. Extend the owner named by .hull/map.toml.
---
# Hull

## Install
Use Node 22 or later. Copy Hull's `template/map.toml` to `.hull/map.toml` and `scorer/hull.mjs` to `.hull/hull.mjs`. Ignore `.hull/node_modules/`. Run `npm install --prefix .hull --no-save --package-lock=false --ignore-scripts` with the exact packages from template/hull.yml, then `node .hull/hull.mjs init`. Set each cap to its measured charge in the first `check --base REF` receipt, or obtain signed approval for headroom.

A malformed map fails validation before the score is written. Review initial findings. Copy `template/hull.yml` with `cp -L` into the approved workflow or job. Rerun init and commit the map, score, scorer and workflow together.

## Change a project
Give each Git file, kebab-case role, full command and qualified config key one owner. Claim one canonical page per owner. Orphans lack both claim and owner. Use literal segments, *, or terminal **. Check Markdown at every depth. Declare test support in tests. Production excludes docs, config, generated and vendor text.

Count static words. Charge at least ceil(UTF-8 bytes / 16) per static value and per file. Track text blobs and in-tree links. Text and Markdown slack can carry live dense text.

An inherited gitlink pin delegates content review to the child repository. Any change to a root .gitmodules name or its entry, including case variants, requires fresh parent review for the pins that remain. If a base tree is malformed, have the parent reviewer accept the repaired tree out of band as the new baseline.

Bash files need shfmt v3.12.0 at HULL_SHFMT or on PATH. Tests minus production tokens may not exceed the parent’s excess, and a new owner starts at zero. Comments are free up to the file's own visible code size: each file pays the larger of its code, its comments and its code bytes.

Rust parse recovery records a finding and charges the file as text.

An owner's nonhandwritten list names exact regular files within its paths to leave its total charge, even non-text; other checks still apply. Add one only when the project owner names it, citing that in the map. Never request additions.

List qualified symbols in names. Prefix public and uses with command:, config:, or name:. Cross-owner uses require public names and direct dependencies. Review dynamic uses too. Receipts count all caller inventories as unchecked. Empty uses lists declare zero uses. Missing lists leave reach-ins unknown. Map-only edits must preserve each existing caller, token and resolved owner.

In the map’s [freshness] table, give each quoted page path an array with an empty digest followed by input paths. Run stamp PAGE, children first in separate invocations. Check compares the checkout with HEAD, or the integrated tree with --base REF.

CI checks the PR merge against its target, or pushes against the previous commit or default branch merge base.

Before changing code, inventory repeated logic, implement it once and use it everywhere, and replace narrower functions with similarly simple generalizations, moving callers and deleting originals. Counts, including tokens over budget, must never increase. Lowering duplicate owners, reach-ins or component count by map edit requires accepted production changes or baseline approval. Run init to record the score.

Budget edits, wider ownership paths, nonhandwritten additions and freshness retirements share one signed review, checking citations. Approve each added glob including its future matches.

Productionbudget is a strict production ceiling. Raising testexcess, the test-over-production ceiling, needs the same review. The trusted gate pins the project reviewer’s Ed25519 public PEM in HULL_REVIEW_KEY. Sign the emitted budget object as compact JSON, a space and the reason. Annotate tag hull-budget/PARENT/CANDIDATE on CANDIDATE with BASE64_SIGNATURE JSON REASON. Other loosening remains blocked.
