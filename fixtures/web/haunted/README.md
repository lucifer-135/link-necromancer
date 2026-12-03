# Fixture: the demo repository, offline, for the web app

Inputs for `apps/web/tests/e2e-offline.test.ts`, which runs the plan, check and recall handlers in-process with the browser controller over `examples/haunted-docs/`.

- The repository files are read from `examples/haunted-docs/` itself, so the test always scans the real demo.
- Link responses are the ones recorded for the core demo test in `fixtures/haunted-docs/recorded.json`.
- `history.json` plants what the network cannot replay: the date and commit blame gives each file, and the Wayback Machine captures with their bodies. The IBM article has a 2019 capture whose text is an article, so its comparison shows the article beside the IBM Developer home page that replaced it. Its newest capture answered 301, so the date line shows a status. The missing Node.js page has no capture at any time. `http` replaces the recorded IBM Developer body with a longer one, because the séance compares only pages of 25 words or more.

Every host named here belongs to a maintained project or company, and every commit id is made up. No name in this folder is one that anyone could register.
