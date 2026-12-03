# Fixture: GitHub REST responses

Recorded shapes of GitHub REST API responses (trimmed to the fields the web
app reads) for `apps/web/tests/ports/github-plan.test.ts` and the plan route
tests:

- `repo.json`: `GET /repos/octocat/haunted-docs`
- `repo-private.json`: a repository answering with `private: true`
- `branch.json`: `GET /repos/octocat/haunted-docs/branches/main`
- `tree.json`: `GET /repos/octocat/haunted-docs/git/trees/<sha>?recursive=1`, with a
  directory, a symlink (mode `120000`) and a submodule (type `commit`)
- `rate-limit.json`: `GET /rate_limit`
