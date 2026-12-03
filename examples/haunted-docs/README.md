# Haunted docs

A small set of documents with planted links, one for each Link Necromancer verdict. Each line says what a scan reports for its link.

This folder is the source of the demo: the public demo repository is a copy of it. Every link here points at a page or a domain that someone owns. None points at a domain or a GitHub account name that anyone could register, because readers copy links from documents like these.

## Links

- Ghost: [a page that was never in the Node.js repository](https://github.com/nodejs/node/blob/main/doc/this-page-was-never-here.md) answers 404, and the archive has no copy of it.
- Vampire: [coolstuff.org](https://coolstuff.org/) is a parked domain. Its owner keeps it on a parking service, so the page has nothing to do with this link any more. It is here as a link to read, never as a command to run.
- Zombie: [an address in IBM's retired developerWorks library](https://www.ibm.com/developerworks/library/gone-article/) now redirects to the IBM Developer home page instead of an article.
- Wanderer: [Docker's old install page](https://docs.docker.com/engine/installation/) moved permanently to a new address on the same site.
- Alive: [RFC 2606, Reserved Top Level DNS Names](https://www.rfc-editor.org/rfc/rfc2606.html) answers 200 with its text.
- Unknown: [ResearchGate](https://www.researchgate.net/) answers automated checks with 403, so the scan cannot tell whether the link works.

More planted links:

- [INSTALL.md](INSTALL.md) holds commands that run code. Each points at the project's own maintained source.
- [docs/reference.html](docs/reference.html) holds a link to an anchor that does not exist and a script loaded from a CDN.
- [.github/workflows/demo.yml](.github/workflows/demo.yml) uses a GitHub Action.
