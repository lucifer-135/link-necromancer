# Fixture: Wayback Machine responses

For `apps/web/tests/server/then-recall.test.ts` and the séance route tests.

- `cdx-closest-2019.json`: CDX answer (JSON output) for the closest 200 capture of
  `https://old-docs.example.com/guide` near 12 March 2019.
- `capture-guide-2019.html`: the archived page served at
  `https://web.archive.org/web/20190304101010id_/https://old-docs.example.com/guide`.
  It carries a `<script>` and a `<style>` whose text must never reach the main text.
- `live-guide-2025.html`: the same page as it reads today, with changed passages,
  for the both-sides recall.
