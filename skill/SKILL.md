---
name: steer
description: Install the Steer ratchet for Git structure and maintained Markdown. Extend the owner named by .steer/map.toml.
---
# Steer

## Install
Copy template/map.toml to .steer/map.toml and scorer/steer.mjs to .steer/steer.mjs. Use one owner per Git file, canonical role, full command invocation, and qualified configuration key.

List maintained Markdown in docs. Each path pattern uses literal segments, *, or terminal **. Include test support in tests. Production excludes docs, config, generated, and vendored text. Budgets count owned handwritten lines.

Use stable kebab-case roles. List qualified symbols in names. Prefix references in public and uses with command:, config:, or name:. Cross-owner uses require a public name and a direct dependency. Review declared coverage, including dynamic uses. Omit an incomplete list to signal unverified coverage.

Use Node 22 or later. Ignore .steer/node_modules/ and install Marked in .steer. In this repository use scorer/steer.mjs and export NODE_PATH="$PWD/.steer/node_modules".
```sh
npm install --prefix .steer --no-save --package-lock=false --ignore-scripts marked@15.0.12
node .steer/steer.mjs init
```
A malformed map fails validation before the score is written. Review initial findings. Install template/steer.yml as the approved workflow or job, rerun init, and commit the map, score, scorer, and workflow together.

## Change a project
Extend the existing owner and reconcile its page. For freshness, add a steer_files block list of root-relative paths to its front matter. Quote YAML punctuation. Run stamp PAGE to update steer_hash.

Check compares the checkout with HEAD. Check --base REF compares the integrated Git tree with REF. The Action checks the PR merge against its target. Push checks use the previous commit, with the default branch merge base for a new branch.

Finding counts and component count may only fall or stay level. Review a commit line `Hull-New: component reason` for each new owner. Growth or a looser map requires a separately approved baseline. Test lines cannot exceed production per owner. Run init to record the measured score.
