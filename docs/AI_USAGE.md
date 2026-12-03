# How Link Necromancer was built with Kiro

This page lists the Kiro features used to build this repository, what each one did here, and where to find the proof.

## Kiro features

| Feature | How it was used | Why it mattered | Evidence |
|---|---|---|---|
| Specs | Six specs, each with requirements, a design and a task list: core engine, CLI and Action, MCP and Power, unbreakable links, the web app and the release. The core-engine and web-app specs were created in Kiro CLI spec mode, requirements first. | Sessions worked from numbered tasks that put the tests first, and the core-engine design was reviewed and revised before any code was written. | `.kiro/specs/core-engine/`, `.kiro/specs/core-engine/.config.kiro`, `.kiro/specs/web-graveyard/.config.kiro`, `.kiro/specs/release/tasks.md` |
| Steering | Five steering files: the product and its anti-goals, the stack and approved libraries, the package layout, the verdict rules and the security rules. Kiro loads the first three into every session in this workspace, and the verdict and security rules whenever a session works on files under `packages/core`. | Sessions that ran at the same time used the same type names, the same libraries and the same rules, such as bot walls giving `unknown` and never `ghost`. | `.kiro/steering/` |
| Hooks | Four hooks. One blocks any edit that would add `.kiro` to a `.gitignore` file, and it refused a real edit during the build. One runs the built CLI on a README or a Markdown file directly in the docs folder when it is saved. One runs Vitest on the changed files when a TypeScript file is saved. One asks an agent to rewrite the verdict table in the docs folder when `packages/core/src/verdicts.ts` changes. | The `.kiro` folder must stay committed, and the first hook enforces that without relying on anyone remembering it. | `.kiro/hooks/block-kiro-in-gitignore.json`, `.kiro/hooks/check-links-on-md-save.json`, `.kiro/hooks/vitest-on-ts-save.json`, `.kiro/hooks/regen-verdicts-doc.json` |
| Custom agent | `seance-reviewer` reviews verdict logic and fixtures against the verdict rules. It may read and search files but may not write files or run commands. The first version of the agent file listed no tools, so it could not read anything and never did a review. After the repair, its first real run found five real defects in the redirect and challenge rules. | A reviewer that only knows the verdict rules found mistakes in the two files that decide whether a live link is reported as dead. | `.kiro/agents/seance-reviewer.json`, 30ec427, `packages/core/src/check/soft-404.ts`, `packages/core/src/check/http-check.ts` |
| MCP | The workspace MCP config starts this repository's own MCP server from the workspace build, with no token and no machine path. A fresh Kiro session in this workspace called `check_link` through it. | It showed that the server works with a real client, beyond the offline tests. | `.kiro/settings/mcp.json`, `packages/mcp/` |
| Powers | The repository ships a Kiro Power that bundles the MCP server with a `verify-sources` skill, so that an agent can check a link before it cites it. | It is how a Kiro user gets the link checks without cloning this repository. | `powers/link-necromancer/plugin.json`, `powers/link-necromancer/mcp.json`, `powers/link-necromancer/skills/verify-sources/SKILL.md` |
| Property-based testing | The specs name the properties that must hold, for example for URL normalization, the SSRF block list and patch round trips. Kiro wrote them as fast-check properties that run with Vitest. At commit eb91a93 there are 139 `fc.assert` calls in 68 test files, counted with git grep. | Generated inputs reach cases that hand-written examples miss, such as unusual address forms and file encodings. | eb91a93, `packages/core/tests/normalize.test.ts`, `packages/core/tests/ssrf.test.ts`, `packages/core/tests/patch-roundtrip.test.ts` |
| Kiro CLI headless sessions | Kiro CLI ran without an interactive prompt, each session on one task list. Eight sessions ran in parallel in the same checkout, each limited to its own files; shared files were changed by one session after the others finished. | Parallel sessions on separate files finished the work in time without overwriting each other. | `.kiro/specs/core-engine/tasks.md`, `.kiro/specs/cli-and-action/tasks.md`, `.kiro/specs/mcp-and-power/tasks.md`, `.kiro/specs/unbreakable-links/tasks.md`, `.kiro/specs/web-graveyard/tasks.md` |

## Defects caught

### A removed HTML link would have left a stray closing tag

- File: `.kiro/specs/core-engine/design.md`
- What was wrong: in the first design, the byte range of an HTML link covered only the opening `<a href>` tag. Removing a link to a hijacked domain would have left its closing `</a>` behind, which changes the file beyond the URL.
- What caught it: a review of Kiro's first design, before any code was written.
- Fixing commit: "docs: revise core-engine design after review".

### GitHub's own routes were read as account names

- File: `packages/core/src/exec/github-owner.ts`
- What was wrong: a link to an image under `https://github.com/user-attachments/assets/` was read as belonging to an account named `user-attachments`. When the asset was missing, the link could be reported as a vampire whose GitHub name anyone could take, although GitHub itself owns that route.
- What caught it: a hand check of the findings of a real census run.
- Fixing commit: "feat(core): report hijacked pages and stop false verdicts found in the census".

### A deep link that redirects to a sign-in page was called dead

- File: `packages/core/src/check/soft-404.ts`
- What was wrong: a deep link into a dashboard that redirects to the vendor's sign-in page was reported as a zombie that lands on the home page. The page is alive; it only needs a login.
- What caught it: the same hand check of the census findings.
- Fixing commit: "feat(core): report hijacked pages and stop false verdicts found in the census".

### Tests used GitHub names that someone could register

- File: `packages/core/tests/namespace-available.test.ts`
- What was wrong: the tests for missing GitHub owners used made-up owner names. Anyone could register such a name later, and the published tests would then point at a stranger's account.
- What caught it: a review of the tests against the project rule that no published file names a domain or a GitHub account that anyone could register.
- Fixing commit: "test(core): use GitHub owner names that nobody can register".

### Census clones failed on Windows and on large repositories

- File: `tools/census/src/clone.ts`
- What was wrong: git on Windows refuses paths longer than 260 characters unless `core.longpaths` is on, and clones larger than 512 MiB were stopped. Both left repositories out of the census.
- What caught it: the census run itself.
- Fixing commit: "fix(census): clone repositories with long paths and up to 1 GB".

## Who did what

Claude Code planned the work. Claude Code wrote the prompts, reviewed the changes, ran the checks and made the commits. Kiro wrote the product code.
