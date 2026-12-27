# Test failure log

Every test failure we fix gets one row, from 2026-11-21 to 2026-12-05. After that, the rows decide which tests go:

- **regression**: the test caught a real bug in the product. Keep it.
- **change detector**: the test failed only because the code changed on purpose (copy, a mock's call order, a snapshot of internals). Delete the file once its rows show nothing else, and add its pattern to the list in AGENTS.md.
- **test bug**: the test itself was wrong (order leak, shared state, wall clock). Fix it; it says nothing about the product.

Never delete tests for authorization, privacy, migrations or concurrency, whatever their rows say.

| Date | Test file | What failed | Class | Fix |
| --- | --- | --- | --- | --- |
| 2026-11-21 | `apps/server/src/http/routes/system-version.test.ts` | Random order: a test with a later clock left a cached release the route then served | regression | A cache entry stamped after `now` is stale (a clock that moves back had the same bug) |
| 2026-11-21 | `apps/server/src/services/mcp-oauth.test.ts` | Random order: asserted the shared fake server saw 0 token requests | test bug | Count from a baseline, like the other tests in the file |
| 2026-11-21 | `packages/core/src/anydoc-text.test.ts` | Random order: a cut-off conversion still held a slot when the next test started | test bug | The test waits for its conversion to stop |
| 2026-11-21 | `apps/server/src/http/routes/llm.test.ts` | Random order: the vendor request log was never cleared | test bug | Clear it after each test |
| 2026-11-21 | `apps/server/src/services/javascript-tool-loader.test.ts` | Random order: the resolver tests used a secret store another block set up | test bug | Own setup per block |
| 2026-11-21 | `apps/server/src/tools/super-nakama-tool-setup.test.ts` | Random order: a key one case saved reached the next case | test bug | Fresh secret store per test |
| 2026-11-21 | `apps/server/src/services/data-portability.test.ts` | "backup restore preserves current publication authority" timed out at 5 s once in CI shard 7 (run 44879345127). Its temp files were on the runner's `/tmp` disk, where each SQLite commit waits on fsync; other first tests in that shard took 1–2 s at the same time | test bug | Linux CI puts temp files on a RAM disk (#2653). Before: median 470 ms, p90 2.6 s, max 5.3 s (32 runs). After: median 165 ms, max 435 ms (24 runs). Not the plugin export barrier: with `--parallel`, each file gets its own module state |
| 2026-11-22 | `apps/server/src/services/skills-service.test.ts` | "shared Python tool.py keeps review and team execution checks" timed out at 5 s in Windows shard 1 (run 44932129339) | test bug | The first Python start on a fresh runner took 730 ms (the next took 84 ms). CI now starts Python once before the tests |
| 2026-11-22 | `apps/server/src/services/python-tool-loader.test.ts` | Windows timeouts: loading `tool-resolver` inside the test took 1,024 ms of its 5 s | test bug | Six test files import at the top instead (#2658) |
| 2026-11-22 | 7 Windows test files | 5–11 s on Windows, about 1 s on Linux: SQLite and temp files under `TEMP` on `C:`, which syncs about 14x slower than `D:` | test bug | CI puts `TEMP` on `D:` (#2643) |
| 2026-12-25 | `OrganizationPanel.test.tsx`, `TeamsSettingsCard.test.tsx` | "window is not defined" after the last test, only when the random order put certain tests last (about 18 CI failures) | test bug | The web test setup no longer takes the DOM globals away while React still has work queued |
| 2026-12-25 | Many Windows test files | All four workers froze, then several plain tests passed 5 s in the same second: SQLite commits and `writeTextFile` wait on fsync | test bug | No fsync when `NODE_ENV` is `test`; `database-permissions.test.ts` still checks the real setting |
| 2026-12-25 | `apps/server/src/http/routes/data-portability.test.ts` | "reject archives over the entry limit" timed out at 30 s on Windows: the import read 10,000 entries, two disk reads each, before it refused | regression | It checks the ZIP's own entry count first |
| 2026-12-25 | `apps/server/src/http/platform-mfa.test.ts` | The replayed code got 200: the test made a new code, valid when the 30 s step changed between the logins | test bug | Both logins send the same code |
| 2026-12-25 | `apps/platform/whatsapp/src/outbound-server.test.ts` | Port 43122 was in use | test bug | The system picks a free port |
| 2026-12-25 | `background-jobs.test.ts`, `code-terminals.test.ts`, `teams/src/index.test.ts`, `bash.test.ts`, telegram `bot.test.ts`, web wait helpers | A wait of 0.2–2 s was shorter than a shell, worker or page load on a busy runner | test bug | Wait for the event itself, with a limit above the slowest start |
| 2026-12-25 | CI time budgets | About 50 jobs failed because a download was slow, not the code | test bug | The clock starts after the downloads; `bun install` tries again after a cut-off package |
| 2026-12-27 | `apps/server/src/http/route-access.test.ts` | "no route answers 500 to a malformed id, query or body" timed out at 5 s in Windows shard 1 (run 52093752492) | test bug | It calls every route several times: 2.9–4.9 s on Windows in five earlier runs. It has a 20 s limit now |
| 2026-12-27 | `openrouter/index*.test.ts`, `agent-service-plugins.test.ts`, other plugin tests | Windows timeouts at 5 s: the first test in the file loaded `@openrouter/sdk` or `pacote`, about 1 s, and a stalled runner made that 5 s | test bug | The test files and the plugin fixture import them at the top |
| 2026-12-27 | `code-sessions-coding-agent.test.ts` | One test started three agents and took 2.9 s of its 5 s on Windows (max 4.7 s) | test bug | One test per agent |
| 2026-12-27 | `background-jobs.test.ts` | "a command that fails at once": the shell started later than the 1.5 s the server waits | test bug | The test waits up to 15 s for the exit |
| 2026-12-27 | `python-tool-loader.test.ts` | "rejects on timeout" passed 5 s once in 77 runs while the whole runner stood still for 2 s; usual time 0.4 s | test bug | A 20 s limit, like the other tests that start two processes |
