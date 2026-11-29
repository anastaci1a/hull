---
name: steer
description: Install the Steer ratchet for Git structure and maintained Markdown. Extend the owner named by .steer/map.toml.
---
# Steer

## Install
Survey Git files, commands, configuration, and maintained Markdown. Identify each existing owner. Copy template/map.toml to .steer/map.toml and scorer/steer.mjs to .steer/steer.mjs. Replace the examples with owned paths, commands, config keys, dependencies, budgets, and pages.

List maintained Markdown in docs. Give each owner explicit production and tests arrays. Use owned patterns with literal segments, *, or terminal **. Include test support in tests. Production excludes docs, config, generated, and vendored text. Each budget counts all owned text lines.

Use Node 22 or later. Ignore .steer/node_modules/ and install Marked in .steer. In this repository use scorer/steer.mjs and export NODE_PATH="$PWD/.steer/node_modules".
```sh
npm install --prefix .steer --no-save --package-lock=false --ignore-scripts marked@15.0.12
node .steer/steer.mjs init
```
A malformed map fails validation before the score is written. Review initial findings. Install template/steer.yml as the approved workflow or job, rerun init, and commit the map, score, scorer, and workflow together.

## Change a project
Extend the existing owner and reconcile its page. For freshness, add a steer_files block list of root-relative paths to its front matter. Quote YAML punctuation. Run stamp PAGE to update steer_hash.

Check compares the checkout with HEAD. Check --base REF compares the integrated Git tree with REF. The Action checks the PR merge against its target. Push checks use the previous commit, with the default branch merge base for a new branch.

Category and identity occurrence counts can only fall or stay level. Test lines can be at most production lines per owner. Check reads both trees again. Review legacy classifications before they are applied to the accepted tree. Run init to record the measured score.
