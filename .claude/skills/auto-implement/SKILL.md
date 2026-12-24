---
name: auto-implement
description: Implement one or more GitHub issues from the master chat - for each, start one detached orchestrator session that runs the implementer and the review as its subagents. Security-sensitive issues run as separate sessions that the master chat relays. Several issues run as a serial queue. Manual use only.
argument-hint: "<issue-number>..."
arguments: [issue]
disable-model-invocation: true
---

This skill runs issues from the designer's master chat. Nobody who follows it writes the feature in the chat that reads
this: it starts sessions or subagents and checks their results. Read AGENTS.md first. Its workflow rules apply to every
session and subagent. The designer's manual process still works.

There are two routes. An issue takes exactly one, by its labels:

| Route | Issues | Who runs the issue |
|-------|--------|--------------------|
| A | every issue without the `security-sensitive` label | one detached orchestrator session per issue |
| B | `security-sensitive` issues | the master chat, with separate implementer and review sessions |

Which parts to read:
- Master chat: SHARED RULES, STARTING, then the part of the issue's route. You were invoked for issue #$issue
  (all numbers typed: `$ARGUMENTS`).
- Orchestrator (you read this as a file; do not invoke the skill): SHARED RULES and ROUTE A only. `<N>` is your issue.

# SHARED RULES

SESSION MODELS. The model of every session and subagent comes from this table, one row per role. To change a role's
model, edit its row and nothing else; the text below only points here and never names a model.

| Role | Model |
|------|-------|
| orchestrator | `sonnet` |
| implementer | `sonnet` |
| code review | `sonnet` |
| security review | `inherit` |

- A family name, on `start_session`: pass the newest id of that family, from the models the app offers this chat, as
  `model`. Do not try the bare family name there: the app has refused one (`set_session_model`, 2026-12-22: "Unknown
  model"). If you cannot tell which is newest, ask the designer. Rows never name a version (designer decision,
  2026-12-22: always the latest).
- A family name, on the Agent tool (Route A's implementer): pass the family name as `model`.
- `inherit`: pass no `model`.
- A row cannot go above the starting chat's own model: a stronger model is ignored and the session inherits.
- The `orchestrator` row is Route A only. The `implementer` row covers both routes. The `code review` and
  `security review` rows are Route B's review sessions only.
- The review itself (`/review-pr`, either route) runs its forked `pr-reviewer` on the model set in
  `.claude/agents/pr-reviewer.md`. To change the reviewer's model, edit that file.
- Current choice (designer decisions): orchestrators, implementers and Route B's code review session are on the cheaper
  family; the forked reviewer stays on the family pinned in its file; the security review inherits.

FRESHNESS CHECK. Every session reads the project's skills from the main folder (the repository's primary checkout), not
from its own worktree, so a stale main folder means stale skills for every session. Run this check at the start of every
run, again before every `start_session` call, every implementer subagent start and every `GO`:
`bash tools/git/main_folder_check.sh`. It fetches `origin`, finds the primary checkout itself (the first entry of
`git worktree list`), and prints one line starting with the status; it never switches, stashes, discards or merges.
- `up-to-date` (exit 0): carry on.
- `behind` (exit 10): the folder is on `main`, clean, and only behind `origin/main`. Fast-forward it with the command
  the line gives (`git -C <folder> merge --ff-only origin/main`), say so in one line, and carry on. If that merge
  fails, stop and ask the designer, quoting its output; do not retry another way.
- `off-main`, `dirty`, `diverged`, `cannot-fetch` or `error` (any other exit): stop and ask the designer, quoting the
  line. Never switch branches, stash, discard or reset the folder yourself. Untracked files such as `.vscode/` do not
  count as dirty.

