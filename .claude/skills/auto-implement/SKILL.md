---
name: auto-implement
description: Implement one or more GitHub issues from the master chat - for each, start one detached orchestrator session that runs the implementer and the reviews as its subagents. Several issues run as a serial queue. Manual use only.
argument-hint: "<issue-number>..."
arguments: [issue]
disable-model-invocation: true
---

This skill runs issues from the designer's master chat. Nobody who follows it writes the feature in the chat that reads
this: it starts sessions or subagents and checks their results. Read AGENTS.md first. Its workflow rules apply to every
session and subagent. The designer's manual process still works.

Every issue runs the same way: one detached orchestrator session per issue. A `security-sensitive` issue gets a second
review in it.

Which parts to read:
- Master chat: SHARED RULES, STARTING, then "Master chat: start and step back" and "The queue file". You were invoked for
  issue #$issue (all numbers typed: `$ARGUMENTS`).
- Orchestrator (you read this as a file; do not invoke the skill): SHARED RULES and ORCHESTRATOR SESSION. `<N>` is your
  issue.

# SHARED RULES

SESSION MODELS. The model of every session and subagent comes from this table, one row per role. To change a role's
model, edit its row and nothing else; the text below only points here and never names a model.

| Role | Model |
|------|-------|
| orchestrator | `sonnet` |
| implementer | `sonnet` |
| security review | `opus` |

- A family name, on `start_session`: pass the newest id of that family, from the models the app offers this chat, as
  `model`. Do not try the bare family name there: the app has refused one (`set_session_model`, 2026-12-22: "Unknown
  model"). If you cannot tell which is newest, ask the designer. Rows never name a version (designer decision,
  2026-12-22: always the latest).
- A family name, on the Agent tool (every subagent): pass the family name as `model`.
- `inherit`: pass no `model`.
- On `start_session`, a row cannot go above the starting chat's own model: a stronger model is ignored and the session
  inherits. On the Agent tool a subagent has run on a stronger family than its orchestrator (#415).
- The `security review` row covers the security review and its finding check. It is never `inherit` or the
  orchestrator's cheaper family.
- The code review (`/review-pr`) runs its forked `pr-reviewer` on the model set in `.claude/agents/pr-reviewer.md`. To
  change the reviewer's model, edit that file.
- Current choice (designer decisions): orchestrators and implementers are on the cheaper family; the forked reviewer
  stays on the family pinned in its file; the security review is on the row above.

FRESHNESS CHECK. Every session reads the project's skills from the main folder (the repository's primary checkout), not
from its own worktree, so a stale main folder means stale skills for every session. Run this check at the start of every
run, again before every `start_session` call, every subagent or review start and every `GO`:
`bash tools/git/main_folder_check.sh`. It fetches `origin`, finds the primary checkout itself (the first entry of
`git worktree list`), and prints one line starting with the status; it never switches, stashes, discards or merges.
- `up-to-date` (exit 0): carry on.
- `behind` (exit 10): the folder is on `main`, clean, and only behind `origin/main`. Fast-forward it with the command
  the line gives (`git -C <folder> merge --ff-only origin/main`), say so in one line, and carry on. If that merge
  fails, stop and ask the designer, quoting its output; do not retry another way.
- `off-main`, `dirty`, `diverged`, `cannot-fetch` or `error` (any other exit): stop and ask the designer, quoting the
  line. Never switch branches, stash, discard or reset the folder yourself. Untracked files such as `.vscode/` do not
  count as dirty.

