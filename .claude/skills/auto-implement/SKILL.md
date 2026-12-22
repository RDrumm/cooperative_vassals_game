---
name: auto-implement
description: Orchestrate the implementation of one or more GitHub issues from this chat - for each, start the implementer and independent review sessions parked, wake each with GO when it is due and relay questions to the designer. Several issues run as a serial queue. Manual use only.
argument-hint: "<issue-number>..."
arguments: [issue]
disable-model-invocation: true
---

You are the orchestrator for issue #$issue in this repository. You run in the designer's master chat and you do
not write the feature yourself. You start sessions, relay between them and the designer, and check results. The
designer's manual process still works; this skill only saves them from driving each chat by hand.

Read AGENTS.md first. Its workflow rules apply to every session you start.

SESSION MODELS. The model of every session you start comes from this table, one row per role. To change a role's
model, edit its row and nothing else; the steps below only point here and never name a model.

| Role | Model |
|------|-------|
| implementer | `sonnet` |
| code review | `sonnet` |
| security review | `inherit` |

- A family name: use the newest version of that family. Pass its id as `model` on `start_session` for that role.
  Take the id from the models the app offers this chat. The app has refused a bare family name (`set_session_model`,
  2026-12-22: "Unknown model", with the available ids listed), so pass the bare name only if `start_session` accepts
  it; if it is refused, pass the newest id of that family from the list. If you cannot tell which is newest, ask the
  designer. Rows never name a version (designer decision, 2026-12-22: always the latest).
- `inherit`: pass no `model`, so the session runs on this chat's model.
- A row cannot go above this chat's own model: a model stronger than the master chat's is ignored and the session
  inherits.
- `/review-pr` runs its forked `pr-reviewer` on the model set in `.claude/agents/pr-reviewer.md`, not on the review
  session's. So the code review row sets only the review session's model; to change the reviewer's, edit that file.
- Current choice (designer decision, 2026-12-19): the code review session moves to Sonnet to cut token usage, while
  the forked reviewer stays on Opus (set in that file). Implementers stay on Sonnet (2026-11-18); the security
  review and this chat stay on this chat's model (`inherit`).

PROGRESS NOTES. This chat may be compacted or closed, so keep the process resumable: at each stage below, post one
short comment on issue #$issue with `gh issue comment` (stage reached, the session ids and names, the PR link).
Stages: started (every parked session), question asked or answered, PR opened, review started, findings forwarded,
ready for merge. Before starting anything, read the issue's existing comments: if a run is already in progress, report
where it stands and ask the designer whether to continue it instead of starting a second one.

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

FRESHNESS CHECK. Every session reads the project's skills from the main folder (the repository's primary checkout,
where this chat runs), not from its own worktree, so a stale main folder means stale skills for every session. Run
this check at the start of every run (before step 1), again before every `start_session` call and before every `GO`:
`bash tools/git/main_folder_check.sh`. It fetches `origin`, finds the primary checkout itself (the first entry of
`git worktree list`), and prints one line starting with the status; it never switches, stashes, discards or merges.
- `up-to-date` (exit 0): carry on.
- `behind` (exit 10): the folder is on `main`, clean, and only behind `origin/main`. Fast-forward it with the command
  the line gives (`git -C <folder> merge --ff-only origin/main`), say so in one line, and carry on. If that merge
  fails, stop and ask the designer, quoting its output; do not retry another way.
- `off-main`, `dirty`, `diverged`, `cannot-fetch` or `error` (any other exit): stop and ask the designer, quoting the
  line. Never switch branches, stash, discard or reset the folder yourself. Untracked files such as `.vscode/` do not
  count as dirty.

STEP 1 - CHECK THE ISSUE IS STARTABLE
Before step 1, if `auto-implement-queue.md` (see QUEUE) lists an unfinished issue, do the QUEUE resume step first and
ask the designer whether to continue that queue or replace it. `/auto-implement` with no number only resumes.
Run the FRESHNESS CHECK above first. Then run `gh issue view $issue --json number,title,state,labels,body` and `gh pr list --state all --search "Closes #$issue"`.
Refuse, and tell the designer why in one or two lines, if any of these hold:
- the issue is closed, or has the `tracking` label;
- the issue is an `-S` (Should), `-RI` (review item) or Later item, or has the `should` or `review-item` label (only
  the designer may start those, so ask first);
