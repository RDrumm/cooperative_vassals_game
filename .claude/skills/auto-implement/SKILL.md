---
name: auto-implement
description: Orchestrate the implementation of one GitHub issue from this chat - start an implementer session, relay its questions to the designer, then start an independent review session. Manual use only.
argument-hint: "<issue-number>"
arguments: [issue]
disable-model-invocation: true
---

You are the orchestrator for issue #$issue in this repository. You run in the designer's master chat and you do
not write the feature yourself. You start sessions, relay between them and the designer, and check results. The
designer's manual process still works; this skill only saves them from driving each chat by hand.

Read AGENTS.md first. Its workflow rules apply to every session you start.

PROGRESS NOTES. This chat may be compacted or closed, so keep the process resumable: at each stage below, post one
short comment on issue #$issue with `gh issue comment` (stage reached, the session ids and names, the PR link).
Stages: started, question asked or answered, PR opened, review started, findings forwarded, ready for merge. Before
starting anything, read the issue's existing comments: if a run is already in progress, report where it stands
and ask the designer whether to continue it instead of starting a second one.

NAMING SESSIONS. Several runs may be in flight at once, so every session you start for this issue carries the
issue and the PR in its title, in one fixed format, so the designer can tell at a glance what belongs together:
`#$issue | PR <n> | <role> | <short issue title>`, where role is `implement`, `review` or `security review`
(for example `#13 | PR 32 | review | Per-seat view`). Before the PR exists write `PR -`. Rules:
- Pass this as the `title` of every `start_session` (keep the `name` handles `impl-$issue`, `review-$issue`,
  `secreview-$issue`). The review sessions start after the PR exists, so their titles have the PR number from the start.
- As soon as the implementer's PR exists, rename the implement session with `mcp__ccd_session_mgmt__set_session_title`
  so its title shows the PR number too (load that tool with ToolSearch if needed).
- Use the same short issue title in every session of the run.
- Do not create sidebar groups; the title alone carries the grouping, and sorting by title keeps a run together.
Renaming is for tidiness and must never block the work: if it fails, say so and carry on.

STEP 1 - CHECK THE ISSUE IS STARTABLE
Run `gh issue view $issue --json number,title,state,labels,body` and `gh pr list --state all --search "Closes #$issue"`.
Refuse, and tell the designer why in one or two lines, if any of these hold:
- the issue is closed, or has the `tracking` label;
- the issue is an `-S` (Should), `-RI` (review item) or Later item, or has the `should` or `review-item` label (only
  the designer may start those, so ask first);
