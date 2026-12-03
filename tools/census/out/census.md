## Link census, 2026-12-04

Sample: The 100 public GitHub repositories with the most stars, in the order returned by the GitHub repository search API on the selection date \(query "stars:\>=1000 fork:false is:public", sorted by stars, descending, 100 per page\). Forks are excluded and archived repositories are included. Repeats across pages and names that fail the census slug rules are skipped. No repository was added or removed by hand. Chosen on 2026-12-03. Engine version 0.0.1\+d766ef60cf3073440ed291ace4364d379c77d135.
Links per repository: at most 100, chosen by lowest SHA-256 of repo and URL. Totals only; no repository, link or domain is named.

| Measure | Count |
|---|---:|
| Repositories in the sample | 100 |
| Repositories scanned | 97 |
| Repositories that failed to clone or scan | 3 |
| Unique links seen | 266423 |
| Links checked | 8855 |
| Dead (vampire, ghost or zombie) | 172 |
| Vampire | 6 |
| Ghost | 152 |
| Zombie | 14 |
| Wanderer | 906 |
| Alive | 7047 |
| Unknown (blocked or no answer; not counted as dead) | 730 |
| No record that this page ever existed (no Wayback capture) | 61 |
| GitHub links whose owner could not be looked up (namespace-available not checked) | 0 |
| Links that run code, checked | 337 |
| Links that run code, dead | 0 |
| Repositories with a dead link | 60 |
| Repositories with a vampire link | 6 |

Limits of the method:

- Shallow clones: drift and re-registration are not measured.
- At most 100 links per repository were checked.
- Unknown means the site blocked or did not answer, and is not counted as dead.
- A missing Wayback capture does not prove a page never existed.
- One network location and one date were used.
- Popular GitHub repositories are not representative of all repositories.
- `namespace-available` is unverified.
