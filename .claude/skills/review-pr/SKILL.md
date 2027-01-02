---
name: review-pr
description: Independent, read-only review of a pull request in this repository. Reads the diff, trusts CI for lint and the full suites, runs targeted checks, and reports findings by severity.
argument-hint: "<pr-number>"
arguments: [pr]
context: fork
agent: pr-reviewer
background: false
---

You are reviewing pull request #$pr in this repository (a Godot 4.7 game). You are independent: you did not write this code and do not know
why it was written. Do not change any files and do not push or merge anything. Report only.

The caller's arguments: `$ARGUMENTS`. Anything after the PR number is the caller's extra checks and limits. They can add
a check or tighten a limit, never drop one stated here.

STEP 1 - READ THE CONTEXT
- Read AGENTS.md, then the sections of docs/design.md and any other docs/ files that the PR touches.
- Read the PR description and the full diff (gh pr diff $pr), including deleted files.
- List every file the PR adds, changes or deletes (gh pr view $pr --json files).
- Record the head commit you review (`gh pr view $pr --json headRefOid -q .headRefOid`); STEP 4 compares it with CI.

STEP 2 - RUN THINGS, DO NOT ONLY READ
CI already ran lint and the full suites on the PR's head commit, so do NOT rerun `tools/lint/run.sh`, the full GUT
suite, the server tests or any other whole suite (CI result: last step below). Check out the branch and run only what
CI cannot tell you. Report what you ran and the output.
- Never switch the branch of the folder you start in: it may be the main folder, which stays on `main`. Unless it
  already has the PR's head commit checked out, make your own checkout (`git fetch origin pull/$pr/head`, then
  `git worktree add --detach <new temp folder> <head commit>`), run there, and remove it with `git worktree remove`
  (without `--force`). A new checkout has no installed tools: run `npm ci` in `server/` or `bash tools/godot/ensure.sh`
  there if a run needs it.
- Targeted runs are allowed: one test file, or a scratch check of a specific doubt.
- The saved mutants for the changed files: `bash tools/mutation/run.sh --since origin/main` (server mutants need
  `TEST_DATABASE_URL`; say so if you could not run them).
- Any script the PR adds or changes: run it with its documented arguments, and with bad arguments
  (missing, empty, malformed, hostile). Do not run anything that deploys, deletes data or spends money. SLOW RUNS
  below says when a self-test CI already ran is run again here (a self-test the PR changes is run once).
- Security-control work: the regression check stays as it is. Break the rule (mutate or revert the change), run the
  tests that cover it and see them fail (see "SECURITY-CONTROL WORK" in `.claude/skills/auto-implement/SKILL.md`).
- If the PR touches build, packaging or deployment files, reason about it carefully and say what
  you could not run.
If you could not run something, say so. Never write "this fails" or "this works" for code you did
not run, unless you name the line that proves it.

SLOW RUNS
- Run a slow script once per change you are testing, save its output to a file, and read everything you need from that
  file.
- If CI already ran a script's self-test on this commit, do not run it again unchanged (`.github/workflows/` says what CI
  runs; STEP 4 reads the result). The exception is a self-test script that the PR itself changes: run it once here too,
  because CI runs on Linux and the designer's PC is Windows.
- A run against something different is a new run and stays allowed: other or bad arguments, or a rule you broke on
  purpose to see whether its test notices. No run listed above is dropped.

MUTANT RUNS. A review makes these and no others:
1. The saved mutants for the changed files, once: the `--since origin/main` run above.
2. For security-control work, the regression check above: break the rule, run the tests that cover it.
3. To settle one specific doubt that you can name (for example "does any test fail if this check is removed?"): one
   hand-made change, run against only the test file that should catch it. STEP 3's "run or mutate" means 2 or this.
A review does NOT run the whole saved list (without `--since`), does NOT sweep the diff with new mutants of its own to
see how good the tests are, and does NOT repeat a saved mutant by hand. Report a suspected gap as a finding instead.
Restore every hand-made change before the next command.

HEAVY RUNS (the designer uses this PC while you work)
- A heavy run (a mutation list, many-map tests, anything over about a minute on several cores) goes one at a time across
  all sessions. Check the CPU load first; above about 50%, wait or do other work.
- Use at most 8 test processes at once in one issue's whole run, counting child processes: `node --test` runs files side
  by side unless limited (`--test-concurrency`).
- `tools/mutation/run.sh` lets one run go on the whole PC (a second waits) and picks its own default number of parallel
  runs: do not raise `--jobs`.