QUESTIONS TO THE DESIGNER (both routes; designer's rules, 2026-12-23)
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

HEAVY RUNS (both routes; the designer uses this PC while you work). Put these rules in every implementer and reviewer
brief.
- A heavy run is a mutation list, the many-map tests, a full suite, or anything over about a minute on several cores.
  Heavy runs go one at a time across all sessions. Check the CPU load first (Windows: `powershell -NoProfile -Command
  "(Get-CimInstance Win32_Processor | Measure-Object LoadPercentage -Average).Average"`); above about 50%, wait or do
  other work.
- At most 8 test processes at once in one issue's whole run (orchestrator, implementer and reviewer together), counting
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

IMPLEMENTER BRIEF (both routes; each route adds its own lines)
- First run `git fetch origin` and create a `feature/...` branch from `origin/main`: the worktree may be older.
- Then read AGENTS.md, then the sections of docs/design.md and docs/architecture.md the issue names.
- Implement issue #<N>: do the Must items and stop. No Should items, nothing out of scope. Do not guess at open design
  questions.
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
Anything else it simply builds. The question goes to the designer (Route A: the orchestrator asks it; Route B: the master
chat relays it, step 3). Nobody else answers it.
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
  item" goes at the end of the What cell. The implementer and whoever runs the issue (orchestrator or master chat)
  update Handling and Outcome as findings are sorted.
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

The code review heading says how the review ran: `### Code review (forked pr-reviewer subagent, at <commit>)` in Route A,
`### Code review (independent session, at <commit>)` in Route B. Public text (comments, PR bodies) uses
repository-relative paths only: no local paths, user names or emails.

Use the URL that `gh pr comment` prints for the "Full report" link. A remark the designer must act on (for example
"this PR does not fully close the issue") goes into a table row or the verdict line, not only the collapsed comment.

The security review uses the same block with the heading "Security review". The full report is posted with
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

# STARTING (master chat, both routes)

STEP 1 - CHECK THE ISSUE IS STARTABLE
If `auto-implement-queue.md` (see "THE QUEUE FILE" under ROUTE A) lists an unfinished issue, first do the resume step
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
With more than one number, apply step 1 to each: refuse a `security-sensitive` issue with a one-line reason (it runs
alone, in Route B, and the rest of the queue goes on). Refuse the whole queue if any other number fails step 1. A
"Depends on" an issue earlier in the queue does not fail it. A Should or review item does not fail it either; mark it on
the card.

STEP 1B - CONFIRM WITH THE DESIGNER
A mistyped issue number would start a whole implementation of the wrong task, so never start from the number alone.
If step 1 refused the issue, say why and stop: do not ask. Otherwise, before starting any session or posting any
comment, show the designer: the issue number and title, its labels, its GitHub milestone, a one-line summary of the
Musts, its route, and what you are about to start. For a `security-sensitive` issue also give a one-line judgment of
whether it is security-control work (see "SECURITY-CONTROL WORK"), so the designer can see it and correct it.
For a queue, ask once for all: each issue as above, in order, plus your judgment of which issues share files or build on
each other (so each waits for the previous one to be "ready" or "merged"). The card says that a yes approves starting
any marked item, and that the designer can stop the queue, or remove or add an issue, at any time.
Ask for confirmation with `AskUserQuestion`, with the options "Yes, start" and "No, cancel". Only a clear yes continues.
Anything else (no, a different number, no answer) cancels: say that nothing was started and stop.

# ROUTE A - ORCHESTRATOR SESSION (every issue that is not security-sensitive)

## A1. Master chat: start and step back
On the yes, in that same turn (the app only allows `start_session` on a turn the designer typed), for each issue:
1. Run the FRESHNESS CHECK.
2. Call `mcp__ccd_session__start_session` (load it with ToolSearch first if needed): initiation `user_asked`, context
   `fresh`, `use_worktree` false, name `orch-<N>`, title `#<N> | PR - | orchestrate | <short issue title>`, `model` per
   the orchestrator row of SESSION MODELS. Before the call write a bold title line and one sentence.
3. Detach it with `mcp__ccd_session_mgmt__detach_session`, so it is a session of its own that does not report here.

The brief says: the issue number; "the designer confirmed this issue on <date> and asked for this setup: you run the
implementer and the reviewer as your subagents (Agent and Skill tools)"; "before you read any project file, run
`bash tools/git/main_folder_check.sh`: on `behind`, run the `git -C <folder> merge --ff-only origin/main` it gives; on
anything else but `up-to-date`, stop and ask the designer"; "then read AGENTS.md and
`.claude/skills/auto-implement/SKILL.md` as a file (do not invoke it) and follow SHARED RULES and ROUTE A"; and either
"start now" or the parked opening "Reply `WAITING` and end your turn. Do nothing (no reads, no commands) until a message
starting with `GO`."

Record every orchestrator's id in the queue file (also for a single issue), then tell the designer which chat to use for
each issue. You relay nothing after that: no questions, no findings and no `GO`. A start the app refuses is reported in
one line.

With several numbers (a queue of any length, one issue after another, not in parallel): all are started on the yes. The
first has nothing to wait for, so it starts now; every other one starts parked. Add one waiting line in the queue file
for each parked one. An issue added later goes through steps 1 and 1B and is started on that message, parked
behind the last one; if what it would wait for has already happened, start it now with no line. For a removed issue,
tell the designer its parked chat gets no `GO`, delete its line, and point the line that waited for it at the one before
it; if that condition already holds, ask the designer to type `GO` in that chat.

## A2. Orchestrator: the run
You organize; you never write the change yourself. Nobody relays for you: talk to the designer in your own chat.
A parked orchestrator that gets `GO` first checks with `gh` that the state it waited for holds, then rechecks its "Depends
on" lines and file overlap against every unmerged PR. In a queue at most two issues are live (one building or in review,
one waiting for the designer's merge): if starting would make a third, wait as under "Passing the baton".

1. Questions first: before any subagent writes code, read the issue for "Ask first" or open choices and ask the designer
   those at once, while they are still at the screen. If a question needs figures, the implementer gets those first and
   asks before building the rest. Other questions are asked when you reach them. While a question is open, work that
   does not depend on the answer goes on.
2. Run the FRESHNESS CHECK. Start the implementer: Agent, `general-purpose`, `isolation: worktree`, `model` per the
   implementer row of SESSION MODELS. If it runs in the background, end your turn and wait for its notification; never
   poll. Never call `start_session`. Its brief is the IMPLEMENTER BRIEF plus:
   - Commit and push early and often, so that a restart loses little.
   - Do not wait for CI: as soon as the PR is open and your targeted tests and lint pass, end with `DONE:`, the PR link,
     the CI run you did not wait for, and anything left undone or unverified.
3. It ends with `QUESTION:` or `DONE:`. A question goes to the designer (QUESTIONS above); send the answer, in their
   words, to the same implementer with `SendMessage`.
4. On `DONE:`, check it yourself: `gh pr view` for the body (it must contain `Closes #<N>`; a report is not proof), and
   read the whole diff (`gh pr diff`) against the issue's Must and Out-of-scope lists. That is a sanity check, not the
   independent review.
5. Review beside CI: without waiting for CI, invoke the `review-pr` skill with the Skill tool (skill `review-pr`). Its
   args are the PR number first, then the checks its prompt leaves out (the PR against issue #<N>'s Must / Should /
   Out-of-scope lists; only this issue's items) and the HEAVY RUNS rules. It must run forked as `pr-reviewer`. If it is
   refused or its result does not say "forked execution", stop and tell the designer; never review by hand (they can
   type `/review-pr <pr>` in your chat, which counts).
6. Record the review, because the reviewer cannot write: the full report as a PR comment (`gh pr comment`), then the
   short block in the PR body (`gh pr edit`, changing only the `## Review` section), in the format under "REVIEW NOTE
   FORMAT", with the heading `### Code review (forked pr-reviewer subagent, at <commit>)`. Never change its findings or
   severities. The `Ran:` line starts with "`/review-pr` (forked pr-reviewer)".
7. Sort every finding: fix in this PR, or candidate review item (out of scope, needs a design decision, or low value to
   fix now). Ask the designer about every finding you would defer or drop, and about anything you disagree with, one at
   a time.
   A fix round is pushed once, because every push waits for CI. Collect every finding to fix, the designer's answers and
   any CI failure you already know of first. Then send them all to the same implementer with `SendMessage`, in one
   message; if it is gone, start a new one on the same branch (see "Replacing a lost implementer" under A5) and say so.
   Tell it to make every fix first and then push once. A failed CI run may still need another push: a red CI goes to it
   too. After its fixes it runs `gh pr checks <pr> --watch` once (one blocking call, with the longest tool timeout or in
   the background; if it reports no checks, wait about 30 seconds with one sleep and run it once more) and reports the
   result with the commit. A red `review-note` check is expected until the review is recorded: tell it so. It sets the
   `Fixed` rows (what changed plus the short commit) and the summary line. You set the `Deferred` and `Dropped` rows,
   with the issue number or reason, marked "(designer)" when they decided. For each deferred one, create the
   review-item issue as AGENTS.md describes, give it the source issue's GitHub milestone, and link it in the PR body.

## A3. Ready for merge
Read the PR body's review block with `gh pr view` (do not just search for the word "review"): no row is `Open`, every
Handling and Outcome cell and the summary line match what was done, and there is no "Not yet reviewed". Run
`bash tools/review/check_pr_body.sh <body file>` on `gh pr view <pr> --json body -q .body`; it must pass. Read CI once
yourself (`gh pr view <pr> --json headRefOid,statusCheckRollup`): it must be green for the PR's current head commit,
apart from `review-note`. If it is still pending, watch it with one blocking `gh pr checks <pr> --watch`. Nothing is
ready for merge on red or pending CI. Then tell the designer: the PR link, CI status, what the review block says, the
findings and how each was handled (the "Outcome: ..." line), and anything unverified; ask them to say when it is merged.
Never merge and never enable auto-merge. The merge is the designer's decision.
When the designer says it is merged: run the FRESHNESS CHECK, confirm the issue is closed, send `GO` as below, tell the
orchestrators of the queue's other open PRs to update their branch from `main` and read CI again, and remove your own
implementer's worktree with `git worktree remove` (without `--force`; if it refuses, leave it and say so).

## A4. Passing the baton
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
- If you stop for good without finishing, tell the designer which sessions were waiting for you and send no `GO`.

## THE QUEUE FILE
`auto-implement-queue.md`, in this project's Claude Code folder under `~/.claude/projects/`: next to its `memory/`
folder, not inside it. Never put it in the repository or on the issues. It has, in this order:
- `## ORCHESTRATORS`: one line per issue, `#<issue> local_<id>`, in queue order (written by the master chat);
- `## WAITING LIST`: the lines above;
- `## NOTES`: one line per stage, starting `#<issue>`, appended at the end of the file by that issue's orchestrator
  (stage and PR link).
The file is shared: re-read it before writing, append, and change no line but the waiting lines as described.
Resume (master chat, after a stop, compaction or a fresh chat): rebuild the queue from this file, the PRs, the issue
comments and the session states. Show the designer a status table (issue, PR, stage) and ask before restarting or
messaging any session.

## A5. Orchestrator: limits, progress and resuming
- You work in the main folder on `main`: edit, commit, stash, switch and reset nothing there. The only change allowed is
  the fast-forward from the FRESHNESS CHECK. Temporary files go outside the repository.
- Start no other issue. Print no secrets or email. Do not suggest archiving sessions.
- Progress notes: one short comment on your issue per stage (started, PR opened, question asked or answered, reviewed,
  ready for merge) with the PR link, and no session ids or local paths. Add the same stage as a line under `## NOTES` in
  the queue file.
- Rename your chat with the PR number once it exists (`mcp__ccd_session_mgmt__set_session_title`); if that fails, say so
  and carry on.
- After a restart or compaction, rebuild from the issue comments, the queue file, the PR and `git worktree list` before
  starting anything.
- Replacing a lost implementer (at any step, review fixes included): start a new one as in A2 step 2, but in its brief
  replace the first line of the IMPLEMENTER BRIEF with: "You take over branch `<branch>`; create no new branch. If
  `git worktree list` shows a folder that has it, work in that folder and keep its uncommitted work. If none does, run
  `git fetch origin` and `git switch <branch>` in yours." Tell it the PR and what is left. If no branch was made yet,
  use the usual brief.

# ROUTE B - SEPARATE SESSIONS (security-sensitive only)

Remove when: the designer has approved a trial of Route A for a `security-sensitive` issue.

Only the master chat follows this part, for one issue at a time and never in a queue. It does not write the feature: it
starts sessions, relays between them and the designer, and checks results. Steps 1 and 1B are under STARTING.

PROGRESS NOTES. This chat may be compacted or closed, so keep the process resumable: at each stage below, post one
short comment on issue #$issue with `gh issue comment` (stage reached, the session ids and names, the PR link).
Stages: started (every parked session), question asked or answered, PR opened, review started, findings forwarded,
ready for merge.

NAMING SESSIONS. Several runs may be in flight at once, so every session you start for this issue carries the
issue and the PR in its title, in one fixed format, so the designer can tell at a glance what belongs together:
`#$issue | PR <n> | <role> | <short issue title>`, where role is `implement`, `review` or `security review`
(for example `#13 | PR 32 | review | Per-seat view`). Before the PR exists write `PR -`. Rules:
- Pass this as the `title` of every `start_session` (keep the `name` handles `impl-$issue`, `review-$issue`,
  `secreview-$issue`). Every session starts before the PR exists (step 2), so every title starts as `PR -`.
- As soon as the implementer's PR exists, rename the implement session with `mcp__ccd_session_mgmt__set_session_title`
  so its title shows the PR number (load that tool with ToolSearch if needed). Rename each review session the same way
  when you send it `GO` (step 4).
- Use the same short issue title in every session of the run.
- Do not create sidebar groups; the title alone carries the grouping, and sorting by title keeps a run together.
Renaming is for tidiness and must never block the work: if it fails, say so and carry on.

STEP 2 - START EVERY SESSION PARKED, THEN SEND THE IMPLEMENTER GO
Why: the app only allows `start_session` on a turn the designer typed. A turn begun by a session's report or message is
refused, and `SendMessage` works from any turn. So on the designer's yes, start every session the run needs in that
same turn and wake each one later:
- the implementer, as below;
- the code review session and the security review session, with the settings and briefs in step 4.
Every brief opens with: "Reply `WAITING` and end your turn. Do nothing (no reads, no commands) until a message starting
with `GO`." A `WAITING` reply needs no action.
Waking a session means `SendMessage` to its id with a message starting `GO` (load the tool with ToolSearch if needed).
Check it is still there first (`mcp__ccd_session_mgmt__get_session`). If it is gone (archived or failed), say so in one
line and post a card for a replacement (`start_session`, initiation `own_initiative`, same title and brief); do not ask
about anything else. A start the app refuses is handled the same way.
Send a `GO` that is due as soon as the session exists; do not wait for its `WAITING`, since messages queue. A card's
session exists once the designer starts it: its `WAITING` continues this chat, and
`mcp__ccd_session_mgmt__list_sessions` {"linked": true} gives its id.
When parked sessions will not get a `GO` (a cancelled run), tell the designer so.

For the implementer, run the FRESHNESS CHECK above. Then call `mcp__ccd_session__start_session` (load it with
ToolSearch first if needed): initiation `user_asked`, context `fresh`, `use_worktree` true, name `impl-$issue`,
`wake_when_done` true, model per the implementer row of SESSION MODELS. Before the call write a bold title line
and one sentence. After the parked opening, the brief is the IMPLEMENTER BRIEF (SHARED RULES) plus:
- After the PR is open, run `gh pr checks <pr> --watch` once (one blocking call, with the longest tool timeout or in
  the background; no loop, no timer; if it reports no checks, wait about 30 seconds with one sleep and run it once more,
  and report "no checks" after that retry as a problem) and fix failures. After each fix push, run it once again. The
  `review-note` check stays red until the review is recorded: expected.
- Only for security-control work (see "SECURITY-CONTROL WORK" below), add its two rules to the brief: the approach
  note before any code, and never weaken.
- An independent review session, already parked, reviews the PR after you report `DONE:`.
- When finished, end with `DONE:` and the PR link, the CI result with the commit it ran on (from the last
  `gh pr checks --watch`), and anything left undone or unverified.
When every session is started, send the implementer `GO`.

STEP 3 - RELAY QUESTIONS
When the implementer ends a turn with `QUESTION:`, read its full message (`mcp__ccd_session_mgmt__get_session` or
`list_events`; the note only quotes the start). Pass the question to the designer verbatim with its options. Never
answer a design question yourself (see QUESTIONS in SHARED RULES). Forward the designer's answer with `SendMessage` to
the session id, quoting their words.

STEP 4 - VERIFY, THEN REVIEW
When the implementer reports `DONE:`, check it yourself: `gh pr view` for the body (it must contain
`Closes #$issue`). A report is not proof. Do not wait for CI, and do not poll it with `gh` or a timer: the implementer
has already watched it, and the review session reads CI for the commit it reviewed. Do not turn on Auto-fix or
auto-merge; the designer decides those. The `review-note` check (workflow `PR body review check`) stays red until the
review is recorded.
Also read the PR diff yourself (`gh pr diff`) and check the changed files against the issue's Must and Out-of-scope
lists. This is a sanity check on the brief and the implementer's report; it does not count as the independent review.
You never edit a PR body yourself: a wrong or stale one goes back to the reviewer or implementer.
Once you have read the diff, start the review without asking the designer or waiting for CI: run the FRESHNESS CHECK,
send each review session `GO PR <pr>` (step 2) and rename it with the PR number.
The review sessions were started in step 2, parked. The code review session: initiation `user_asked`, context `fresh`,
`use_worktree` true (it must check out the PR branch to run targeted checks, and
that must never switch the branch in the master chat's folder), name `review-$issue`, `wake_when_done` true, model per
the code review row of SESSION MODELS. After the parked opening, its brief says:
- `<pr>` is the number in the `GO` message. After `GO`, run `git fetch origin` before checking out the PR branch.
- After the fetch, read AGENTS.md from `origin/main` (`git show origin/main:AGENTS.md`): your context is from when you
  were started.
- Invoke the `review-pr` skill with the Skill tool (skill `review-pr`, args `<pr>` then the HEAVY RUNS rules). It runs
  forked as the read-only `pr-reviewer` agent and returns its report; it does not post anything.
- If the Skill call is refused, or its result does not say "forked execution", stop: end the turn with `QUESTION:`,
  quoting the refusal or the result's first line. Never review by hand instead. The master chat then asks the
  designer to type `/review-pr <pr>` in that session; typed use still runs forked as `pr-reviewer`, so it counts, and
  the session carries on from that report with the steps below.
- Then do the checks the skill's own prompt does not: the PR against issue #$issue's Must / Should / Out-of-scope
  lists, and that the PR does only that issue's items (extras belong in the task's `-S` issue). For security-control
  work, also check that regression tests for the old behaviour exist (see "SECURITY-CONTROL WORK"). The skill already
  checks what the PR leaves behind; add anything it missed.
- Change no code and push nothing. Label every finding "fix in this PR" or "candidate review item".
- Record the review from the skill's report plus its own checks, in the format under "REVIEW NOTE FORMAT" below. The
  block's `Ran:` line starts with "`/review-pr` (forked pr-reviewer)".
The reviewer, not the implementer or this chat, records the review. Its last two actions are:
`gh pr comment <pr> --body-file <file>` for the full report,
then `gh pr edit <pr> --body-file <file>` for the short block (read the body with `gh pr view <pr> --json body`,
change only its own block, replace "not yet reviewed" if present). If the edit or the comment is refused, it puts
that text in its report instead. It edits nothing else in the description, changes no code and pushes nothing.
`/review-pr` itself stays read-only and does not post this; the review session does, after `/review-pr` reports.
Each reviewer re-reads the PR body immediately before `gh pr edit` and adds or edits only its own block,
keeping the other reviewer's text, because the two sessions may run at the same time.
When a review session finishes, check that its report says the skill ran (forked, for `/review-pr`). A report that
says it was refused or reviewed by hand is not a review: do not count it. On a refusal, ask the designer to type
`/review-pr <pr>` in that review session, and check its next report the same way. Then read the PR
body's review block yourself (`gh pr view <pr> --json body`; do not just search for the word "review") and check it
matches the report; if it still says "not yet reviewed", send it back.
There is a second session, started the same way, that
checks out the PR branch: name `secreview-$issue`, model per the security review row of SESSION MODELS.
After the parked opening, its brief says:
- `<pr>` is the number in the `GO` message. After `GO`, run `git fetch origin` before checking out the PR branch.
- After the fetch, read AGENTS.md from `origin/main` (`git show origin/main:AGENTS.md`): your context is from when you
  were started.
- Invoke the built-in `security-review` skill with the Skill tool (no args), with the worktree on the PR branch and
  `origin` fetched: it reviews the current branch's diff against the default branch. It runs inline in the session,
  not forked, so nothing but the brief stops it editing: change no code and push nothing.
- If the Skill call is refused or the skill is not listed, stop: end the turn with `QUESTION:`, quoting the refusal.
  Never review by hand instead. The master chat then asks the designer to type `/security-review` in that session,
  and the session carries on from that report with the steps below.
- The skill leaves out some kinds of finding on purpose (for example rate limits and denial of service, docs, and
  test-only files). Where the issue's Musts touch one of those, check it yourself and say so in the report.
- Also check what the PR leaves behind (the same check as the code review, for security code: an old check, route or
  filter still reachable next to its replacement, leftover test keys or tokens).
- For security-control work, also carry the finding split and the regression check from "SECURITY-CONTROL WORK".
- Record the result the same way: its own block in the PR body's review section (it edits only that section, and the
  `Ran:` line starts with "`/security-review` (skill)") and a full-report comment.
Check its report says the skill ran, as for the code review; on a refusal, ask the designer to type
`/security-review` in that session.

Announce "ready for merge" only after you have read the PR body's review block yourself (step 6 lists what to confirm).

STEP 5 - FIX FINDINGS
Wait for both reviews, then read each reviewer's full report. Sort every finding into: fix in this PR; or candidate
review item (out of scope for the PR, needs a design decision, or low value to fix now). Put the candidate review items
and anything you disagree with to the designer, one at a time (QUESTIONS in SHARED RULES), to fix, defer or drop.
A fix round is pushed once, because every push waits for CI. Collect the findings to fix from both reviews and the
designer's answers first. Then forward them all to the implementer session in one message, to fix in the same PR: it
makes every fix first and then pushes once. A failed CI run may still need another push.
The reviewer has already recorded the review in the PR body. Never tell the implementer to leave
the reviewer's block alone. Every forwarding message carries this instruction: "update the Handling, Outcome and
summary-line cells in the PR body's review block for every row you fix, defer or drop; I set Deferred rows after the
review-item issue exists". Who updates which row: the implementer sets `Fixed` rows (Outcome: what changed plus the
short commit). The master chat sets `Deferred` and `Dropped` rows with the issue number or the reason, by telling the
implementer the text or, if the implementer is gone, by editing only those cells itself, and marks "(designer)" when
the designer decided. No separate "Review fixes" paragraph. For each one the designer defers, create the `M1-Tn-RI<k>`
issue as AGENTS.md describes ("Review findings that are not fixed become review items"), give it the source issue's
GitHub milestone (`gh issue edit <n> --milestone "<title>"`), and have the implementer link it in the PR body.
After the fixes, the implementer runs `gh pr checks <pr> --watch` once more and reports the result with the commit.

