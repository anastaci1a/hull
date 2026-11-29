---
name: steer
description: Install the Steer ratchet for Git structure and maintained Markdown. Extend the owner named by .steer/map.toml.
---
# Steer

## Install
Use Node 22 or later. Copy template/map.toml to .steer/map.toml and scorer/steer.mjs to .steer/steer.mjs. Ignore .steer/node_modules/. In this repository use scorer/steer.mjs and export NODE_PATH="$PWD/.steer/node_modules".
```sh
npm install --prefix .steer --no-save --package-lock=false --ignore-scripts marked@15.0.12
node .steer/steer.mjs init
```
A malformed map fails validation before the score is written. Review initial findings. Install template/steer.yml as the approved workflow or job, rerun init, and commit the map, score, scorer, and workflow together.

## Change a project
Give Git files, canonical kebab-case roles, full commands, and qualified config keys one owner each. Extend existing owners and reconcile their pages. Use literal path segments, *, or terminal **. List maintained Markdown in docs and test support in tests. Production excludes docs, config, generated, and vendored text. Budgets count owned handwritten lines.

List qualified symbols in names. Prefix public and uses with command:, config:, or name:. Cross-owner uses require public names and direct dependencies. Review coverage, including dynamic uses. Omit incomplete lists to mark coverage unverified. For freshness, use a root-relative steer_files block list in front matter, quote YAML punctuation, and run stamp PAGE to update steer_hash.

Check compares the checkout with HEAD. Check --base REF compares the integrated Git tree with REF. The Action checks the PR merge against its target. Push checks use the previous commit, with the default branch merge base for a new branch.

Finding counts and component count may only fall or stay level. Review a commit line `Hull-New: component reason` for each new owner. Growth or a looser map requires a separately approved baseline. Test lines cannot exceed production per owner. Run init to record the measured score.
