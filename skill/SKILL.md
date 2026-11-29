---
name: steer
description: Install the Steer structure and docs ratchet in a Git project or guide changes to a project with .steer/map.toml. Route changes to one owner and check violation identities and counts.
---

# Steer

## Install

1. Survey the Git file inventory, entry points, configuration, and maintained Markdown. Identify the existing systems responsible for each role. Draft the map before making a code change.
2. Copy template/map.toml to .steer/map.toml and scorer/steer.mjs to .steer/steer.mjs from the Steer source. Replace the example components. Give each a one-line role, owned path patterns, commands and config keys, allowed dependencies, a line budget, and a Markdown page. Derive budgets from the current files. Include the Steer and CI files under their existing project tooling owner.
3. List maintained Markdown in docs. A component's optional `tests` patterns select owned tests. When test lines exceed code lines, Steer reports one structure finding.
4. With Node 22 or later, install the single runtime dependency where the scorer can resolve it. For a standalone install, ignore .steer/node_modules/ and run this command from the project root.

   ```sh
   npm install --prefix .steer --no-save --package-lock=false --ignore-scripts marked@15.0.12
   node .steer/steer.mjs init
   ```

5. Review the baseline findings. Init records existing violations and succeeds. A malformed map fails validation before the score is written. Copy template/steer.yml into .github/workflows/steer.yml or place its job in the project's approved workflow. Run init again with the workflow in place, then commit the map, score, scorer, and workflow together.

In Steer itself, skip the scorer copy. Use `scorer/steer.mjs` for local commands, the installed Action, and any Git hook. For local commands, export `NODE_PATH="$PWD/.steer/node_modules"` after installing Marked.

## Change a project with Steer

1. Open .steer/map.toml and extend the existing owner. Update the map before changing ownership. Give each command and config key one owner.
2. Update the component page when its contract changes. To opt in to freshness, put a block list of root-relative file paths in its front matter. Quote paths containing YAML punctuation with double quotes.

   ```yaml
   ---
   steer_files:
     - src/player.js
   ---
   ```

   Read those files, reconcile the prose, then run `node .steer/steer.mjs stamp docs/player.md`. Stamping changes only the steer_hash field.
3. Run `node .steer/steer.mjs check`. New identities need trades. Copy the printed class and quoted path or name. Get approval for LOOSENED findings.
4. Record and commit the score with init. Declare swaps with `Steer-Trade: <new identity> for <removed identity>`. Verify with `check --base HEAD^1`. Merges use their merge base.
