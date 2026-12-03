# Fixture: links.lock files for the plan and recall routes

Each file stands in for a `links.lock` at the root of the repository in
`fixtures/web/plan/repo/`, for `apps/web/tests/server/plan-lock.test.ts` and
`apps/web/tests/server/seance-lock.test.ts`. A lock comes from the scanned
repository, so these files are written as an attacker would write them.

- `valid.links.lock`: accepted by the core validator.
  - `old-docs.example.com/guide`: a fingerprint and a snapshot.
  - `blog.example.net/2019/launch`: no fingerprint; a title made of HTML
    markup, which the format allows and the screen must show as text only.
  - `gone.example.com/only-in-lock`: in the lock but not in any file, so it
    must never become a target.
- `duplicate-key.links.lock`: the same key twice. `JSON.parse` would keep the
  second; the core validator rejects the file.
- `control-title.links.lock`: a title with a BEL and a right-to-left override;
  rejected by the core validator.
- `script-final-url.links.lock`: a `javascript:` final URL; rejected by the
  core validator.
