# Haunted-docs fixtures

Inputs for the tests of `examples/haunted-docs/`.

- `recorded.json`: the responses for every link in the demo, recorded from the live network on 2026-12-03 and replayed offline by `packages/core/tests/integration/haunted-docs.test.ts`. Bodies are cut down to the parts the checks read.
- `expected.json`: the verdict each link must get, and the word its line uses to promise it.

`packages/core/tests/integration/haunted-docs-safety.test.ts` keeps a short allow list of the hosts and GitHub owners the demo uses, and a shorter one for links that run code. A link to any other host or owner fails the test. To add a link, first confirm that a maintained project or company holds its domain and owner, then add the names to the allow list. No file here lists names that anyone could register: such a list would hand them to whoever reads it. Planted bad inputs in the tests use reserved names (`example.com`, `example.org`, `.alt`) or `octocat`, which GitHub itself holds.

The demo is copied to a public repository and scanned live, so it has no `domain-available` or `namespace-available` link. Those cases are in `fixtures/core/scenarios/`, offline only.

When a live link changes behaviour, check it again with the built core, update the link or its expectation, and record its responses again.
