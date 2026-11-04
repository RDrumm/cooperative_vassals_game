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

STEP 1 - CHECK THE ISSUE IS STARTABLE
Run `gh issue view $issue --json number,title,state,labels,body` and `gh pr list --state all --search "Closes #$issue"`.
Refuse, and tell the designer why in one or two lines, if any of these hold:
- the issue is closed, or has the `tracking` label;
- the issue is a Should or Later item (only the designer may start those, so ask first);
- a PR for it is already open or merged;
- the tracking issue (#20 for Milestone 1) shows an earlier task this one depends on is not merged;
- its body has an open design question (docs/design.md section 7) that is not answered.
Start only one issue at a time unless the designer says the issues are independent.

STEP 2 - START THE IMPLEMENTER
Call `mcp__ccd_session__start_session` (load it with ToolSearch first if needed): initiation `user_asked`, context
`fresh`, `use_worktree` true, name `impl-$issue`, `wake_when_done` true. Before the call write a bold title line
and one sentence. The brief must say:
- Read AGENTS.md, then the sections of docs/design.md and docs/architecture.md the issue names.
- Implement issue #$issue: do the Must items and stop. No Should items, nothing out of scope. Do not guess at open
  design questions.
- Branch from an up-to-date `main`, add tests with the change, run lint and the tests, open a PR whose body
  contains `Closes #$issue`, then wait for CI and fix failures.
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
When the implementer reports `DONE:`, check it yourself: `gh pr view`, `gh pr checks`, and that the body has
`Closes #$issue`. A report is not proof. If CI is red or pending, send it back to the implementer.
Then start a review session: fresh, `use_worktree` false (read-only), name `review-$issue`. Its brief: run
`/review-pr <pr>`, and also check the PR against issue #$issue's Must / Should / Out-of-scope lists; change nothing.
If the issue has the `security-sensitive` label, start a second read-only session that checks out the PR branch in
its own worktree and runs `/security-review`.

STEP 5 - FIX FINDINGS
Read each reviewer's full report. Forward the findings to the implementer session to fix in the same PR and to note
in the PR body that the review happened (AGENTS.md rule). Anything you disagree with or that needs a design
decision goes to the designer instead. After the fixes, verify CI again.

STEP 6 - STOP
Never merge and never enable auto-merge. End by telling the designer: the PR link, CI status, the review findings
and how each was handled, and anything unverified. The merge is the designer's decision.