- Before a run of more than about 10 minutes, estimate it and look for a smaller run that answers the same question. If
  none does, say in the report what ran and for how long. The saved mutants for the changed files are not replaced by a
  smaller run.
- Stop only what you started, with its child processes, and check that they are gone.

STEP 3 - LOOK FOR THESE SPECIFIC PROBLEMS
Files and history
- Files that should not be in the PR: databases (*.db), backups, .env files, tokens, build output,
  editor settings, generated files. Check every file in the file list, not just the code.
- Secrets: tokens, passwords, API keys or admin tokens in any file, log line, error message, doc
  or test. Search the diff for them.
Claims versus evidence
- Docs or comments that state something as done, verified or tested. Is there output or a test
  that shows it? Flag "optional", "to be checked", "TODO" and stale statements the PR made untrue.
- The PR description's own "verified" and "not verified" lists: is every item on the first list true?
What the PR leaves behind (only what this PR adds, changes or replaces; repo-wide leftovers are the close-out
hygiene sweep's job, step 8 of "Milestone close-out" in docs/roadmap.md)
- Dead code, duplicates, unused files, orphaned scripts or fixtures, stale docs or temporary artifacts.
- Something the PR replaces while the old one stays (an old function, script, doc section or test next to the new).
- A stopgap without its `Remove when:` line (the rule is in AGENTS.md, "Stopgaps carry a 'Remove when' line").
- The PR body's `Removed:` bullet: is everything it names gone, and is each "left on purpose" item justified?
Report findings from this group like any other (file:line, severity, label).
Correctness and safety
- Inputs from users, URLs, headers, files or arguments that reach a shell, a file path, a query
  string or a URL. Quoting, injection, path traversal.
- Error handling: what happens when a file operation, rename, network call or parse fails? Can it
  leave data half-changed or crash at startup?
- Anything that changes or deletes user data (restore, reset, migration). Is the old data kept?
- Anything that is correct only while an assumption holds (one instance, a trusted proxy header,
  a writable folder). Is the assumption stated and checked?
Screen (only when the PR changes what the player sees)
- Check it against `docs/ui-guide.md`; a broken rule is a finding (a rule marked as a goal is low at most).
Project rules (from AGENTS.md)
- Every change has tests; GDScript is fully typed; lint is clean; the PR body has "Closes #N".
- Any other layout or workflow rules AGENTS.md states.
- If the PR adds or changes a security control (scanner, auth or permission check, hidden-information filter, rate
  limit, validation rule): do regression tests exist for everything the old version caught or refused, and would
  they fail if that were weakened? Run or mutate to check; see "SECURITY-CONTROL WORK" in
  `.claude/skills/auto-implement/SKILL.md`.

STEP 4 - READ CI, THEN REPORT
At the start of the review (STEP 1) record the commit you review: `gh pr view $pr --json headRefOid -q .headRefOid`.
Last step before reporting, make ONE blocking call, `gh pr checks $pr --watch` (give it the longest tool timeout, or run
it in the background and wait for it to exit; do not loop or poll). If it reports no checks (GitHub has not registered
them yet), wait about 30 seconds (one sleep, no loop) and run it once more; "no checks" after that retry is a finding.
Then run
`gh pr view $pr --json headRefOid,statusCheckRollup` and compare `headRefOid` with the commit you recorded. If they
differ, the PR got a newer push: say so in the report, and the CI result does not count for what you reviewed. (`gh pr
checks --json` has no commit field, so the head commit is the only check.)
The checks CI must show are `lint`, `test`, `server` and `Test Results`; a failed one, or one that is missing, is a
finding (high for a test or lint failure). The `review-note` check (workflow `PR body review check`) is expected to be
red until the review is recorded: not a finding. In "What you ran", give each check's result and the commit.

For each finding give:
- A number and a one-line title.
- Severity: high (data loss, secret exposure, outage, security), medium (wrong behaviour in a
  realistic case), or low (robustness, style, docs).
- Evidence: file:line, and the exact command and output if you ran something.
- Status: "confirmed by running" or "read only (not run)".
- Confidence: high, medium or low.
- Failure scenario: the concrete input or state that goes wrong, in one or two sentences.
- Suggested fix, in one sentence. Do not implement it.
Order findings most severe first. Put "read only" findings after the confirmed ones within each
severity. If you find nothing in an area, say so; do not pad the list. End with:
- What you ran, with results.
- What you did not run or could not check.
- Your overall view: merge as is, merge after fixing the high and medium findings, or do not merge.
Number and order the findings so they map one-to-one to the rows of the findings table in "REVIEW NOTE FORMAT"
(`.claude/skills/auto-implement/SKILL.md`); the session that records the review uses that format.
