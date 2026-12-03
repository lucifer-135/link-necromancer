# Fixture: plan route repository

`repo/` stands in for a public repository at one commit, for
`apps/web/tests/server/plan.test.ts`. The test builds the tree from these files
and serves their bytes as raw reads.

- `README.md`: three links, two to the same page (`old-docs.example.com/guide`)
  and one with a fragment (`docs.example.org/api#auth`).
- `docs/guide.md`: the `#auth` link again, plus `blog.example.net`.
- `docs/index.html`: one `<a href>`.
- `package.json`: a `homepage` field.
- `notes.txt`: no URL, so no blame is requested for it.
- `necromancer.config.json`: ignores every URL; the plan route must never read it.
