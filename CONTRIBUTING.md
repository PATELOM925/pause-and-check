# Contributing to Pause and Check

Start with the [local demo](README.md#run-locally). Use fictional messages and synthetic or scripted audio. Keep real messages, screenshots, credentials, local databases and model files out of the repository.

## Making a change

1. Create a descriptive branch from the default branch. Keep each pull request focused on one change.
2. Add a regression test for a fix or an example for a new behavior. Include the fallback when optional services are unavailable.
3. Run `node tools/check.mjs` from the repository root. CI uses Node.js 22 and Python 3.12. The standard checks require no npm or pip dependencies.
4. Describe the behavior, how you tested it, and any privacy, accessibility or API changes in the pull request. Ask another contributor to review it before merging.

To enable local checks, run `git config core.hooksPath .githooks`. The commit hook lints changed files and the push hook runs the full suite.

## Project conventions

- Keep browser code in ES modules. Keep the decision engine independent of the DOM and render untrusted text with `textContent`.
- Put interface text in `app/i18n/`, phrases in `app/data/keywords/` and sourced warning definitions in `app/data/signs.json`. Keep the name **Pause and Check** in every language.
- Include a source for each new safety claim. Ask a speaker to review translations and keep unreviewed text clearly labeled. Check keyboard navigation and right-to-left layouts.
- Keep the default text check offline. Document any new network activity, user control, data sent and storage behavior in the [architecture reference](system-architecture-diagram.md).
- Preserve evidence for each warning. Never describe a message as safe. Keep evaluation examples separate from training data.

## Running checks separately

| Check | Command |
| --- | --- |
| Repository lint | `node tools/lint.mjs` |
| Browser logic and data | `node --test` |
| Local services | `python3 -m unittest discover -s tests/py -t .` |

On Windows use `python` for the Python command. To replay a randomized failure, set `PROP_SEED` to the value in the failure report and rerun the Node tests.
