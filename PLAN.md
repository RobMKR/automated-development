# Automated Development audit and improvement roadmap

## Milestone 2 — Inbox 2.0 and an offline dashboard (candidate awaiting verification)

**Candidate status** — Independent review of `735e360` requested three corrections. AST-23 matches an archived summary to the compatible start when a pause or stop first records the result. AST-24 preserves the running revision after CI clears on later attempts. AST-25 scopes new fallback receipts to the revision, attempt and outcome and rejects contradictory archive evidence on the same revision. A legacy summary without an event cannot distinguish identical attempts on the same revision.

The revision after review of `53c63e0` addresses AST-26 and AST-27 by matching an archived interruption at its original timestamp precision and position, including when the restored start has no result. Check one Inbox row, one Activity failure, the original read state and an independent retry. For AST-24, verify that a later check keeps its recorded starting revision when a resume omits the revision and first records the failure. Also check a prior result without a revision followed by a resultless resume naming a revision and a later headless result with the opposite outcome. Clearing CI must remove the unsupported revision label while preserving both receipt IDs and read states. AST-17 checks exhaustion against the completed execution even when a pause or stop records the failure. Verify separate notices on contradictory evidence.

The revision after review of `eb747e4` extends AST-26 and AST-27 to pickup events and restored starts at either precision. Restore completed and resultless starts before a pause or stop. Verify one check, unique message IDs and one Activity outcome with unchanged and advanced counters. Switch the interruption between seconds and milliseconds on the same known revision. Expect one unread replacement even at the same instant. For AST-25, change the failure category before importing the archive and verify it stays unread through import. For AST-28, read a result missing its revision and import a matching earlier summary. Verify the revision appears, the receipt survives and the retry stays unread. Reject incompatible execution evidence.

After review of `ae326cb`, verify AST-25 by reading the restored check and changing its failure category before and after archive import. The replacement must stay unread. For AST-26 and AST-27, read a pause or stop with saved CI alone, then restore the running start and record the result on the interruption. Expect one read check, one Activity result at the interruption and an unread retry. For AST-28, restore the missing revision directly on the recorded event with and without an overlapping archive. Only the matching execution keeps its receipt. Check changed times, counters and outcomes.

For AST-28, replace a conflicting archive with an equal-size summary while updating the checkpoint. Compare the warm reader with a restart after each import. Vary the round, review round and test fix count separately at the first whole-second start. Even after reading the conflicting summary, expect one recorded result with its original receipt and no inferred revision, plus the unread retry. Confirm that explicitly different revisions retain separate rows. Verify that unchanged polls and unrelated archives reuse cached projections.

After review of `32f133f`, repeat AST-23 with millisecond and whole-second archived starts. Clear CI at fix entry and confirm the compatible archive supplies the missing revision through a retry. For AST-25, read a later-round summary or recorded failure and replace the attempt at the same position on the same revision. Changed counters, verdicts and recorded failure categories must start unread. For AST-26 and AST-27, restore a start before a CI-only interruption and record the result on the first or a later resume. Verify one read check at the result time, one Activity outcome and an unread retry. For AST-28 restore an explicit start before a read interruption missing its revision. Only the matching interruption can carry the receipt over to the identified check.

For AST-17 and AST-25, read a later-round summary at a millisecond start without a revision. Record the first failure on the start, pause or stop. Verify that a matching saved revision and verdict keep the failure read through recovery and exhaustion, with one separately readable blocker. Change the revision or verdict and expect an unread result. For AST-13, append a legacy whole-second result to a running start missing its revision. Verify the matching summary receipt without assigning an unsupported revision.

After review of `d99734a`, verify AST-25 by reading a resume summary inferred from CI for B. Change the issue and CI to C with the same verdict. C must start unread before and after import, while the archived B stays read. Check recovery when the result later loses its only revision evidence. For AST-26 and AST-27, restore the start before the interruption or resume records a result. Verify one read summary, then one read result at its recorded time. Repeat in a later round with unchanged and jointly advancing counters. For AST-29, restore a millisecond start before a whole-second interruption and an existing millisecond retry. Verify two unique rows, two Activity results and independent reads through archive rotation. Reject changed attempt evidence.

For AST-23 and AST-29, also reverse the arrival order. Read a millisecond running summary before a whole-second pause or stop records the first failure. Clear CI at fix entry and append a millisecond retry. Verify the original revision, ID and read state with the matching archive. Repeat with an explicit starting revision and rotate the archive. Check that the retry starts unread and changing its counters invalidates only its own receipt.

Repeat with a whole-second pickup, start and interruption. Import the original summary after clearing CI. Verify the first millisecond retry starts unread and keeps its own receipt as its summary becomes a pass. The earlier failure must keep its archived revision, ID and read state across refresh and restart. Compare both outcomes with Activity.

