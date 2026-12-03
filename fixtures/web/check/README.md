# Fixture: check route pages

For `apps/web/tests/server/check.test.ts`, which runs the real core `checkUrls`
over injected ports.

- `alive-page.html`: a documentation page served with 200 for
  `https://docs.example.org/guide`; every other URL on that host (the soft-404
  probe) answers 404.