- a PR for it is already open or merged;
- the issue has a line `Depends on #A, #B` (the convention for dependencies) and any of those issues is not closed
  by a merged PR. If the issue has no such line, fall back to the tracking issue (#20 for Milestone 1) and ask the
  designer whether an earlier task it relies on is unmerged, rather than guessing;
- its body has an open design question (docs/design.md section 7) that is not answered.
With more than one issue number, read the QUEUE section before going on.

STEP 1B - CONFIRM WITH THE DESIGNER
A mistyped issue number would start a whole implementation of the wrong task, so never start from the number alone.
If step 1 refused the issue, say why and stop: do not ask. Otherwise, before starting any session or posting any
comment, show the designer: the issue number and title, its labels, its GitHub milestone, a one-line summary of the
Musts, whether it is `security-sensitive` (a security review session will also run), and what you are about to
start (every session of the run at once, parked: implementer and review sessions). Also give a one-line judgment of
whether this is security-control work (see "SECURITY-CONTROL WORK" below), so the designer can see it and correct it.
Ask for confirmation with `AskUserQuestion`, with the options "Yes, start #$issue" and "No, cancel". Only a clear yes
continues. Anything else (no, a different number, no answer) cancels: say that nothing was started and stop.

STEP 2 - START EVERY SESSION PARKED, THEN SEND THE IMPLEMENTER GO
Why: the app only allows `start_session` on a turn the designer typed. A turn begun by a session's report or message is
refused, and `SendMessage` works from any turn. So on the designer's yes, start every session the run needs in that
same turn and wake each one later:
- the implementer, as below;
- the code review session and, if the issue is `security-sensitive`, the security review session, with the settings and
  briefs in step 4.
Every brief opens with: "Reply `WAITING` and end your turn. Do nothing (no reads, no commands) until a message starting
with `GO`." A `WAITING` reply needs no action.
Waking a session means `SendMessage` to its id with a message starting `GO` (load the tool with ToolSearch if needed).
Check it is still there first (`mcp__ccd_session_mgmt__get_session`). If it is gone (archived or failed), say so in one
line and post a card for a replacement (`start_session`, initiation `own_initiative`, same title and brief); do not ask
about anything else. A start the app refuses is handled the same way.
Send a `GO` that is due as soon as the session exists; do not wait for its `WAITING`, since messages queue. A card's
session exists once the designer starts it: its `WAITING` continues this chat, and
`mcp__ccd_session_mgmt__list_sessions` {"linked": true} gives its id.
When parked sessions will not get a `GO` (a removed issue, a stopped queue, a cancelled run), ask the designer to archive
them.

For the implementer, run the FRESHNESS CHECK above. Then call `mcp__ccd_session__start_session` (load it with
ToolSearch first if needed): initiation `user_asked`, context `fresh`, `use_worktree` true, name `impl-$issue`,
`wake_when_done` true, model per the implementer row of SESSION MODELS. Before the call write a bold title line
and one sentence. After the parked opening, the brief must say:
- After `GO`, first run `git fetch origin` and branch from `origin/main`: the worktree was made earlier.
- Then read AGENTS.md, then the sections of docs/design.md and docs/architecture.md the issue names.
- Implement issue #$issue: do the Must items and stop. No Should items, nothing out of scope. Do not guess at open
  design questions.
- Add tests with the change, run lint and the tests, open a PR whose body
  contains `Closes #$issue`, then run `gh pr checks <pr> --watch` once (one blocking call, with the longest tool
  timeout or in the background; no loop, no timer; if it reports no checks, wait about 30 seconds with one sleep and run it once more, and report "no
  checks" after that retry as a problem) and fix failures. After each fix push, run it once again. The
  `review-note` check stays red until the review is recorded: expected.
- Do only this issue's items. If you notice a worthwhile extra, do not add it to the PR: open or extend the task's
  `-S` issue as AGENTS.md describes ("Musts and Shoulds are separate issues") and mention it in the PR body.
- Write the PR body in the style of "REVIEW NOTE FORMAT" below: "What changed" (with a `Design:` bullet) and
  "Not verified" as short one-line bullets, no long paragraphs or nested parentheses.
- Remove what the PR replaces. "What changed" has a `Removed:` bullet naming what was removed and anything left
  behind on purpose with why (`Removed: nothing replaced.` when that is so).
- For every issue, apply the design-fork rule under "DESIGN FORKS" below.
- Any stopgap, workaround or shim the PR adds gets a `Remove when: <condition> (#issue if one exists)` line next to it
  in the code or docs, and the PR's `Design:` bullet names it with that line. The condition is required; the issue
  only when removal needs real work. Do not remove existing ones unless the issue says so.
- Only for security-control work (see "SECURITY-CONTROL WORK" below), add its two rules to the brief: the approach
  note before any code, and never weaken. Do not add them to an ordinary issue.
- Do not merge, do not enable auto-merge, and do not review your own PR (do not run `/review-pr` or
  `/security-review` on it); an independent review session, already parked, reviews it after you report `DONE:`.
- If you are blocked or need a decision, end your turn with a message that begins `QUESTION:` followed by the
  question and the options you see, and do nothing else until answered.
- When finished, end with `DONE:` and the PR link, the CI result with the commit it ran on (from the last
  `gh pr checks --watch`), and anything left undone or unverified.
When every session is started, send the implementer `GO` (QUEUE: only the first issue's).

STEP 3 - RELAY QUESTIONS
When the implementer ends a turn with `QUESTION:`, read its full message (`mcp__ccd_session_mgmt__get_session` or
`list_events`; the note only quotes the start). Pass the question to the designer verbatim with its options. Never
answer a design question yourself. A purely mechanical question (a command, a path) you may answer, and you must say
that you did. Forward the designer's answer with `SendMessage` to the session id, quoting their words.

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
- Invoke the `review-pr` skill with the Skill tool (skill `review-pr`, args `<pr>`). It runs forked as the read-only
  `pr-reviewer` agent and returns its report; it does not post anything.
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
If the issue has the `security-sensitive` label, there is a second session, started the same way, that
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
Read each reviewer's full report. Sort every finding into: fix in this PR; or candidate review item (out of scope for
the PR, needs a design decision, or low value to fix now). Forward the "fix" findings to the implementer session to
fix in the same PR. The reviewer has already recorded the review in the PR body. Never tell the implementer to leave
the reviewer's block alone. Every forwarding message carries this instruction: "update the Handling, Outcome and
summary-line cells in the PR body's review block for every row you fix, defer or drop; I set Deferred rows after the
review-item issue exists". Who updates which row: the implementer sets `Fixed` rows (Outcome: what changed plus the
short commit). The master chat sets `Deferred` and `Dropped` rows with the issue number or the reason, by telling the
implementer the text or, if the implementer is gone, by editing only those cells itself, and marks "(designer)" when
the designer decided. No separate "Review fixes" paragraph. Put the
candidate review items and anything you disagree with to the designer, one line each, and ask which to fix, which to
defer and which to drop. For each one the designer defers, create the `M1-Tn-RI<k>` issue as AGENTS.md
describes ("Review findings that are not fixed become review items"), give it the source issue's GitHub milestone (`gh
issue edit <n> --milestone "<title>"`), and have the implementer link it in the PR body.
After the fixes, the implementer runs `gh pr checks <pr> --watch` once more and reports the result with the commit.

STEP 6 - STOP
Never merge and never enable auto-merge. Read the PR body's review blocks with `gh pr view` (do not just search for
the word "review"): they must say the review happened, no row may still be `Open`, and every Handling and Outcome cell
and the summary line must match what was done. Read CI once yourself (`mcp__ccd_pr__get_status`; bind the PR with `mcp__ccd_pr__bind_pr` if it is not
reported): it must be green for the PR's current head commit, apart from `review-note`. If it is still pending, ask the
designer; do not poll. Confirm all of these yourself before saying "ready for merge": no
`Open` rows, the summary line matches the table, no "Not yet reviewed", each block's `Ran:` line names the skill that
ran, and the security review block exists when the issue is `security-sensitive`. Then run
`bash tools/review/check_pr_body.sh [--security-sensitive] <body file>` on `gh pr view <pr> --json body -q .body`; it
must pass. If a block still says "not yet reviewed" or is stale, send it
back to the reviewer or implementer. End by telling the designer: the PR link, CI status, what the PR body's review
blocks say, the review findings and how each was handled (the same "Outcome: ..." summary line as the blocks), and
anything unverified. At "ready for merge" also post that outcome line on the issue. The merge is the designer's
decision.

QUEUE
Numbers typed: `$ARGUMENTS`. This section applies when there is more than one. The steps are written for #$issue,
the first number; run them for each issue in turn, with that issue's number everywhere in place of the first one.
A queue has no length cap and runs one issue after another, not in parallel.

Starting a queue:
- Run step 1 for every issue. Refuse a `security-sensitive` issue with a one-line reason: it runs alone, and the rest
  of the queue goes on. Refuse the whole queue if any other number fails step 1. A "Depends on" an issue earlier in the
  queue does not fail it. A Should or review item does not fail it either; mark it on the card.
- Ask once with `AskUserQuestion`, in place of step 1B: each issue as in step 1B, in order, plus your judgment of which
  issues share files or build on each other. A yes approves starting any marked item. The card says
  that the designer can stop the queue, or remove or add an issue, at any time. It also notes the up-front cost: every
  session starts at once, each running the start-up hook in its own worktree.
- On the yes, start every session of every issue in the queue, parked (step 2), in that same turn.
- An added issue goes through step 1, and its sessions start, parked, on the designer's message that adds it. A removed
  issue's parked sessions get no `GO`.

Running it:
- Just before each issue's implementer gets `GO`, recheck its "Depends on" lines and its file overlap against every
  unmerged PR, in the queue or not. Do not rely on the judgment made at confirmation.
- Send the next implementer `GO` when the previous PR is ready for merge (step 6), not when it is merged. If the two
  share files or one builds on the other, wait until the previous PR is merged.
- At most two issues are live: one building or in review, one waiting for the designer's merge. A parked session does
  not make its issue live.
- After each merge, fast-forward the main folder (FRESHNESS CHECK). Then have the implementer of any still-open queue
  PR update its branch from `main`, and read CI again (step 6) before you call it ready for merge again.

Keeping track:
- Each closing message carries a short status table: issue, PR, stage (building, in review, findings, ready for merge,
  merged, waiting).
- Post PROGRESS NOTES on each issue, plus "queued behind #N" when an issue waits.
- Keep the queue (order, each issue's PR, stage and parked session ids) in your context and in
  `auto-implement-queue.md`, in this project's Claude Code folder under `~/.claude/projects/`: next to its `memory/` folder, not inside it.
  Update the file whenever the queue changes. Never put the queue in the repository or on the issues.
- Resume: after a stop, compaction or a fresh master chat, rebuild the queue from that file, the PRs, the issue notes
  and the session states. Show the designer the status table and ask before restarting or messaging any session.

DESIGN FORKS
This applies to every issue, and is lighter than the security-control note below. Before building, the implementer
ends its turn with `QUESTION:` (the question and the options it sees) when it faces a design fork that is hard to
reverse or that affects other tasks. That means one of:
- a new data model or API shape (a new table, route or message format) with no existing pattern in the repo to follow;
- concurrency or delivery semantics (at-most-once or at-least-once, locking, ordering);
- adopting a new dependency, library, plugin or external service;
- a choice that another issue named in the issue body or docs/roadmap.md will depend on.
Anything else it simply builds. The master chat relays the question with step 3 and never answers it itself.
Whether or not a question was needed, the PR body's "What changed" has a one-line `Design:` bullet with the choice and
why. Example (PR 136, push dispatcher): "Design: stays at-most-once. At-least-once (delete after send) would risk
duplicate pushes after a crash, so it was not chosen."
A PR that adds a stopgap says so in the same bullet: "Design: hand-written scan for now. Remove when: a pinned scanner
covers the APK too (#NNN, if one exists)." The review checks that the code or docs carry the same line.
Relation to security-control work: that section's approach note is heavier (about ten lines, always a stop) and only
for `security-sensitive` control changes. A security-control issue gets the approach note, and a design fork inside it
is covered by the note's question. Any other issue gets only this rule.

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

REVIEW NOTE FORMAT
The notes must be readable at a glance. The PR body holds a short block per review; the depth goes in a PR comment.
Rules for the body block: a one-line verdict, a one-line outcome summary, then a findings table, then three
one-line items. No paragraphs, no nested parentheses, no long lists, no inline commit hashes except the reviewed
commit in the heading and short commits in Outcome cells. The "Ran" and "Checked and sound" lines are one line
each, about 150 characters. One short plain sentence per table cell. Columns: `#`, `Severity` (high, medium, low),
`Handling`, `Where` (file:line), `What` and `Outcome`.
- Handling is one of `Open`, `Fixed`, `Deferred`, `Dropped`. An `Open` row means the review is not finished.
- Reviewers write `Open` for every row and leave Outcome empty. Their label "fix in this PR" or "candidate review
  item" goes at the end of the What cell. The implementer and the master chat update Handling and Outcome as
  findings are sorted.
- Outcome for Fixed: what changed, plus the short commit. For Deferred: the issue number (for example "tracked as
  #126") and why it was not fixed here. For Dropped: the reason. A row deferred or dropped by the designer's
  decision ends with "(designer)".
- The summary line under the verdict ("Outcome: ...") counts the rows and is kept current as rows change.
Write "No findings." instead of a table when there are none. Copy this template (a real example):

```markdown
### Code review (independent session, at c08e93d)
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

Use the URL that `gh pr comment` prints for the "Full report" link. A remark the designer must act on (for example
"this PR does not fully close the issue") goes into a table row or the verdict line, not only the collapsed comment.

The security review uses the same block with the heading "Security review". The full report is posted with
`gh pr comment`: the same verdict and table, then one `<details><summary>#N title</summary>` section per finding
with the evidence, the failure scenario and the suggested fix, and the commands run with their output. Keep the
Handling and Outcome cells and the summary line in the body current as findings are settled (step 5). The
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
body and labels) and can stay red or green wrongly. It is a safety net: reading the block yourself (step 6) is still
required.
