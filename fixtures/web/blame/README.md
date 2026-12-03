# Fixture: GitHub GraphQL blame

`two-files.json` is the shape GitHub returns for one aliased blame query over
two files (`f0`, `f1`) when the second path cannot be resolved: the alias is
`null` and a matching entry appears in `errors`. Used by
`apps/web/tests/ports/blame.test.ts`.