For AST-23 and AST-29, archive a millisecond start without a revision after a millisecond pickup. Read the summary, record failure on a whole-second pause or stop and clear CI at fix entry. Append a millisecond retry with the same verdict. Read its summary before recording the detailed failure. Verify distinct IDs and independent receipts through completion. Restore the original revision on the first start before rotating away the archive that supplied it.

Require fresh isolated runs of the project, Git integration, compatibility and Chromium checks on the corrected revision. Verify individual and bulk reads, both import orders, refresh and restart, changes to both retry counters, conflicting evidence and independent retries. Check that installed summary, interruption and resume receipts each retain their original message ID when the failure is filled in. Repeat the fictional desktop and mobile comparison.

The corrected candidate still requires independent review and human acceptance. Validate the complete local change before installation. Native macOS alerts, Safari and Mac storage behavior require separate platform checks. Keep baseline reconciliation and publication separate.

An operator coming back to the Mac should be able to tell what finished, what needs attention and what to do next, even with all services disconnected. Keep one dashboard per profile and use the existing private history. Preserve the installed inbox and all recovery, reply and approval safeguards.

### What we observed

The installed inbox preserved earlier batches and both profiles delivered generic notifications. In an isolated desktop and 390 px mobile review, a 15-message thread had 16 read buttons. Long revisions pushed the conversation down the screen. Reviewed, blocked and waiting runs all led with “Issue limit reached.” A port alone required memorizing the project mapping. Opening local history without service access required a temporary server.

### Delivery order