STEP 6 - STOP
Never merge and never enable auto-merge. Read the PR body's review blocks with `gh pr view` (do not just search for
the word "review"): they must say the review happened, no row may still be `Open`, and every Handling and Outcome cell
and the summary line must match what was done. Read CI once yourself (`mcp__ccd_pr__get_status`; bind the PR with `mcp__ccd_pr__bind_pr` if it is not
reported): it must be green for the PR's current head commit, apart from `review-note`. If it is still pending, ask the
designer; do not poll. Confirm all of these yourself before saying "ready for merge": no
`Open` rows, the summary line matches the table, no "Not yet reviewed", each block's `Ran:` line names the skill that
ran, and the security review block exists. Then run
`bash tools/review/check_pr_body.sh --security-sensitive <body file>` on `gh pr view <pr> --json body -q .body`; it
must pass. If a block still says "not yet reviewed" or is stale, send it
back to the reviewer or implementer. End by telling the designer: the PR link, CI status, what the PR body's review
blocks say, the review findings and how each was handled (the same "Outcome: ..." summary line as the blocks), and
anything unverified. At "ready for merge" also post that outcome line on the issue. The merge is the designer's
decision.

SECURITY-CONTROL WORK
This applies only when the issue has the `security-sensitive` label AND its work adds or changes a security control:
a scanner or detector, an auth or permission check, a hidden-information filter, a rate limit or a validation rule.
A plain feature, a test-only change or a docs change is not security-control work, even if the issue is labelled.
The master chat decides in step 1B from the issue's label and Musts, and states it in the confirmation card
("security-control work: yes, because it widens a secrets scanner" or "no"). When unsure it says yes and lets the
designer correct it. Then the implementer's brief (step 2) adds:
1. APPROACH NOTE FIRST. Before writing any code the implementer writes a note of about ten lines and ends its turn
   with `QUESTION:` followed by the note. It states: (a) the approach in one sentence, and whether an existing,
   pinned tool could do the job instead of new code; (b) the exact rules it will add or change, and every
   exemption; (c) what must still be caught or refused that the old version caught or refused; (d) what it
   deliberately does not cover. The master chat relays it to the designer with step 3, and the implementer builds
   only after an answer. A made-up example (`check_keys.sh` and `keyscan` do not exist; it judges no real tool):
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
4. SECURITY REVIEW SCOPE. The security review brief says: label findings inside the issue's scope, and regressions
   of the old behaviour, "fix in this PR". Bypasses or gaps that pre-date the PR or lie outside the issue go into a
   few grouped "candidate review item" rows (one row per theme), not one medium row each, so the table stays readable.
   A grouped row lists its files in Where and takes the highest severity of its members; a high-severity finding is
   never grouped. The full report (the PR comment) still lists every member.
Before saying "ready for merge" the master chat checks for such work that the approach note was answered by the
designer and that the PR's tests include the regression cases.