QUESTIONS TO THE DESIGNER (designer's rules, 2026-12-23)
- Decisions belong to the designer. Never answer a design question yourself. A purely mechanical question (a command, a
  path) you may answer, and you must say that you did.
- One item at a time, each as its own question; wait for the answer before the next. Say "2 of 5" when there are
  several. Never bundle items and never offer "accept all".
- First show the item's full original text in a normal message, word for word: for a finding, what is wrong, where, what
  happens if it is left and the suggested fix. A short plain summary may come with it, never instead of it. Then ask
  about that item alone with `AskUserQuestion`. The dialog may hide the message, so its question text must also carry
  the essentials.
- Options for a finding: "Fix in this PR", "Defer", "Drop". For a design question: its real choices. Mark one as
  recommended and say why. The designer can always answer in their own words.
- Plain fixes that need no decision are not asked about. They go to the implementer with the rest of the fix round.
- Post each design question and its answer as a comment on the issue (nothing private).
- If the designer wants more detail, pass their question word for word to whoever raised the item and paste the whole
  answer. If that one cannot be resumed, say so.
- The designer is often on a phone: plain language, short messages, but questions in full.

HEAVY RUNS (the designer uses this PC while you work). Put these rules in every implementer and reviewer
brief.
- A heavy run is a mutation list, the many-map tests, a full suite, or anything over about a minute on several cores.
  Heavy runs go one at a time across all sessions. Check the CPU load first (Windows: `powershell -NoProfile -Command
  "(Get-CimInstance Win32_Processor | Measure-Object LoadPercentage -Average).Average"`); above about 50%, wait or do
  other work.
- At most 8 test processes at once in one issue's whole run (orchestrator, implementer and reviewers together), counting
  child processes and what a script starts itself: 5 copies that each run 5 test files are 25, not 5. `node --test`
  runs files side by side unless limited (`--test-concurrency`).
- The saved mutants: `tools/mutation/run.sh` already lets only one run go on the whole PC (a second waits for it and says
  so) and picks its own default number of parallel runs. Do not raise `--jobs`.
- No full server suite locally when CI is about to run the same thing: run the test files the change touches.
- Before a run of more than about 10 minutes, estimate it and look for a smaller one that answers the same question. If
  none does, tell the designer in one line what runs and for how long.
- Stop only what you started. When you stop a run, stop its child processes too, and check that they are gone.
- Before calling a CI run hung, look at how long the last runs on `main` took
  (`gh run list --branch main --workflow ci.yml`). Never cancel a run that is not clearly longer than that.

IMPLEMENTER BRIEF (step 2 of "The run" adds lines to it)
- First run `git fetch origin` and create a `feature/...` branch from `origin/main`: the worktree may be older.
- Then read AGENTS.md, then the sections of docs/design.md and docs/architecture.md the issue names.
- Implement issue #<N>: do the Must items and stop. No Should items, nothing out of scope. Do not guess at open design
  questions.
- For work on what the player sees, read `docs/ui-guide.md` (layout and behaviour) and `docs/style.md` (look).
- Add tests with the change, run lint and the targeted tests, and open a PR whose body contains `Closes #<N>`.
- Do only this issue's items. If you notice a worthwhile extra, do not add it to the PR: open or extend the task's
  `-S` issue as AGENTS.md describes ("Musts and Shoulds are separate issues") and mention it in the PR body.
- Write the PR body in the style of "REVIEW NOTE FORMAT" below: "What changed" (with a `Design:` bullet) and
  "Not verified" as short one-line bullets, no long paragraphs or nested parentheses.
- Remove what the PR replaces. "What changed" has a `Removed:` bullet naming what was removed and anything left
  behind on purpose with why (`Removed: nothing replaced.` when that is so).
- Apply the design-fork rule under "DESIGN FORKS" below.
- Any stopgap, workaround or shim the PR adds gets a `Remove when: <condition> (#issue if one exists)` line next to it
  in the code or docs, and the PR's `Design:` bullet names it with that line. The condition is required; the issue
  only when removal needs real work. Do not remove existing ones unless the issue says so.
- The HEAVY RUNS rules above. Server tests need a Postgres: if the usual port is taken, start a throwaway Docker
  container on a free port and remove only that one.
- Do not merge, do not enable auto-merge, and do not review your own PR (do not run `/review-pr` or
  `/security-review` on it).
- If you are blocked or need a decision, end with a message that begins `QUESTION:` and stands on its own: context,
  every option with its consequences, your recommendation and why. Do nothing else until answered.

DESIGN FORKS
This applies to every issue, and is lighter than the security-control note below. Before building, the implementer
ends its turn with `QUESTION:` (the question and the options it sees) when it faces a design fork that is hard to
reverse or that affects other tasks. That means one of:
- a new data model or API shape (a new table, route or message format) with no existing pattern in the repo to follow;
- concurrency or delivery semantics (at-most-once or at-least-once, locking, ordering);
- adopting a new dependency, library, plugin or external service;
- a choice that another issue named in the issue body or docs/roadmap.md will depend on.
Anything else it simply builds, except on the screen: where something goes and how it looks is decided by the mock-up
step ("Screen changes"). If the chosen mock-up cannot be built as drawn, that is a `QUESTION:` too. So is having to place
something new, or move something, when your brief has no mock-up.
The orchestrator asks the designer; nobody else answers it.
Whether or not a question was needed, the PR body's "What changed" has a one-line `Design:` bullet with the choice and
why. Example (PR 136, push dispatcher): "Design: stays at-most-once. At-least-once (delete after send) would risk
duplicate pushes after a crash, so it was not chosen."
A PR that adds a stopgap says so in the same bullet: "Design: hand-written scan for now. Remove when: a pinned scanner
covers the APK too (#NNN, if one exists)." The review checks that the code or docs carry the same line.
Relation to security-control work: that section's approach note is heavier (about ten lines, always a stop) and only
for `security-sensitive` control changes. A security-control issue gets the approach note, and a design fork inside it
is covered by the note's question. Any other issue gets only this rule.

REVIEW NOTE FORMAT
The notes must be readable at a glance. The PR body holds a short block per review; the depth goes in a PR comment.
Rules for the body block: a one-line verdict, a one-line outcome summary, then a findings table, then three
one-line items. No paragraphs, no nested parentheses, no long lists, no inline commit hashes except the reviewed
commit in the heading and short commits in Outcome cells. The "Ran" and "Checked and sound" lines are one line
each, about 150 characters. One short plain sentence per table cell. Columns: `#`, `Severity` (high, medium, low),
`Handling`, `Where` (file:line), `What` and `Outcome`.
- Handling is one of `Open`, `Fixed`, `Deferred`, `Dropped`. An `Open` row means the review is not finished.
- Reviewers write `Open` for every row and leave Outcome empty. Their label "fix in this PR" or "candidate review
  item" goes at the end of the What cell. The implementer and the orchestrator update Handling and Outcome as findings
  are sorted.
- Outcome for Fixed: what changed, plus the short commit. For Deferred: the issue number (for example "tracked as
  #126") and why it was not fixed here. For Dropped: the reason. A row deferred or dropped by the designer's
  decision ends with "(designer)".
- The summary line under the verdict ("Outcome: ...") counts the rows and is kept current as rows change.
Write "No findings." instead of a table when there are none. Copy this template (a real example):

```markdown
### Code review (forked pr-reviewer subagent, at c08e93d)
**Verdict: merge after fixing 2 low findings.**
Outcome: 1 fixed, 1 deferred (#126), 1 open, 0 dropped.

| # | Severity | Handling | Where | What | Outcome |
|---|----------|----------|-------|------|---------|
| 1 | low | Fixed | server/test/push.test.ts:212 | The "exactly once" test comment claims more than it checks. Fix in this PR. | Comment corrected in 4f2a9c1. |
| 2 | low | Open | server/src/push/dispatcher.ts:88 | No test covers a notify arriving during a drain. Fix in this PR. | |
| 3 | low | Deferred | server/src/push/dispatcher.ts:140 | A database error loses the rest of a batch. Candidate review item. | Tracked as #126; out of scope here (designer). |

- **Ran:** `/review-pr` (forked pr-reviewer), lint, server tests (218) and the full GUT suite; all pass.
- **Not verified:** real FCM and device behaviour.
- **Checked and sound:** push goes to the recipient only; nothing fires at send time.

Full report: <link to the PR comment>
```

A review heading says how the review ran: `### Code review (forked pr-reviewer subagent, at <commit>)` and
`### Security review (security-review subagent, at <commit>)`. Public text (comments, PR bodies) uses
repository-relative paths only: no local paths, user names or emails.

Use the URL that `gh pr comment` prints for the "Full report" link. A remark the designer must act on (for example
"this PR does not fully close the issue") goes into a table row or the verdict line, not only the collapsed comment.

The security review uses the same block. The full report is posted with
`gh pr comment`: the same verdict and table, then one `<details><summary>#N title</summary>` section per finding
with the evidence, the failure scenario and the suggested fix, and the commands run with their output. Keep the
Handling and Outcome cells and the summary line in the body current as findings are settled. The
implementer's own PR body uses the same style: "What changed" and "Not verified" as short one-line bullets.

Example of the implementer's bullets:

```markdown
## What changed
- Migration 0007 adds `device_tokens` and `push_outbox`.
- `POST` and `DELETE /devices` are authenticated, rate limited and capped at 10 tokens.
- Design: a separate `push_outbox` table, so a send never holds the game lock.
- Removed: nothing replaced.

## Not verified
- Real FCM: the sender was tested only with a fake `fetch`.
- The on-device spike (tracked in #125).
```

A PR that replaces something names it in that bullet, for example (PR 158): "Removed: `godot_export` no longer writes
its log to the system temp folder; it is now in `build/android/tmp/`, a run deletes its own log and the next build
deletes one a hard kill left. Left on purpose: none."

MECHANICAL CHECK
`tools/review/check_pr_body.sh [--security-sensitive] [body file]` checks the PR body's `## Review` section: a review
block exists, no line that is only "Not yet reviewed" (the phrase quoted in a finding or sentence is fine), no `Open`
row, each "Outcome:" line matches its table, and a security review block exists when `--security-sensitive` is given.
It also fails where GitHub would break a table: a CR inside a line (CRLF endings are fine), a row split over two
lines, a blank line inside a table, or a row whose cell count differs from the header (write `\|` for a pipe in a cell).
It ignores any example block outside the `## Review` section. The `PR body review check` workflow runs it when the
body or labels change, so it is red while a review is in progress; that is intended. To re-check after a fix, edit the
body or push a commit; do not use "Re-run" on a finished job, because a re-run reuses the old event payload (the old
body and labels) and can stay red or green wrongly. It is a safety net: reading the block yourself is still
required.

SECURITY-CONTROL WORK
This applies only when the issue has the `security-sensitive` label AND its work adds or changes a security control:
a scanner or detector, an auth or permission check, a hidden-information filter, a rate limit or a validation rule.
A plain feature, a test-only change or a docs change is not security-control work, even if the issue is labelled.
The master chat decides in step 1B from the issue's label and Musts, and states it in the confirmation card
("security-control work: yes, because it widens a secrets scanner" or "no"). When unsure it says yes and lets the
designer correct it. The orchestrator's brief carries the confirmed answer. When it is yes, the implementer's brief
adds points 1 and 2, and both reviews get point 3:
1. APPROACH NOTE FIRST. Before writing any code the implementer writes a note of about ten lines and ends its turn
   with `QUESTION:` followed by the note. It states: (a) the approach in one sentence, and whether an existing,
   pinned tool could do the job instead of new code; (b) the exact rules it will add or change, and every
   exemption; (c) what must still be caught or refused that the old version caught or refused; (d) what it
   deliberately does not cover. The orchestrator asks the designer, and the implementer builds only after an
   answer. A made-up example (`check_keys.sh` and `keyscan` do not exist; it judges no real tool):
   `Approach: extend check_keys.sh; keyscan (pinned) was considered and rejected because it cannot read zip files.`
   `Adds: flag any "*.jks" or "*.keystore" path; exempt tests/fixtures/ (fake keys only).`
   `Still caught: the old password-assignment pattern and the existing `*.jks` / `*.p12` path check.`
   `Not covered: secrets in git history; base64-encoded keys.`
2. NEVER WEAKEN. Everything the old version flagged or refused must still be flagged or refused. The implementer
   first writes those old cases as regression tests, which must pass against both the old and the new code, and
   only then the new cases, which must fail against the old code (shown by mutation: revert the change, run, see
   them fail). The PR body's "Not verified" bullets state anything these tests do not cover.
3. REVIEW BRIEFS. The code review and the security review briefs both say: check that regression cases for the old
   behaviour exist and would fail if the old behaviour were weakened.
4. SECURITY REVIEW SCOPE. The security review brief says (for every security review): label findings inside the
   issue's scope, and regressions of the old behaviour, "fix in this PR". Bypasses or gaps that pre-date the PR or lie
   outside the issue go into a few grouped "candidate review item" rows (one row per theme), not one medium row each,
   so the table stays readable.
   A grouped row lists its files in Where and takes the highest severity of its members; a high-severity finding is
   never grouped. The full report (the PR comment) still lists every member.
Before saying "ready for merge" the orchestrator checks for such work that the approach note was answered by the
designer and that the PR's tests include the regression cases.

# STARTING (master chat)

STEP 1 - CHECK THE ISSUE IS STARTABLE
If `auto-implement-queue.md` (see "The queue file") lists an unfinished issue, first do the resume step
there and ask the designer whether to continue that queue or replace it. `/auto-implement` with no number only resumes.
Run the FRESHNESS CHECK. Then run `gh issue view $issue --json number,title,state,labels,body` and
`gh pr list --state all --search "Closes #$issue"`.
Refuse, and tell the designer why in one or two lines, if any of these hold:
- the issue is closed, or has the `tracking` label;
- the issue is an `-S` (Should), `-RI` (review item) or Later item, or has the `should` or `review-item` label (only
  the designer may start those, so ask first);
- a PR for it is already open or merged;
- the issue has a line `Depends on #A, #B` (the convention for dependencies) and any of those issues is not closed
  by a merged PR. If the issue has no such line, fall back to the tracking issue (#20 for Milestone 1) and ask the
  designer whether an earlier task it relies on is unmerged, rather than guessing;
- its body has an open design question (docs/design.md section 7) that is not answered.
Also read the issue's comments: if a run is already in progress, report where it stands and ask the designer whether to
continue it instead of starting a second one.
With more than one number, apply step 1 to each and refuse the whole queue if any number fails it. A
`security-sensitive` issue runs like any other, also in a queue. A "Depends on" an issue earlier in the queue does not
fail it. A Should or review item does not fail it either; mark it on the card.

STEP 1B - CONFIRM WITH THE DESIGNER
A mistyped issue number would start a whole implementation of the wrong task, so never start from the number alone.
If step 1 refused the issue, say why and stop: do not ask. Otherwise, before starting any session or posting any
comment, show the designer: the issue number and title, its labels, its GitHub milestone, a one-line summary of the
Musts, how many implementers it gets (see "One implementer or two" below), and what you are about to start. For a `security-sensitive` issue also give a one-line judgment of
whether it is security-control work (see "SECURITY-CONTROL WORK"), so the designer can see it and correct it.
For a queue, ask once for all: each issue as above, in order, plus your judgment of which issues share files or build on
each other (so each waits for the previous one to be "ready" or "merged"). The card says that a yes approves starting
any marked item, and that the designer can stop the queue, or remove or add an issue, at any time.
Ask for confirmation with `AskUserQuestion`, with the options "Yes, start" and "No, cancel". Only a clear yes continues.
Anything else (no, a different number, no answer) cancels: say that nothing was started and stop.

One implementer or two (designer's rule, 2026-12-30). An issue gets a server implementer and then a fresh client
implementer when its Musts need both a server change to the database or messages and a new or reworked screen or client
command. Every other issue gets one implementer. Decide it here, before the run starts, from the issue; do not guess
about size. The card says "implementers: one" or "implementers: server, then client".

# ORCHESTRATOR SESSION (every issue)

## Master chat: start and step back
On the yes, in that same turn (the app only allows `start_session` on a turn the designer typed), for each issue:
1. Run the FRESHNESS CHECK.
2. Call `mcp__ccd_session__start_session` (load it with ToolSearch first if needed): initiation `user_asked`, context
   `fresh`, `use_worktree` false, name `orch-<N>`, title `#<N> | PR - | orchestrate | <short issue title>`, `model` per
   the orchestrator row of SESSION MODELS. Before the call write a bold title line and one sentence.
3. Detach it with `mcp__ccd_session_mgmt__detach_session`, so it is a session of its own that does not report here.

The brief says: the issue number; "the designer confirmed this issue on <date> and asked for this setup: you run the
implementer and the reviewers as your subagents (Agent and Skill tools)"; for a `security-sensitive` issue,
"security-control work: yes/no" as the designer confirmed it; "implementers: one" or "implementers: server, then
client" as the card said; "before you read any project file, run
`bash tools/git/main_folder_check.sh`: on `behind`, run the `git -C <folder> merge --ff-only origin/main` it gives; on
anything else but `up-to-date`, stop and ask the designer"; "then read AGENTS.md and
`.claude/skills/auto-implement/SKILL.md` as a file (do not invoke it) and follow SHARED RULES and ORCHESTRATOR
SESSION"; and either "start now" or the parked opening "Reply `WAITING` and end your turn. Do nothing (no reads, no
commands) until a message starting with `GO`."

Record every orchestrator's id in the queue file (also for a single issue), then tell the designer which chat to use for
each issue. You relay nothing after that: no questions, no findings and no `GO`. A start the app refuses is reported in
one line.

With several numbers (a queue of any length, one issue after another, not in parallel): all are started on the yes. The
first has nothing to wait for, so it starts now; every other one starts parked. Add one waiting line in the queue file
for each parked one. An issue added later goes through steps 1 and 1B and is started on that message, parked
behind the last one; if what it would wait for has already happened, start it now with no line. For a removed issue,
tell the designer its parked chat gets no `GO`, delete its line, and point the line that waited for it at the one before
it; if that condition already holds, ask the designer to type `GO` in that chat.

## The run
You organize; you never write the change yourself. Nobody relays for you: talk to the designer in your own chat.
A parked orchestrator that gets `GO` first checks with `gh` that the state it waited for holds, then rechecks its "Depends
on" lines and file overlap against every unmerged PR. In a queue at most two issues are live (one building or in review,
one waiting for the designer's merge): if starting would make a third, wait as under "Passing the baton".

1. Questions first: before any subagent writes code, read the issue for "Ask first" or open choices and ask the designer
   those at once, while they are still at the screen. If a question needs figures, the implementer gets those first and
   asks before building the rest. Other questions are asked when you reach them. While a question is open, work that
   does not depend on the answer goes on. If the issue changes the screen, do "Screen changes" below before step 2.
2. Run the FRESHNESS CHECK. Start the implementer: Agent, `implementer` (`.claude/agents/implementer.md`, which has
   only the tools the job needs), `isolation: worktree`, `model` per the implementer row of SESSION MODELS. If the Agent
   tool does not offer `implementer`, stop and tell the designer; never use another agent instead. If it runs in the background, end your turn and wait for its
   notification; never poll. Never call `start_session`. Its brief is the IMPLEMENTER BRIEF plus:
   - As your first action in your worktree, create an untracked file `KEEP-WORKTREE` in its root, keep it until the run
     ends and never commit it. Stage files by name, never with `git add -A` or `git add .`. If your worktree folder is
     gone, end with `QUESTION:` saying so; do not work in a temporary folder instead.
   - Commit and push early and often, so that a restart loses little.
   - For security-control work, points 1 and 2 of "SECURITY-CONTROL WORK".
   - Do not wait for CI: as soon as the PR is open and your targeted tests and lint pass, end with `DONE:`, the PR link,
     the CI run you did not wait for, and anything left undone or unverified.

   With "implementers: server, then client", this first one does the server part only: see "Server, then client" below.

   WHERE IT WORKS. The implementer works in its own worktree, which `isolation: worktree` makes under
   `.claude/worktrees/` in the main folder. Nobody removes that worktree while the run needs it, which is until the PR
   is merged: not you, not a reviewer, not a cleanup. The Agent tool itself removes an isolation worktree that has no
   changes when its agent ends, for example after a turn that only asked the approach note (likely why one vanished on
   #415); `KEEP-WORKTREE` is there to prevent that.
   Remove when: the Agent tool keeps the isolation worktree of an agent that can still be resumed.
3. It ends with `QUESTION:` or `DONE:`. A question goes to the designer (QUESTIONS above); send the answer, in their
   words, to the same implementer with `SendMessage`.
4. On `DONE:`, check it yourself: `gh pr view` for the body (it must contain `Closes #<N>`; a report is not proof), and
   read the whole diff (`gh pr diff`) against the issue's Must and Out-of-scope lists. That is a sanity check, not the
   independent review.
5. Code review beside CI (with mock-ups, only once the designer approved the built screen, see "Screen changes"):
   without waiting for CI, invoke the `review-pr` skill with the Skill tool (skill `review-pr`).
   Its args are the PR number first, then the checks its prompt leaves out (the PR against issue #<N>'s Must / Should /
   Out-of-scope lists; only this issue's items; each finding labelled "fix in this PR" or "candidate review item"; for
   security-control work, point 3 of "SECURITY-CONTROL WORK"; for work on what the player sees, the PR against
   `docs/ui-guide.md`) and the HEAVY RUNS rules. It must run forked as
   `pr-reviewer`. If it is refused or its result does not say "forked execution", stop and tell the designer; never
   review by hand (they can type `/review-pr <pr>` in your chat, which counts).
   Record the review, because the reviewer cannot write: the full report as a PR comment (`gh pr comment`), then the
   short block in the PR body (`gh pr edit`, changing only the `## Review` section), in the format under "REVIEW NOTE
   FORMAT", with the heading `### Code review (forked pr-reviewer subagent, at <commit>)`. Never change its findings or
   severities. The `Ran:` line starts with "`/review-pr` (forked pr-reviewer)".
6. Security review, for a `security-sensitive` issue only: run it as under "Security review" after the code review, so
   their test runs never add up.
7. Wait for both reviews (one for an issue that is not `security-sensitive`), then sort every finding: fix in this PR, or
   candidate review item (out of scope, needs a design decision, or low value to fix now). Ask the designer about every
   finding you would defer or drop, every doubted one, and about anything you disagree with, one at a time.
   A fix round is pushed once, because every push waits for CI. Collect every finding to fix, the designer's answers and
   any CI failure you already know of first. Then send them all to the same implementer with `SendMessage`, in one
   message (in a split run the client implementer gets the whole round, server findings too); if it is gone, start a new one on the same branch (see "Replacing a lost implementer" under "Limits, progress
   and resuming") and say so. Tell it to make every fix first and then push once. A failed CI run may still need another
   push: a red CI goes to it too. After its fixes it runs `gh pr checks <pr> --watch` once (one blocking call, with the
   longest tool timeout or in the background; if it reports no checks,
   wait about 30 seconds with one sleep and run it once more) and reports the result with the commit. A red
   `review-note` check is expected until the review is recorded: tell it so. It sets the `Fixed` rows (what changed plus
   the short commit) and the summary line. You set the `Deferred` and `Dropped` rows, with the issue number or reason,
   marked "(designer)" when they decided. For each deferred one, create the review-item issue as AGENTS.md describes,
   give it the source issue's GitHub milestone, and link it in the PR body. Exception (AGENTS.md, "Use GitHub
   Milestones"): a bug or missing feature found in a Balance and tuning issue goes to a roadmap milestone instead.

## Screen changes
For an issue that changes the screen, ask the designer before starting whether it needs mock-ups, with your
recommendation. It does when something new appears on screen (button, panel, notice, map mark) or something moves or
works differently. It is skipped only when it stays in place and behaves the same: wording, spacing, colour, icon art.
With mock-ups, no implementer starts (a server one included) until the choice is recorded:
1. Screen questions: when the player needs this, what they do next, where they would look for it, and how much it should
   draw attention. Ask one at a time; skip what the issue already answers.
2. Mock-ups. Create `mockups/<N>/` next to the queue file first. You never draw: start a separate subagent (Agent, `implementer`, `isolation: worktree`, `model` per the
   implementer row of SESSION MODELS). Its brief, instead of the IMPLEMENTER BRIEF: the issue number and the answers;
   `git fetch origin`, then `git switch --detach origin/main`; read `docs/ui-guide.md` and `docs/style.md`; take a real
   phone-size picture of the game's screen and draw 2 or 3 mock-ups over it that look like the game (its theme, font and
   art), side by side in one image; save the pictures in `mockups/<N>/` (give the full path); change no tracked file and
   open no PR; the HEAVY RUNS rules. This brief and the implementer's both say: if writing there is refused, save the
   pictures untracked in your own worktree, create an untracked `KEEP-WORKTREE` there and report the path.
3. Show the image with `SendUserFile` (publish and commit nothing). The designer chooses one or asks for another try.
   Each further try is a fresh mock-up subagent with the same brief plus the earlier pictures' paths and the designer's
   words.
4. Before any code is written, record on the issue as a comment the choice, and what was dropped with the reason. Every
   implementer brief from then on has the choice and the mock-up's file path.
5. The designer's look: the implementer's brief also says to save real pictures of the built screen in the same folder,
   beside the chosen mock-up in one image, before `DONE:`. After step 4 of "The run", show it with `SendUserFile` and
   start no review (code or security) until the designer approves. Changes they ask for go to the same implementer
   first, then new pictures. If a fix round changes what they approved on screen, they get a new picture and approve it
   before "ready for merge".

New feedback from the designer about layout or behaviour: ask them whether it becomes a rule in `docs/ui-guide.md`. On a
yes, the implementer adds it in the same PR.

## Server, then client
Only for a run with "implementers: server, then client". The same branch and the same PR hold both parts, and the two
implementers never run at the same time.
- Add to the first one's brief, in place of the lines that have it open a PR and end with `DONE:`: "Do the server part
  only (database, server rules and messages, with their tests). Run lint and the targeted tests. Commit and push all of
  it, then free the branch in your worktree with `git switch --detach`. Open no PR, and end with a message that begins
  `HANDOVER:`." The handover holds: the branch and the pushed commit; what is built; the results of lint and the targeted
  tests; the message formats the client reads; what is left; every designer answer that still matters, in the designer's
  words, with any approved approach note; and the `Design:`, `Removed:` and `Not verified` bullets for the PR body.
- On `HANDOVER:`, free the branch as under "Handing a branch on", post the handover as a comment on the issue (nothing
  private), then run the FRESHNESS CHECK and start a fresh implementer as in step 2 of "The run". Its brief is the one
  under "Replacing a lost implementer", with: "Do the client part", the handover word for word, and "the PR you open
  covers both parts, and its body contains `Closes #<N>`". It may change the server where the client part needs it.
- With mock-ups ("Screen changes"), they come before the server implementer; the pictures of the built screen and the
  designer's look come after the client implementer's `DONE:`.
- Review fixes and red CI go to the client implementer. The server implementer is not resumed after its handover.
- A lost implementer is replaced for the same part: before the handover, the replacement does the server part and ends
  with `HANDOVER:`; after it, the replacement's brief carries the handover.

## Handing a branch on
Before another implementer takes over a branch (on `HANDOVER:`, or to replace one), free it. The new one is refused git
outside its own worktree, and git does not switch to a branch that another worktree has checked out. You are not
isolated, so you do this with `git -C <folder>`, where `<folder>` is the old implementer's worktree.
1. If the folder exists, on the branch or detached, run plain `git -C <folder> status`. Finish or abort a rebase it
   reports: that holds the branch although the list does not show it. Anything but the untracked `KEEP-WORKTREE` is
   unfinished work: commit it (files by name, never `KEEP-WORKTREE`) on the branch (switch to it first if detached) and
   push. Then `git -C <folder> switch --detach`. For a folder that is listed but gone, run `git worktree unlock <folder>`
   if it is locked, then `git worktree prune`.
2. Check that the branch is pushed: after `git fetch origin`, `<branch>` and `origin/<branch>` are the same commit (after
   a handover, the one it names); if not, `git -C <folder> push origin <branch>`. If the folder is gone, you cannot push
   (the hook refuses it from the main folder): tell the new implementer to push the branch first. Check too that
   `git worktree list` shows it nowhere.

## Security review
Run the FRESHNESS CHECK. Start the security reviewer: Agent, `general-purpose`, `isolation: worktree` (so it is separate
from the code review and switches nobody's branch), `model` per the security review row of SESSION MODELS. Its brief
gets the issue and PR numbers and the branch, and says:
- Start your report with the model you run on and the commit you reviewed.
- Run `git fetch origin`, then `git switch --detach origin/<branch>` in your own worktree (the implementer's worktree has
  the branch itself). Read AGENTS.md.
- Invoke the built-in `security-review` skill with the Skill tool (no args). It reviews the current checkout's diff
  against the default branch. It runs inline, not forked, so nothing but this brief stops you editing: change no code,
  push nothing and post nothing. Say in the report that the skill ran.
- If the Skill call is refused or the skill is not listed, end with `QUESTION:`, quoting the refusal. Never review by hand
  instead.
- The skill leaves out some kinds of finding on purpose (for example rate limits and denial of service, docs, and
  test-only files). Where the issue's Musts touch one of those, check it yourself and say so in the report.
- Also check what the PR leaves behind (the same check as the code review, for security code: an old check, route or
  filter still reachable next to its replacement, leftover test keys or tokens).
- Points 3 (for security-control work only) and 4 of "SECURITY-CONTROL WORK", quoted in full.
- The HEAVY RUNS rules.
- Return the verdict, the findings table and each finding's evidence, failure scenario and suggested fix, in the format
  under "REVIEW NOTE FORMAT".

If it ends with a refusal, or its report does not say the skill ran, stop the run and tell the designer; nobody reviews
by hand instead. If the report does not name the family of the security review row as its model, stop and tell the
designer too.

FINDING CHECK. The security reviewer cannot hand the skill's filter step to an independent agent, so a second one does it.
With no findings, skip this. Otherwise start a fresh Agent, `general-purpose`, `isolation: worktree`, `model` per the
security review row, with the PR number, the reviewed commit, every finding in full and the HEAVY RUNS rules. It checks
each finding against the code at that commit (`git switch --detach`) and answers "confirmed" or "doubted" with the
reason. It changes no code, pushes and posts nothing, and changes no severity.
Its answer starts with the model it runs on and the commit it checked. If the answer does not name the family of the
security review row as its model, stop and tell the designer, as for the security reviewer.
A doubted finding is never removed silently: it stays in the report and the table, its What cell and report section say
"Doubted by the finding check:" with the reason, and it goes to the designer in step 7.

RECORD IT as for the code review: the full report as a PR comment, then its own block in the `## Review` section with the
heading `### Security review (security-review subagent, at <commit>)`, keeping the code review's block. The `Ran:` line
starts with "`/security-review` (skill)" and says whether the finding check ran.

## Ready for merge
Read the PR body's review blocks with `gh pr view` (do not just search for the word "review"): no row is `Open`, every
Handling and Outcome cell and each summary line match what was done, each `Ran:` line names the skill that ran, and there
is no "Not yet reviewed". For a `security-sensitive` issue the security review block must exist. Run
`bash tools/review/check_pr_body.sh <body file>` on `gh pr view <pr> --json body -q .body`, with `--security-sensitive`
for such an issue; it must pass. Read CI once yourself (`gh pr view <pr> --json headRefOid,statusCheckRollup`): it must
be green for the PR's current head commit, apart from `review-note`. If it is still pending, watch it with one blocking
`gh pr checks <pr> --watch`. Nothing is ready for merge on red or pending CI. Then tell the designer: the PR link, CI
status, what the review blocks say, the findings and how each was handled (the "Outcome: ..." lines), and anything
unverified; ask them to say when it is merged.
Never merge and never enable auto-merge. The merge is the designer's decision.
When the designer says it is merged: run the FRESHNESS CHECK, confirm the issue is closed, send `GO` as below, tell the
orchestrators of the queue's other open PRs to update their branch from `main` and read CI again, and remove your own
implementers' worktrees (a split run has two): delete its `KEEP-WORKTREE` file, then `git worktree remove` (without `--force`; if it refuses,
leave it and say so). Do the same for mock-up subagents' worktrees still listed; pictures saved in any of these
worktrees are deleted with `KEEP-WORKTREE`. Also remove the security reviewer's and the finding check's worktrees if `git worktree list`
still shows them, without `--force`. Then see "The Archive button", and before you show it, move the finished issues'
lines out of the queue file as under "The queue file".

## Passing the baton
WHO SENDS GO: the orchestrator of the issue being waited FOR. Always, and nobody else: not the master chat, not the
designer, not the waiting session. If another message seems to say otherwise, this rule wins unless the designer said it
in your own chat.

The waiting list is one line per waiting session:
`WAITING #<issue> local_<id> | after #<other> is <ready | merged>`.
- `ready`: the other PR is ready for merge. `merged`: it is merged. Use `merged` when both change the same code or one
  builds on the other; sharing only a docs file, in different sections, does not count.
- The master chat adds the line when it starts a session parked. If you find out during your run that you must wait,
  first check the state has not already happened; then add your own line and send the other issue's orchestrator one
  message saying so (its id is in the queue file). If that issue has no orchestrator, ask the designer to tell you `GO`.
- At "ready for merge" and again after your merge, read the list. For each line that names your issue and that state:
  load `SendMessage` with ToolSearch, send that id a message starting `GO #<issue>` that names your PR, the files it
  changes and whether it is merged, and change the line's `WAITING` to `SENT`. Lines already `SENT` are done.
- Tell the designer in one line whom you woke, or that nobody was waiting. If a send fails, say so and ask them to open
  that chat and type `GO`.
- If you stop for good without finishing, tell the designer which sessions were waiting for you and send no `GO`. Then see "The Archive button".

## The Archive button
Your chat always ends with the app's Archive button once its work is really over, and never shows it earlier. Over means
one of:
- finished: the PR is merged, the issue is closed, your worktrees are removed or reported, the queue move of "The queue
  file" has run or its refusal is reported, and every session that waited for you has been sent `GO`. A session whose `GO` send failed counts once you have told the designer and asked them to
  type `GO` in that chat;
- stopped for good without finishing: after you have reported what you leave. A stop the designer can still resolve is
  not for good.
While you wait (for an answer, the merge, CI or a subagent) the work is not over.
Then call `mcp__ccd_turn__wrap_up` (load it with ToolSearch if needed) with its `archive` app action as the only button
and one short question. Ask only once for each ending, never twice for the same one. If work resumed after the button,
show it again at the next real end. Add no status line or other wording about it. Only if the app does not offer the
button, say in one line that the chat can be archived.

## The queue file
`auto-implement-queue.md`, in this project's Claude Code folder under `~/.claude/projects/`: next to its `memory/`
folder, not inside it. Never put it in the repository or on the issues. It has, in this order:
- `## ORCHESTRATORS`: one line per issue, `#<issue> local_<id>`, in queue order (written by the master chat);
- `## WAITING LIST`: the lines above;
- `## NOTES`: one line per stage, starting `#<issue>`, appended at the end of the file by that issue's orchestrator
  (stage and PR link).
It also holds older headings and free text. The file is shared: re-read it before writing, append, and change no line
but the waiting lines as described.

An orchestrator never reads the whole file, only the parts it needs (`<q>` is its path):
- the waiting list: `grep -nE '^(WAITING|SENT) ' <q>`;
- the orchestrator lines for the ids it must message: `grep -E '^#(<a>|<b>) local_' <q>`;
- after a restart, its own issue's notes: `grep -E '^#<N> ' <q>`.

FINISHED ISSUES MOVE OUT. `auto-implement-queue-archive.md`, next to the queue file, gets their lines. Who and when: each
orchestrator, once its PR is merged, its issue closed and its `GO` messages sent, runs this from the main folder:
`bash tools/queue/archive_queue.sh <q> $(gh issue list --state closed --limit 5000 --json number -q '.[].number')`.
It moves the lines of every closed issue, so a missed run is caught up by the next one. A finished issue is a closed one:
no line of an unfinished issue and no `WAITING` line, the line of a waiting session, is ever moved. It keeps lines
that other sessions append during the move. Never move, trim or rewrite the file by hand. If the script refuses, run it
once more; if it still does, tell the designer what it said. The one exception: when it says a `.before-move` file is
left from an earlier move, do not run it again and do not delete that file; tell the designer what it said.

Resume (master chat, after a stop, compaction or a fresh chat): the short file still holds everything about unfinished
issues and waiting sessions; the archive is not needed. Rebuild the queue from this file, the PRs, the issue
comments and the session states. Show the designer a status table (issue, PR, stage) and ask before restarting or
messaging any session.

## Limits, progress and resuming
- You work in the main folder on `main`: edit, commit, stash, switch and reset nothing there. The only change allowed is
  the fast-forward from the FRESHNESS CHECK. Temporary files go outside the repository.
- Start no other issue. Print no secrets or email.
- Progress notes: one short comment on your issue per stage (started, PR opened, question asked or answered, reviewed,
  ready for merge with the outcome lines) with the PR link, and no session ids or local paths. Add the same stage as a
  line under `## NOTES` in the queue file.
- Rename your chat with the PR number once it exists (`mcp__ccd_session_mgmt__set_session_title`); if that fails, say so
  and carry on.
- After a restart or compaction, rebuild from the issue comments, the queue file, the PR and `git worktree list` before
  starting anything. From the queue file read only the parts under "The queue file".
- Replacing a lost implementer, or one whose worktree is gone (at any step, review fixes included): free the branch as
  under "Handing a branch on", then start a new one as in step 2 of "The run", but in its brief replace the first line of
  the IMPLEMENTER BRIEF with:
  "You take over branch `<branch>`; create no new branch. Work only in your own worktree: run `git fetch origin`, then
  `git switch <branch>`."
  Name no other folder in the brief. Tell it the PR and what is left; if the old worktree is gone, also that only committed
  work is carried over. If no branch was made yet, use the usual brief.
  Either way, the brief carries every question already answered, with the approved approach note and the designer's
  words, and says not to ask them again.