| Priority | GitHub issue | What must work |
|---|---|---|
| P1 | [1 · Offline dashboard](https://github.com/RobMKR/automated-development/issues/1) | One documented `npm start -- --profile NAME --offline` command opens Inbox on loopback. No remote reads, account checks, target access, recovery, worker launches or notification delivery. The server permits local history, read receipts and private alert preferences only. Clarifications remain visible. |
| P1 | [2 · Conversations and unread controls](https://github.com/RobMKR/automated-development/issues/2) | Compact, accessible threads name Sol, Astra, coordinator or operator when known. Show meaningful safe summaries, distinct outcomes and expandable details. Preserve search, drafts and keyboard focus. Include an unread filter and explicit bulk read across pages that leaves concurrent arrivals unread and questions pending. |
| P1 | [3 · Run outcomes and navigation](https://github.com/RobMKR/automated-development/issues/3) | Lead with the outcome, explain blockers and the next safe action, then show the stop condition. Link runs and threads in both directions. Distinguish a review from human acceptance or installation. Include elapsed time and observed weekly allowance change in percentage points when trustworthy. Never infer a bill or per-run cost from a shared account. |
| P1 | [4 · Project names in alerts](https://github.com/RobMKR/automated-development/issues/4) | Use an optional short, locally configured name for each profile, with port fallback. Preserve existing fingerprints, preferences and read receipts. Keep lock-screen text generic. No notification on reading historical events. |

### Supervised release criteria

- Use the public issues for product scope and a separate local task for execution. GitHub numbers and private issue numbers are independent. Never copy private screenshots, prompts, profiles, logs or reports into public issues. Keep code local and use a 30% weekly reserve for this milestone.
- Before each workflow start, obtain the operator's go-ahead. Run Sol, isolated unit and Git tests, headless Chromium and independent Astra review against each candidate. Keep installation a separate step. Never replace a live coordinator or silently activate an unreviewed change.
- Compare before and after screenshots with fictional data at desktop and phone widths. Check keyboard navigation, focus during refresh, reduced motion, empty and mixed states, independent unread and pending counts, profile isolation, reconnect, denied notification delivery and the offline API allowlist. Retain evidence locally.
- Record the reviewed revision and its test evidence. On installation reconcile the actual local commit with the approved revision and the self-development baseline. Keep GitHub publication separate.

## Milestone 1 — Supervised self-development (completed)

The pilot reached independent approval on local issue 4 at `561dd2e`. The operator installed it, confirmed test banners on two independent profiles and opened the archived issue and run views. The original checkpoint correctly retains its historical human-review status. This supervised result does not establish unattended readiness.

Use the platform to propose its own improvements. The installed coordinator runs the existing workflow against an independent clone. The coordinator tests candidate code in disposable containers. A person decides whether to accept and install each revision. Keep all three projects local-only and supervised.

**Bootstrap progress** — The supervised self profile now supports local issue files and the independent clone's main with no GitHub, Slack or Projects connection. Candidate layout, mandatory checks, human handoff, explicit resume, initial claim validation, local second-commit recovery, exclusive state ownership and worker environment filtering have offline tests. Container verification includes headless Chromium. Codex usage and public dependency downloads are separately authorized. Broader OS isolation and cross-profile coordination remain prerequisites for unattended use.

| Step | Scope and rationale | Depends on | Acceptance |
|---|---|---|---|
| 1a. Offline bootstrap | Prepare a dedicated self profile and target from committed local main without importing credentials, ignored files or working edits. | Local Git and Node 24 | Repeating preparation preserves existing work. The clone shares no Git directory with the coordinator. No external connection, real run or active profile is needed. |
| 1b. Candidate boundaries | Allow root modules, tests, dashboard assets and documentation only in the isolated self profile. Require unit, Git integration and headless UI checks, followed by independent review and a human handoff. | 1a | Ordinary profiles keep their file policy. Self mode rejects publishing, Slack, Projects and automatic recovery. Even a passing change to a gate cannot approve its own installation. |
| 1c. Reliability before pilot | Test launch intent, interrupted claims, local commit recovery and credential containment with disposable fixtures. | 1b, A1–A5, B3 | The offline suite and container checks pass, recovery preserves authorization and no candidate alters the running coordinator. Document any remaining isolation limits. |
| 1d. First supervised issue | Use the local task file for the inbox and notifications. | 1c, explicit approval for Codex and checks | One local branch reaches human review with exact test evidence. No publication, automatic installation or worker restart. |

**Milestone 3** turns the remaining audit into dependency-ordered issues and supervised reliability batches. **Milestone 4** adds versioned activation and rollback before unattended use. The original audit below is the baseline for measuring progress.

## What works today

The coordinator owns Git writes, calls Sol and Astra separately, runs checks on an archive of the commit, and ties passing results to the head and ordered scripts. On a detected advance of main, the workflow invalidates results, updates the branch, asks Sol to verify it, tests again and requests fresh review. Real Git tests cover repeated advances and conflicts without overwriting the worktree. Preserve those invariants.

The local adapter rejects GitHub writes and projects private state onto issues. The direct adapter checks repository identity, author, branch, PR content and handoff history. The dashboard uses loopback, origin checks, a profile fingerprint, safe text rendering and distinct timestamps for agent activity and runner health. Slack checks the destination and designated responder. These are useful boundaries to build on.

| Operator goal | Current assessment | What changes the decision |
|---|---|---|
| Supervised, local review | Useful for a trusted target. Inspect interruptions and handoffs manually. | A1–A5, B1–B5 |
| Two unattended local queues | Defer. Different ports and state directories do not coordinate account usage or enforce credential isolation. | Local release gate below |
| Direct draft publication | Separate opt-in for eligible repositories. The configured projects require a publishing bridge that is absent. | Local release gate, B6 if enabled, C3 where required |
| Unattended merge | Defer. Client-side checks leave a final race with main. Required external reviews are incompatible with the current gate. | Direct release gate below |

## Evidence and scope

- Started on clean `main` at `3b0af1d`, matching the local `origin/main` tracking ref. No fetch. Reviewed the README, tracked implementation, roles, dashboard, manifest, tests and selected non-secret fields of the two ignored profiles. No target checkout, separate installation or real run state was needed.
- Both profiles have local delivery, merge off, optional strict mode off, no Slack or Project settings, the `review-pr` Astra skill and no explicit Sol skill. The API profile orders build, migrate and test with PostgreSQL. Mobile orders test, typecheck and export without PostgreSQL. These are configuration observations only. Skill contents, actual script coverage and publishing requirements were not verified against target systems.
- Node 24.22.3, disposable home, isolated Git config and local bare remotes. All **109 tests passed in 9.83 s** with coverage. The first sandboxed run denied the mock loopback listener. The complete rerun with loopback access passed. Command in the isolated environment was `node --experimental-test-coverage --test-coverage-exclude='*.test.mjs' --test *.test.mjs`.
- Loaded production modules reached **75.01% line coverage**. Workflow reached 98.43%, workspace 80.15%, dashboard 56.54%, worker 53.37%, runner 31.16% and local checks 15.68% with zero functions executed in that last module. The CLI entry point and browser code are outside this percentage. Test duration is an offline baseline only.
- UI findings come from source and fixture review. The browser suite can launch installed Chrome, so it was not run. No personal browser, real dashboard, agents, Docker build, external services, account lookup or live integration tests. No claim about live permission scopes, rendering, real throughput or measured credit spend.

### Reproduced in disposable fixtures

Each row describes an audit probe to turn into a regression test. The probes used synthetic values and simulated service responses. They are outside the committed suite.

| Case | Setup and observed result | Work |
|---|---|---|
| New CLI intent | Passed a five-minute draft-only run through the same option and recovery helpers as the runner with an expired stopped direct batch. The restored configuration allowed merge and Slack for 180 minutes. No worker launched. | A1 |
| Interrupted claim | Restored a running item at claim with no checkpoint, then returned a closed issue with a local ready record. Real selection-loop recovery and workflow with fake agents and checks reached `reviewed`. | A2 |
| Dependency parsing | With #3 completed and #4 open, `Depends on #3; #4` admitted the task. A qualified reference to another repository's #3 was interpreted as local #3. The documented comma list blocked correctly. | A2 |
| Local commit recovery | Interrupted after saving the pending commit in a real temporary Git repo. First publish resumed. Second publish failed with “Remote branch changed” despite only main existing remotely. | A3 |
| Data boundaries | A synthetic unrelated service variable reached a child through the shared process helper. The public report filter accepted a fake Slack token. No real credentials were tested or observed leaking. | A4 |
| Infrastructure failure | Injected a test infrastructure timeout after a local commit. The item became blocked, lost its checkpoint, and the batch returned “Issue limit reached”. | B1 |
| Conflict after approval | A synthetic archive ending in Sol report, Astra approval and conflict block failed the rebase eligibility check before any remote call. | B1 |
| Old local results | Projected a previous local question and reviewed issue into the issue list. The question row had no text or link and the reviewed row had no branch or head. | B4 |
| Skill identity | A file with the wrong front matter and the expected name in prose passed the real loader in a disposable Git repo. | B5 |
| Scale | A mock returning 50 full pages failed at 5,000 records. A synthetic chain of 1,000 open queued issues produced a 2.06 MB issue view, about 157 ms to project and 137 ms to lay out in one Node sample. | C2 |

Other findings below are code-path assessments or proposed product capabilities. File and line references refer to the audited commit.

### How the components fit together

The CLI loads a profile and checks the target. The dashboard reads GitHub and local reports, edits the queue and launches a detached runner. The runner owns limits, controls, persistence and issue selection. The workflow coordinates Git, agent stages, verification and delivery. The dashboard, Slack listener and Projects observers can also update state. This last group has no single shared transaction boundary.

The clearest architectural split is between deciding what may happen next and recording what actually happened. Keep the existing workflow and adapters. Give each operation one owner, a durable intent and a way to reconcile the outcome. Share the result with the UI and integrations through filtered views. Avoid a rewrite or a database migration until measurements show the file store is the limiting factor.

**Priority guide.** P0 blocks unsafe execution in the affected mode. P1 is required for dependable unattended operation where the capability is enabled. P2 improves portability, delivery options and scale. P3 addresses longer-term maintenance and supervision. A6 applies specifically to auto-merge. A repository requiring an App cannot publish through this platform until C3 is available and authorized.

## P0 — Prevent unintended work, lost authority and unsafe delivery

### A1. Make Start, Resume and crash recovery distinct

**Why.** `runner.mjs:204–231` restores a suspended report for ordinary run mode. `run-controls.mjs:75–95` renews a zero remaining allowance. This contradicts the documented explicit Resume rule. The dashboard checks a session before spawning, then passes only a mode. The worker can act on a different saved session if it changes in between.

**Change.** Under the run lock, reject a fresh start when a resumable batch exists. Bind dashboard resume and recovery to the expected session. Show saved delivery, limits and renewal before resume. Reject conflicting flags. Permit automatic recovery only for an eligible interrupted session with time remaining. Give operators a separate, explicit way to retire a blocked session while retaining its evidence.

**Depends on** existing control protocol. Coordinate with A5.

**Accept when** a paused, stopped, expired, replaced or incompatible report cannot launch through Start. Test the actual CLI dispatch with fake executables. A draft-only invocation never enables merge. Only explicit renewal grants more time. Duplicate Resume requests start at most one worker.

### A2. Revalidate the claim and every prerequisite

**Why.** `runner.mjs:103–136` saves a selected item before its first scope snapshot. Recovery reads the issue directly and skips selection. `workflow.mjs:149–173,294–298` can adopt changed scope or reuse a saved authorization before taking the claim. `issue-selector.mjs:18–28` extracts numbers from partial declarations.

**Change.** Record the selected issue identity, scope version and queue authorization with the pending claim. Before claiming, reload current eligibility, dependency states, competing PRs and authorization. Distinguish an interrupted transition from a new claim. Fail closed on an unbound or changed claim. Parse the full dependency declaration, rejecting ambiguous, unsupported or cross-repository references with a specific reason.

**Depends on** existing selector, scope digest and transition reconciliation. Use A5 for serialization.

**Accept when** closure, removal and re-addition by a different actor, changed approval flags, changed scope or reopened dependencies between selection and restart stop before worktree creation or worker launch. Mixed or malformed lists never silently drop edges. Valid claims resume once, including a crash halfway through a label change.

### A3. Recover local work without assuming a remote branch

**Why.** `workspace.mjs:119–152,167–180,191–242` requires an absent remote branch for local recovery, then compares it with the previous local head in `resumePush`. A second commit or update cannot satisfy both. There is also a crash window between Git commit and saving its identity. Worktree creation has a similar window in `workspace.mjs:45–54`.

**Change.** Separate local commit adoption from remote push reconciliation. Record intended branch, worktree, parent, tree and operation before mutation. Verify the resulting commit, checkout, cumulative diff and expected remote absence before adoption. Preserve ambiguous work for inspection. Keep remote ownership checks for direct delivery. Clear stale test and approval evidence on each revision.

**Depends on** existing checkpoint and Git validation. Version the new fields with B3.

**Accept when** real temporary Git tests interrupt creation, initial commit, second fix and main update before and after each durable write. Each resumes to one verified revision or an actionable safe stop. Local runs never push, reuse stale checks or overwrite outside edits. Conflicts preserve both tips and the index.

### A4. Isolate credentials and constrain data leaving each stage

**Why.** `process.mjs:13–24` inherits the parent environment. `worker.mjs:132–198` clears a short list and relies partly on instructions for filesystem restrictions. The coordinator forwards issue text, comments and failure tails to agents. Failure output and command errors can reach reports, summaries and UI through `local-checks.mjs:155–179`, `runner.mjs:33–36` and `dashboard.mjs:348–392`. The public filter in `github.mjs:11–25` covers only some formats. Loopback and profile headers distinguish tabs but do not authenticate local processes.

**Change.** Use explicit per-process environment allowlists and profile-bound credentials for Git, GitHub and Slack. Keep model authentication separate from agent shell access. Enforce filesystem isolation from other projects, credential stores and coordinator state. Supply bounded, sanitized task context and diagnostics. Separate private evidence from public summaries. Use typed errors and validate every output destination, including GitHub comments and PR bodies. Reject uncertain content. Define the trusted local OS user boundary and protect dashboard control access accordingly.

**Depends on** an inventory of required inputs per subprocess and data allowed at each destination. Do not move credentials into profile JSON.

**Accept when** synthetic markers in ambient variables, unrelated files, issue text, test output, stderr and reports never appear in agent-visible data, logs, persisted reports, frontend payloads or outgoing messages. Two isolated fixture profiles cannot read each other's files or use each other's credentials. Missing isolation prevents launch. Existing origin, destination and local-write denial tests stay green.

### A5. Give each checkout and issue one authoritative writer

**Why.** `reporter.mjs:52–103` probes a PID, unlinks an existing lock, creates a file and unlinks it again on release without checking ownership. Two starters can race. `profile.mjs:156–160` partitions by account and delivery, so profiles sharing one checkout can obtain different locks. Queue edits, detached observers and label transitions have independent read/write windows (`local-queue.mjs:49–61`, `github.mjs:140–157`, `project-sync.mjs:228–303`).

**Change.** Add an atomic checkout lock keyed by canonical Git common directory with owner-checked release and safe stale recovery. Serialize per-issue transitions across CLI, dashboard, worker, Slack and Projects. Re-read expected state under ownership, reconcile interrupted writes and reject overlapping direct coordinators for the same repository unless exclusive ownership is established.

**Depends on** canonical identity from preflight. Keep checkout ownership separate from private profile storage.

**Accept when** concurrent starts, PID reuse, stale release, alias paths, queue/remove races and simultaneous observer updates produce one owner and one consistent transition. A second independent checkout for a different project can still progress within B2 limits. Never terminate an existing worker to acquire ownership.

### A6. Require a server-enforced freshness guarantee before auto-merge

**Why.** `workflow.mjs:532–566` repeatedly checks main but sends only the head SHA and merge method. Main can move between the last read and the write. `github.mjs:231–253` accepts `unstable`, does not evaluate named remote checks and rejects every external review, even a required human approval. Optional Actions are explicitly outside today's contract.

**Change.** Keep auto-merge disabled unless the target can enforce the approved base and head together at merge time, with no bypass for the publishing identity. Define required checks and human approvals independently of Astra. Where the guarantee is unavailable, retain a draft for authorized handling. On a base change invalidate the verdict, restore draft as needed, update, recheck, retest and review. Preserve conflict stops.

**Depends on** A1, A2, A5 and a verified target policy. Requires separate authorization for any live validation.

**Accept when** a simulated main advance after the last client read cannot merge a stale pair. Missing policy, unknown or failing required checks, unresolved feedback and changed approval all block. Lost responses reconcile once. A supported fresh revision merges once, with evidence of the resulting commit on main.

## P1 — Make unattended local batches recoverable and predictable

### B1. Preserve retryable failures and finish post-merge work honestly

**Why.** `runner.mjs:148–178` deletes verified checkpoints on ordinary errors before completing blocker bookkeeping. This includes transient Docker and GitHub failures and can erase pending write evidence. Local blocked items beyond triage have no normal retry path. `resume-issue.mjs:37–55,69–86` assumes the penultimate handoff is Sol's, which fails if main conflicts after Astra approved. `workspace.mjs:247–271` records skipped or failed sync and returns. `workflow.mjs:118–146` can still mark the item merged and continue.

**Change.** Distinguish infrastructure, uncertain external writes, user decisions, code failures and policy blocks. Retain the operation and bounded retry count until reconciliation. Provide verified local retry and conflict handoff. Validate the complete review history for rebase, invalidating old approval. Record merged, issue closed and checkout synchronized separately. Default to stopping before the next issue on an unconfirmed sync and offer a safe sync-only retry.

**Depends on** A2, A3, A5. Use the existing checkpoint before expanding its schema.

**Accept when** Docker unavailability consumes no Sol fix, lost label/comment/PR responses do not duplicate writes, and retry resumes the same branch. Test conflict both before and after approval. A dirty, diverged or offline main is untouched and visibly pending. Recovery never repeats a merge. A batch with blockers reports them in its terminal outcome.

### B2. Coordinate shared credit use and bound repeated work

**Why.** `budget-monitor.mjs:9–24,90–126` correctly fails closed on invalid weekly usage and enforces the battery floor. Each process independently samples the same allowance, normally every 30 seconds. Two profiles can spend against the same reading. `workflow.mjs:254–288,448–513` resets three test fixes on each change request. At three review rounds this allows nine test fixes, two review fixes, one implementation, one triage and three reviews, **16 agent invocations** before extra main updates or interruptions. Updates have no separate count limit.

**Change.** Start with one concurrent agent stage per shared account and a fresh reading before each admission. Track account window and reset time, sample age, active reservations and per-run invocation, retry, update and elapsed-time caps. Persist counts through recovery. Make the three-fix policy explicit per review round and add a total per-issue cap. Show observed account changes separately from attributed usage. Never promise exact spend from delayed percentages.

**Depends on** A1 and A5 ownership primitives, with account scope independent of checkout scope.

**Accept when** two runners at the threshold cannot both start on the same allowance, stale or missing readings pause both, and AC power only affects battery. Synthetic tests cover resets, delayed samples, external consumption, interrupted calls and continuous main churn. The UI previews worst-case calls under configured caps and explains each budget stop.

### B3. Test process boundaries, crash recovery and safe upgrades

**Why.** Most tests exercise the workflow with substitutes. The real runner entry, worker launch, Docker recipe, state persistence and child lifecycle have the largest gaps. `run-controls.mjs:28–45` treats an unknown inactive protocol as idle. `runner.mjs:209–232` may then replace an unfinished report. The profile fingerprint excludes runtime code, bundled roles and defaults. A long-lived dashboard launches children from the current files.

**Change.** Add a disposable end-to-end harness for the real CLI and dashboard adapter using local bare Git, fake GitHub, Codex, power and Docker commands, a temporary home and denied external network. Exercise process death at durable boundaries and restart from disk. Add versioned checkpoint compatibility checks and immutable release directories. Activate an update for new sessions only. Provide inspect, migrate and rollback instructions.

**Depends on** no prior work for the harness. Add each P0 regression before its fix. Coordinate version changes with A1 and A3.

**Accept when** both modes run offline from setup through handoff or simulated merge. Unknown protocols preserve the original report and block writes. An upgrade during a run leaves the active code and role versions unchanged. Rollback restores a compatible session. Tests assert no leftover workers and no real profile, credentials, target checkout or service use. Before unattended use, test disk and container resource limits, owner identification and safe orphan detection. Leave performance tuning to C4.

### B4. Make local questions, handoffs and health durable in the dashboard

**Pilot status.** Local issue 4 superseded the earlier retry candidates. The first inbox, clarification requeue and opt-in alerts are installed. Milestone 2 addresses usability and offline access. The remaining health and integration work stays on the roadmap.

**First self-development product issue — A local inbox without Slack.** Make the private message history the source of truth for each profile. Record pickups, stage changes, test outcomes, findings, clarification requests, replies, blockers, stops, handoffs and batch summaries even with the dashboard closed. Group by issue across runs, with a separate run summary view. Import existing safe history from archived reports where possible. Show unread and needs-action counts independently. Marking a question read does not resolve it.

Persist messages through the runner's checkpoint path with stable event IDs. Project updates to the dashboard and optional notification channels from that record. Keep replies local, tied to an exact question and issue scope. Support optional macOS alerts with generic text and per-profile controls. No new service, webhook, Slack installation or GitHub write is required for local messaging. Alerts are best effort. Missing notification permission must never lose the underlying message.

**Inbox regression** — Simulate two profiles with the same issue number, two runs, a closed dashboard, a crash between persistence and delivery and a denied notification. On reopening, every recorded event appears once in its original thread with the right read state. No cross-profile content is visible. A local reply returns only that question to triage, subject to the normal queue gates.

**Why.** `dashboard.mjs:123–174,287–300,331–395` omits archived local report text and reviewed branch details. `public/app.js:641–668,975–1009` depends on the latest report. The server renders “Handoff / Local”, then `public/app.js:554–569` overwrites it with “Merge / GitHub”. A local operator can requeue without supplying an answer. Slack is disabled in local mode. A newer batch can leave the operator with no visible question or publishable revision.

**Change.** Provide a sanitized, profile-bound per-issue history with a durable inbox for questions, blockers and reviewed work. Offer a private answer tied to the question and scope, followed by fresh triage. Keep a visible delivery badge and correct stage names for local, draft and merge modes. Show branch, copyable revision, base, ordered check results, review findings, sync status, next safe action and whether publication is pending. Offer opt-in local notifications without changing remote permissions.

**Depends on** A4 safe projections and B1 outcome types. Fix labels and history lookup independently.

**Accept when** after two batches and a restart, the first question can be read and answered locally, and the first reviewed branch is still identifiable. A stale answer cannot requeue changed scope. Local mode never implies a PR, merge, Slack delivery or automatic dependency completion. Test both delivery modes, keyboard navigation, narrow views, reduced motion, stale data, failed launch and reconnect in an isolated browser fixture.

### B5. Verify project standards and require review evidence

**Why.** The bundled roles are substantive and skills are loaded from the verified base. However, `worker.mjs:97–113,142–149,201–204` checks a substring and accepts a verdict plus free text. No machine check links criteria to findings or verifies that previous blockers were resolved. `cli.mjs:32–54` verifies scripts but reads no skills. `runner.mjs:308,341–347` skips label verification for doctor yet reports labels verified.

**Change.** Parse actual skill front matter, validate required references at the base and record skill and role digests. Distinguish bundled-only roles from missing required skills. Extend readiness and review output with criterion IDs, findings, severity, locations, resolution evidence, limitations and explicit approval conditions. Bind the decision to scope, base, head, check plan and role versions. Reconcile every prior blocker. Report exactly which preflight checks ran.

**Depends on** A2 and A4. Preserve separate, read-only Astra reviews and independent Sol verification after updates.

**Accept when** missing, mismatched or edited instructions fail before paid work. An omitted blocker, unsupported approval, stale evidence or changed check plan prevents completion. Fixtures cover a valid no-finding review, weakened assertions, scope expansion and a new base changing standards. Doctor distinguishes verified, skipped, unavailable and failed checks.

### B6. Make integration writes explicit, attributable and recoverable

**Why.** With integrations configured, dashboard startup can write to Projects and poll Slack answers. Inventory refresh can change prior Slack pickups independently of the run reporting switch (`dashboard.mjs:271–281,529–542`). `reporter.mjs:191–215` calls paused runs complete and omits paused items. `slack-threads.mjs` queues unsent posts in memory. Projects reads and writes span multiple requests and the dashboard and worker observers can overlap during handover. A `pending` mirror suppresses pickup on uncertain writes (`project-ready.mjs:39–76`).

**Change.** Expose separate reporting, reply ingestion, pickup reconciliation, board mirroring and queue authorization permissions. Show active writers before startup, offer a read-only preview and bind pending messages and moves to their specific destination. Persist delivery intent, use bounded backoff and reconcile before retry. Show last success, pending, failed and ambiguous writes. Keep uncertain board moves blocked until verified.

**Depends on** A4, A5, B1. Live validation requires separate authorization.

**Accept when** read-only startup and local mode make zero integration writes. Simulated duplicate events, lost acknowledgements, permission changes, observer overlap and channel changes cannot duplicate a queue action or redirect a message. Paused, stopped, failed and completed summaries are distinct. Verify the bot's actual thread-read capability in an authorized test workspace before relying on replies.

## P2 — Simplify the platform and reduce operating cost

### C1. Separate project policy from execution

**Why.** `settings.mjs` selects global settings and test fixtures at import time. `workspace.mjs:11–25`, `issue-selector.mjs:30–50`, `local-checks.mjs:27–41,111–162` and `project-sync.mjs:101–155` embed layout, MVP rules, Expo variables, documentation paths and board vocabulary. The current support envelope is trusted, root-lockfile npm projects on macOS with main, Node 24 and local Docker. Setup and preflight also require push permission for local reads.

**Change.** Introduce a validated immutable profile passed from the entry point. Separate universal safety restrictions from optional project presets, check recipes, issue conventions, role selection and board mappings. Provide read-only local setup where possible. Detect identity, checkout, destination, state and port collisions. Keep actual values in ignored profiles. Avoid arbitrary shell commands and secret-bearing environment maps.

**Depends on** A4, A5, B5.

**Accept when** existing profiles migrate with identical check order and local permissions. A third synthetic npm layout needs no source edits or unrelated environment variables. Unknown keys and unsafe overrides fail clearly. A read-only fixture can review locally and cannot publish.

### C2. Keep controls responsive as repositories and history grow

**Why.** `github.mjs:87–97,131–133` reads all issue and PR history for each pick. `dashboard.mjs:178–218,271–303,331–343` recomputes transitive dependencies and waits on external inventory and usage for status. `issue-order.mjs` lays out those edges again. The browser polls every two seconds live. `reporter.mjs:104–145` rewrites full reports and scans archives synchronously. A remote delay can conceal a healthy local worker.

**Change.** Separate fast local status and control from cached inventory, with timestamped provider health and stale indicators. Fetch open work plus referenced closed dependencies, refresh incrementally and revalidate live before action. Cache dependency graphs per inventory version. Index issue history and coalesce activity writes while saving every critical transition immediately.

**Depends on** A2, B3, B4.

**Accept when** a fixture with over 5,000 historical records selects correctly without an unbounded scan, cycles remain visible and incomplete data never authorizes work. Benchmark the same 1,000-item chain. Target local status and control acknowledgement below 250 ms at p95 with stalled providers, reporting payload size, request counts and machine details.

### C3. Design a separate authorized GitHub App publishing handoff

**Why.** The current local path ends at a reviewed worktree. Direct delivery uses the configured login. Neither satisfies a requirement for repository-specific App publishing. A reviewed local change intentionally leaves dependent GitHub issues waiting.

**Change.** Define a versioned handoff containing repository ID, issue, scope, base, head, diff digest, check evidence, policy version and verdict. Keep the publishing adapter outside agent access. Bind its installation and permissions per target and obtain explicit publication authorization. Recheck freshness at handoff and route changed main back through verification. Observe completion before unlocking dependents.

**Depends on** A2–A5, B1, B5 and approved target contracts. A6 applies before any automated merge.

**Accept when** a fake publisher rejects cross-project, stale, edited and unauthorized requests, reconciles retries to one PR and never exposes credentials. Local review alone still performs zero remote writes. No real installation or publication is part of this plan.

### C4. Bound Docker and worktree resource use

**Why.** `local-checks.mjs:46–85,111–184` builds from manifests, archives the whole commit and runs every script in one container. Cleanup errors are ignored. A hard exit can leave containers, temporary source and worktrees behind. No explicit CPU or memory ceilings are set. Floating images and repeated builds complicate reproducibility and timing.

**Change.** Measure cold and warm build, extraction and per-script times. Record image and lockfile identities. Add resource limits, ownership labels, disk preflight, bounded cache retention and a dry-run orphan inventory. Keep network isolation during tests and lifecycle scripts disabled during install. Protect every active, dirty, conflicted, unpublished or resumable worktree.

**Depends on** A3, A5, B3. Use disposable fixtures and approved local images for Docker validation.

**Accept when** cancellation, crash, full disk and container failure produce actionable outcomes. Cleanup identifies only resources proven to belong to an ended run. No shared cache purge or automatic deletion of retained work. Publish baseline timing and resource metrics before optimizing.

## P3 — Improve maintainability and fleet visibility

| Work and rationale | Proposed change | Depends on | Acceptance |
|---|---|---|---|
| D1. Reduce change risk in the 574-line workflow, 543-line dashboard server, 1,217-line client and mixed persistence/Slack reporter | Extract stage handlers incrementally behind existing tests. Share stage metadata across UI, Slack and Projects. Separate state storage, reporting and delivery. Retain one orchestrator. | B3, B4, B6 | Transition fixtures produce the same outcomes in both modes. Every stage has a tested display and notification policy. No new workflow engine or service is needed. |
| D2. Make multi-project supervision possible from one screen | Offer an optional read-only overview of profile, mode, worker version, health, stale observations, shared allowance and blockers. Link to separately started dashboards. | A4, B2, B4, C2 | With two fixtures, one offline or paused, the overview shows independent freshness and one shared allowance. No report bodies, credentials, cross-profile actions or automatic starts. |
| D3. Establish quality and cost trends | Track sanitized stage durations, retry causes, approval reversals, test flakiness, blocked time and completed handoffs. Add operator runbooks for interruption, conflicts, credential rotation and upgrades. | B1–B5, C4 | A synthetic batch reconciles to the event history without double counting recovery. Unknown costs stay unknown. A new operator can diagnose a stalled batch and choose a safe action from the runbook. |

## Recommended sequence and release gates

1. **Inbox 2.0 next** — Build on the installed milestone 1 pilot. Use the four linked issues and the supervised release criteria above. Keep activation and publication separate.
2. **Local release gate** — Complete A1–A5 and B1–B5. Run two synthetic profiles through repeated interruption, pause, budget exhaustion, main advances, conflicts, clarification and recovery. Require zero unintended writes, zero cross-profile data exposure, zero duplicate commits or handoffs from recovery, bounded agent calls and a visible next action for every unresolved issue. Confirm Docker and UI behavior in disposable environments before an authorized supervised pilot.
3. **Direct release gate** — Keep disabled for the current projects. Require the local gate, A6 for merging, B6 for enabled integrations and C3 where an App is mandatory. Exercise remote races and denied permissions with fakes first. Only after explicit authorization validate in a dedicated test repository and workspace. Require distinct evidence for publishing and merging.
4. **Every change** — Add a focused regression, update operator documentation and run affected offline suites. Preserve existing workers and resumable evidence. Report observed results, unsupported cases and rollback steps before activating a release.

The immediate design choice is to retain the current single-machine coordinator and per-profile dashboards. Harden them before adding a shared control surface, broader runtime support or additional automation.
