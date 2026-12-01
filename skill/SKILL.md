---
name: hull
description: Install the Hull ratchet for Git structure and maintained Markdown. Extend the owner named by .hull/map.toml.
---
# Hull

## Install
Use Node 22 or later. From the Hull checkout (/mnt/disk1/live/projects/harbor/hull on this host), copy template/map.toml to .hull/map.toml and scorer/hull.mjs to .hull/hull.mjs. Ignore .hull/node_modules/. In this repository use scorer/hull.mjs and export NODE_PATH="$PWD/.hull/node_modules".
```sh
npm install --prefix .hull --no-save --package-lock=false --ignore-scripts marked@15.0.12
node .hull/hull.mjs init
```
A malformed map fails validation before the score is written. Review initial findings. Copy the template/hull.yml contents (cp -L) into the approved workflow or job, rerun init, and commit the map, score, scorer, and workflow together.

## Change a project
Give each Git file, kebab-case role, full command and qualified config key one owner. Claim one canonical page per owner. Orphans lack both claim and owner. Use literal segments, *, or terminal **. Check Markdown at every depth. Declare test support in tests. Production excludes docs, config, generated and vendor text. Charge owned lines by default.

In an owner's nonhandwritten list, name reviewed regular generated or vendor files within its paths. Use exact repository-relative names. Exemptions affect only the total charge. Review replacements and approve new exemptions at baseline.

List qualified symbols in names. Prefix public and uses with command:, config:, or name:. Cross-owner uses require public names and direct dependencies. Review dynamic uses too. Receipts count all caller inventories as unchecked. Empty uses lists declare zero uses. Missing lists leave reach-ins unknown. Map-only edits must preserve each existing caller, token and resolved owner.

For freshness, use a root-relative hull_files block list in front matter, quote YAML punctuation, and run stamp PAGE to update hull_hash. Check compares the checkout with HEAD. Check --base REF compares the integrated tree with REF. CI checks the PR merge against its target, or pushes against the previous commit or default branch merge base.

Before changing code, inventory repeated logic, implement it once and use it everywhere, and replace narrower functions with similarly simple generalizations, moving callers and deleting originals. Counts must never increase. Lowering duplicate owners, reach-ins or component count by map edit requires accepted production changes or baseline approval. Tests cannot exceed production per owner. Run init to record the score.

Every budget edit needs review. Use productionbudget for a strict physical production ceiling. The trusted gate pins the project reviewer’s Ed25519 public PEM in HULL_REVIEW_KEY. Sign the emitted budget object as compact JSON, a space and the reason. Annotate tag hull-budget/PARENT/CANDIDATE on CANDIDATE with BASE64_SIGNATURE JSON REASON. Other loosening remains blocked.