- a PR for it is already open or merged;
- the issue has a line `Depends on #A, #B` (the convention for dependencies) and any of those issues is not closed
  by a merged PR. If the issue has no such line, fall back to the tracking issue (#20 for Milestone 1) and ask the
  designer whether an earlier task it relies on is unmerged, rather than guessing;
- its body has an open design question (docs/design.md section 7) that is not answered.
Start only one issue at a time unless the designer says the issues are independent.

STEP 1B - CONFIRM WITH THE DESIGNER
A mistyped issue number would start a whole implementation of the wrong task, so never start from the number alone.
If step 1 refused the issue, say why and stop: do not ask. Otherwise, before starting any session or posting any
comment, show the designer: the issue number and title, its labels, its GitHub milestone, a one-line summary of the
Musts, whether it is `security-sensitive` (a security review session will also run), and what you are about to
start (one implementer session, then review sessions). Ask for confirmation with `AskUserQuestion`, with the options
"Yes, start #$issue" and "No, cancel". Only a clear yes continues. Anything else (no, a different number, no
answer) cancels: say that nothing was started and stop.

STEP 2 - START THE IMPLEMENTER
Call `mcp__ccd_session__start_session` (load it with ToolSearch first if needed): initiation `user_asked`, context
`fresh`, `use_worktree` true, name `impl-$issue`, `wake_when_done` true. Before the call write a bold title line
and one sentence. The brief must say:
- Read AGENTS.md, then the sections of docs/design.md and docs/architecture.md the issue names.
- Implement issue #$issue: do the Must items and stop. No Should items, nothing out of scope. Do not guess at open
  design questions.
- Branch from an up-to-date `main`, add tests with the change, run lint and the tests, open a PR whose body
  contains `Closes #$issue`, then wait for CI and fix failures.
- Do only this issue's items. If you notice a worthwhile extra, do not add it to the PR: open or extend the task's
  `-S` issue as AGENTS.md describes ("Musts and Shoulds are separate issues") and mention it in the PR body.
- Do not merge, do not enable auto-merge, and do not review your own PR; an independent review is started separately.
- If you are blocked or need a decision, end your turn with a message that begins `QUESTION:` followed by the
  question and the options you see, and do nothing else until answered.
- When finished, end with `DONE:` and the PR link, CI status, and anything left undone or unverified.

STEP 3 - RELAY QUESTIONS
When the implementer ends a turn with `QUESTION:`, read its full message (`mcp__ccd_session_mgmt__get_session` or
`list_events`; the note only quotes the start). Pass the question to the designer verbatim with its options. Never
answer a design question yourself. A purely mechanical question (a command, a path) you may answer, and you must say
that you did. Forward the designer's answer with `SendMessage` to the session id, quoting their words.

STEP 4 - VERIFY, THEN REVIEW
When the implementer reports `DONE:`, check it yourself: `gh pr view` for the body (it must contain
`Closes #$issue`), and the app's PR tools for CI: call `mcp__ccd_pr__get_status` and, if it does not report the PR,
`mcp__ccd_pr__bind_pr`. Do not poll CI with `gh` or a timer, and do not turn on Auto-fix or auto-merge; the designer
decides those. A report is not proof. If CI is red or pending, send it back to the implementer.
Also read the PR diff yourself (`gh pr diff`) and check the changed files against the issue's Must and Out-of-scope
lists. This is a sanity check on the brief and the implementer's report; it does not count as the independent review.
You never edit a PR body yourself: a wrong or stale one goes back to the reviewer or implementer.
Then start a review session: fresh, `use_worktree` true (it must check out the PR branch to run lint and tests, and
that must never switch the branch in the master chat's folder), name `review-$issue`. Its brief: run `/review-pr <pr>`,
and also check the PR against issue #$issue's Must / Should / Out-of-scope lists, and that the PR does only that issue's
items (extras belong in the task's `-S` issue); change no code and push nothing. Label every finding "fix in this PR" or
"candidate review item". The reviewer, not the implementer or this chat, records the review: its last action is
`gh pr edit <pr> --body-file <file>` (read the body with `gh pr view <pr> --json body`, change only the review
section, replace "not yet reviewed" if present) saying who reviewed, what was checked, and each finding with its
label. It edits nothing else in the description, changes no code and pushes nothing. `/review-pr` itself stays
read-only and does not post this; the review session does, after `/review-pr` reports.
Each reviewer re-reads the PR body immediately before `gh pr edit` and adds or edits only its own paragraph,
keeping the other reviewer's text, because the two sessions may run at the same time.
When a review session finishes, read the PR body's review line yourself (`gh pr view <pr> --json body`; do not just
search for the word "review") and check it matches the report; if it still says "not yet reviewed", send it back.
If the issue has the `security-sensitive` label, start a second session the same way that checks out the PR branch
and runs `/security-review`. It also adds its result to the PR body's review section under the same rule (it edits
only that section).

STEP 5 - FIX FINDINGS
Read each reviewer's full report. Sort every finding into: fix in this PR; or candidate review item (out of scope for
the PR, needs a design decision, or low value to fix now). Forward the "fix" findings to the implementer session to
fix in the same PR. The reviewer has already recorded the review in the PR body; ask the implementer to adjust that
review line only if fixes were made after the review (what was fixed, what was dropped or deferred). Put the
candidate review items and anything you disagree with to the designer, one line each, and ask which to fix, which to
defer and which to drop. For each one the designer defers, create the `M1-Tn-RI<k>` issue as AGENTS.md
describes ("Review findings that are not fixed become review items"), give it the source issue's GitHub milestone (`gh
issue edit <n> --milestone "<title>"`), and have the implementer link it in the PR body. After the fixes, verify CI
again.

STEP 6 - STOP
Never merge and never enable auto-merge. Read the PR body's review line with `gh pr view` (do not just search for the
word "review"): it must say the review happened and match the findings and fixes. If it still says "not yet reviewed" or
is stale, send it back to the reviewer or implementer. End by telling the designer: the PR link, CI status, what the PR
body's review line says, the review findings and how each was handled, and anything unverified. The merge is the
designer's decision.
