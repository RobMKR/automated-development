# Automated Development audit and improvement roadmap

## Session handoff · 31 December 2026

**Start here.** GitHub `main` reached [`3f87985`](https://github.com/RobMKR/automated-development/commit/3f879855134103bebabf589bb62facf4f08a8f8d). The installed coordinator and the independent self-development clone both remained on `1acdf33`. **Installation is pending.** Check both revisions again before acting. This plan grants no permission to install, resume, queue or publish work.

| Change | Delivered | Deployment at handoff |
|---|---|---|
| [PR #8](https://github.com/RobMKR/automated-development/pull/8) · `1acdf33` | Supervised bootstrap, local Inbox, private replies, macOS alerts, bounded reviews and stable message IDs | Installed locally. The operator confirmed separate notifications for both application profiles. |
| [PR #9](https://github.com/RobMKR/automated-development/pull/9) · `b104844` | Local workflows #14 and #15 delivered offline viewing, compact conversations, unread filtering and confirmed bulk reads. The final fixes at `b1bb25d` covered stale confirmations, offline controls, unread hints and revision search. | Merged. Awaiting local activation. |
| [PR #11](https://github.com/RobMKR/automated-development/pull/11) · `68072c4` | Added required automated, browser and security checks to the repository's CI. | Active on GitHub. |
| [PR #10](https://github.com/RobMKR/automated-development/pull/10) · `3f87985` | Local workflows #16 and #17 delivered the New Project Wizard and consistent Git revision checks. Integration and review fixes are recorded below. | Merged. Awaiting local activation. |

### How to continue

1. **Reconcile the installation before the next self-development run.** The installed code predates the wizard and offline viewer. After explicit installation approval, inspect both checkouts, worker locks, running dashboards, unfinished checkpoints and local edits. Preserve the private profiles, state, receipts, review budgets, reports, branches and worktrees. Record the rollback revision. Compare the actual candidate with the reviewed code and check CI on that revision. Advance both baselines together when idle. Avoid resetting a dirty checkout or reapplying the historical Inbox patch from the README.
2. **Verify the upgrade without starting a batch.** Run the project and Chromium suites on the candidate using disposable data. Confirm independent histories, read receipts, pending questions and saved notification preferences for the two application profiles and self-development. After activation, the operator can use [offline viewing](README.md#view-local-inbox-history-offline) on each free profile port. Opening a connected dashboard can contact services or trigger recovery. Keep native test notifications and real project registration separate from fixture testing.
3. **Then prioritize visibility.** Start with [#5](https://github.com/RobMKR/automated-development/issues/5) so an operator can locate a running workflow and its commits. Follow with [#3](https://github.com/RobMKR/automated-development/issues/3), [#6](https://github.com/RobMKR/automated-development/issues/6) and [#4](https://github.com/RobMKR/automated-development/issues/4). Recheck the acceptance criteria for open issues [#1](https://github.com/RobMKR/automated-development/issues/1) and [#2](https://github.com/RobMKR/automated-development/issues/2) against PR #9 before scheduling more implementation. Local issue #17 was the last workflow. No successor is authorized.

### Operating decisions

- Keep the tool project-agnostic. The two application profiles and self-development use local delivery, with merging, Slack and Projects off. Their configured ports are private settings. A port number alone does not prove that a dashboard is running. Preserve the separate installation and any target-specific GitHub App publishing requirements. Keep private paths, profile data, reports and screenshots out of Git.
- Investigate improvements proactively with disposable projects and isolated desktop and phone previews. Capture UX evidence and turn reproducible problems into scoped issues. The operator prefers launching dashboards from Terminal. Ask before using a personal browser, connecting a new service or publishing target changes.
- Get explicit authorization for each workflow start or resume. The recent supervised runs used one issue, 60 minutes and a 30% weekly reserve. Confirm the budget each time. Sol uses high effort and Astra medium. Signed-in Codex and public test dependencies may require network access even with local delivery. Multiple profiles share the account allowance. Keep independent review, publication, merge and local activation separate.
- Local issue numbers and GitHub issue or PR numbers are independent. Local self-development commits live on branches in the independent checkout. A dashboard can be closed while the runner continues. An old **Human review required** entry records the event at that time. Check later release evidence before repeating work.
- To locate work without launching a dashboard or worker, use these read-only commands from the coordinator checkout for the default self profile. The branch log includes historical attempts. Inspect the relevant branch and the private report for the actual outcome.

```sh
git status --short --branch
git rev-parse HEAD
node --input-type=module -e 'import fs from "node:fs"
for (const file of fs.readdirSync(".profiles").filter(f => f.endsWith(".json"))) {
  const { port, delivery } = JSON.parse(fs.readFileSync(".profiles/" + file, "utf8"))
  console.log(file.slice(0, -5), port, delivery)
}'
git -C .profiles/self/checkout rev-parse main
git -C .profiles/self/checkout log --branches='codex/automated-*' --oneline --decorate -12
```

**Keep both prototypes archived.** `codex/archive-inbox-2-dashboard` (`63d361b`) and `codex/archive-receipt-13` (`0d822a9`) preserve earlier experiments. Reuse isolated scenarios as tests. Neither branch is a release candidate.

**GitHub merge lesson.** The first merge attempt for PR #10 reported three missing checks even though the earlier CI run passed. GitHub showed the branch was behind. The required checks apply to an up-to-date branch. Sync with current main, inspect the delta, recheck the exact head and merge only after all three jobs pass. An empty combined commit status can coexist with successful GitHub Actions check runs. Check [CI](README.md#continuous-integration) and branch freshness directly.

## Milestone 3 — New Project Wizard (merged)

**Goal.** Register a trusted GitHub project from a fresh installation, without editing JSON or memorizing setup flags. Keep one installation and one dashboard per profile. Local delivery is the default. GitHub reads and signed-in Codex still require connectivity.

### 3a · Workflow #16 · Original acceptance criteria for guided setup

1. **Choose a project.** Offer a local browser wizard that works before any profile exists. Let the operator choose a trusted local checkout and confirm the GitHub repository. Check both origin URLs, GitHub identity, access, default branch and the exact remote revision. Explain missing prerequisites and unsupported or empty repositories.
2. **Detect checks.** Inspect the root npm manifest and lockfile on verified main. Suggest the framework, ordered existing checks and optional PostgreSQL. Let the operator revise the selection. Require at least one test or check. Never execute project code during discovery.
3. **Review settings.** Suggest a unique profile name and available loopback port. Explain local, draft PR and auto-merge delivery, including explicit consent for direct, public and merge permissions. Surface notification options and recommended first-run limits of one issue, 60 minutes and 30% weekly reserve. Keep integrations and merging off by default.
4. **Verify and launch.** Revalidate the reviewed settings before creating one private profile. Never replace existing profiles or share another project's state. Explain failures and allow correction. Hand off to the correct dashboard with a distinct operator action. Opening the wizard or saving a profile must never start or resume a run, initialize remote labels, publish changes or send alerts.
5. **Prove the flow.** Test a first profile and a second independent profile, conflicting names and ports, stale repository data, cancellation, failures and retries. Exercise keyboard navigation, focus, validation and responsive layouts in Chromium. Use disposable data and simulated integrations. Document startup, limitations, verification and rollback. Retain the CLI setup path.

**Workflow #16 stopped for architecture review.** The local candidate `398d3fa` passed 226 tests and the Chromium suite. Astra closed five findings and withheld approval on W16-R06 at the three-review limit. The run took 32 minutes of 60 and finished with 76% weekly usage remaining against a 30% reserve. This was a design stop. The next workflow narrowed the scope to revision consistency.

**Decision for W16-R06.** We kept the wizard scope fixed and split out one change to align inspection, verification and test snapshots. The original candidate ignored Git replacement objects during inspection, while ordinary Git reads could use them. In two disposable checkouts the wizard saved a profile for one manifest and the runner's read and archive commands returned a different manifest at the same commit ID.

- Reject replacement refs at inspection and immediately before save with an actionable error. Use one consistent policy for reading the verified commit through the runner, including after registration. Leave the operator's Git refs untouched.
- Test a replacement present at inspection, one added after review and one added after registration. Verify that ordinary checkouts still work and that the verified manifest matches the test archive.
- Reconcile the two shared files with PR #9 and test the combined revision separately from the local candidate.

### Workflow #17 · Consistent Git revisions

**Local review outcome.** Astra closed W16-R06 on local commit `11b4feb091981ece8c8b7006f87088a04083e7dc` and confirmed that the other five findings remain closed. All 232 tests and the Chromium suite passed. The wizard rejects replacement refs before registration. Later coordinator Git reads use the original objects even if replacements appear after registration. Use a trusted checkout and avoid concurrent changes during setup.

### Integration and verification

After PR #9 merged, the conflicts in `profile.mjs` and `dashboard-check.mjs` were resolved together in `687f221`. The integrated wizard and Inbox passed 239 tests and Chromium. Independent review then led to two additional commits.

- [`5065051`](https://github.com/RobMKR/automated-development/commit/5065051085d250a80cd7b06f5b5459bcef437cb3) addressed seven findings. Publish complete private profile files atomically. Reject duplicate bootstrap names and browser-blocked ports before reservation. Make Back retryable after a lost response, preserve newer reviews across stale tabs, exercise both registration paths under a held lock and explain completed sessions. Only the exact original Save can replay.
- [`1db9ce6`](https://github.com/RobMKR/automated-development/commit/1db9ce629dded8497c8304de7809c2120f3a975f) fixed one more case found on re-review. A premature `--bind` no longer reserves an unused name. Tests cover a matching draft, wrong port and duplicate binding. **249 tests passed** with none skipped, plus Chromium, two-profile setup and Git consistency checks. Tests used fictional repositories and simulated GitHub responses. Live onboarding remains unverified.
- Updating the PR branch to `b123b48` added only the CI workflow and README changes from main. All three checks passed [before merge](https://github.com/RobMKR/automated-development/actions/runs/52958467127) and [on merged main](https://github.com/RobMKR/automated-development/actions/runs/52958715361).

Use [guided registration](README.md#guided-registration) for an existing trusted npm project with committed main and a root lockfile. The wizard needs signed-in GitHub access to both repositories. Registration, verification, launching the dashboard and starting a run are distinct operator actions. Use [supervised bootstrap](README.md#supervised-self-development) for the tool itself. The legacy flag-based setup lacks the wizard's identity check for another clone of the automation repository. Add parity tests before extending that setup path.

### 3b · Later onboarding work

Extend detection beyond supported npm projects, add guided integration setup, and design a separately authorized path for empty repositories. Review the proposed architecture, initial tests, documentation and backlog before creating or publishing any scaffold.

## Milestone 2 — Stop repeated reviews and give inbox messages stable IDs

**Status.** The installed version includes the review safeguards and stable IDs from PR #8. PR #9 merged the offline viewer and conversation controls. Keep historical imports separate from changes to new message creation and presentation.

Local Inbox 2.0 workflows #5–#13 produced 78 commits and 51 Astra code reviews without an approved release. Replacing an issue gave the same work another review budget. Meanwhile, restoring an earlier event could change the position of every later message. This led to the shared review budget and persistent message IDs. Keep both invariants under regression tests.

### 2a · P0 · Bound repeated reviews (installed)

**Installed behavior.** The [local review guard](README.md#review-limits-for-local-issue-files) persists the decision before the next worker launches. Preserve the entire profile state, including `review-budgets.sqlite`, the per-change records, checkpoints and dated archives.

- Give each change a durable ID within its profile. Carry it through pause, recovery, requeue and explicitly linked replacement issues. Track the agreed acceptance criteria, revisions, open and resolved findings, attempts and elapsed time together. Use `continues` with the predecessor number for a genuine continuation. Unlinked numbers are independent, even when titles match. Never create a new number just to bypass a stop.
- Have Astra identify the affected acceptance criterion, failing scenario and evidence for each blocker. Compare these across rounds even if the wording or finding number changes. Separate newly discovered improvements from release blockers. A correctness, privacy or safety regression still blocks release.
- **Enforced limits.** Stop when the same blocker survives two attempted fixes or Astra requests changes three times. Per change, allow at most four Sol fixes, two main updates and twelve worker calls. Test fixes also count toward the four and remain capped at three per round. Enforce the earliest applicable limit, including configured rounds, time, battery and the 30% weekly reserve.
- Save one **Architecture review required** outcome with the last tested commit, checks, unresolved examples, elapsed time and a recommended smaller change or design revision. Show this reason ahead of the batch stop condition. Release the runner lock. Never automatically retry, open a successor or turn the stop into approval.
- The stopped change and linked replacements stay blocked. A redesigned change requires a recorded decision, revised scope or approach, an explicit new budget and operator authorization. Retain the earlier history. A fresh independent review of the exact passing commit and separate installation approval remain mandatory.

**Accept when** a simulated replay of #13 stops by the third request for changes, before another Sol fix or Astra review. A repeated blocker stops work after two unsuccessful fixes even across a restart and a linked issue. Test a changing list of blockers, repeated saves, a stricter configured cap and a successful review. Assert the exact worker call count, one durable explanation and zero launches after the stop.

### 2b · P0 · Assign permanent message IDs at creation (installed)

**Installed behavior.** New runs persist versioned run, attempt and message IDs with their source. An in-flight legacy run keeps its format. Older coordinators cannot discover the new archive filenames after rollback. Publish to Inbox and optional notifications only after persistence. A resumed session gets a new control token and retains its saved identities.

- Give a running stage, its result, a question, a reply, an interruption and a run summary separate IDs. Reuse an ID when enriching or replaying the same message. Give a genuine retry or a different revision its own identity, even with identical text and timestamps. Keep a message's ID independent of array position, display text, counters and clock precision.
- In `inbox.mjs`, deduplicate checkpoint and archive copies by profile and message ID. Use that identity for read receipts and dashboard selections. Validate the whole selection before writing. Reject stale or conflicting ownership, leave concurrent arrivals unread and keep pending questions independent of read state.

**Accept when** two profiles with the same issue number remain isolated. Insert two missing starts, rotate an archive, pause, resume and restart. Existing messages keep their identities and read states, a repeated save creates no duplicate, and a new retry starts unread. Simulate a crash after persistence and before delivery. Reopening history must never resend old alerts.

### 2c · P0 · Isolate compatibility with older history

Older records still require separate regression coverage. Route records without IDs through a separate legacy reader. Preserve original reports and receipts. Match old receipts only when the evidence identifies one compatible owner. Leave ambiguous messages unread and explain the uncertainty locally. Keep legacy matching out of the writer for new messages.

**Accept when** mixed old and new histories work in either import order. Cover missing revisions, mixed timestamp precision, conflicting pauses and stops, single and bulk reads and a cold restart. Reuse the #13 regression examples with fictional data. Historical guesses must never move a receipt to a new message. Review legacy changes separately from new message creation.

### 2d · P1 · Deliver Inbox 2.0 in independent changes

An operator coming back to the Mac should be able to tell what finished, what needs attention and what to do next, even with all services disconnected. Keep one dashboard per profile and use the existing private history. Preserve the installed inbox and all recovery, reply and approval safeguards.

#### What we observed

The installed inbox preserved earlier batches and both profiles delivered generic notifications. In an isolated desktop and 390 px mobile review, a 15-message thread had 16 read buttons. Long revisions pushed the conversation down the screen. Reviewed, blocked and waiting runs all led with “Issue limit reached.” A port alone required memorizing the project mapping. Opening local history without service access required a temporary server.

#### Delivery order

PR #9 covers the first two rows. Check the remaining rows independently. Keep history migration separate. The offline viewer can save read receipts and alert preferences. A confirmed profile-wide read includes unloaded pages, has no undo and may partially complete after interruption. Check the remaining unread count before retrying.

| Priority | Feature | What must work |
|---|---|---|
| Merged | [1 · Offline dashboard](https://github.com/RobMKR/automated-development/issues/1) | One documented `npm start -- --profile NAME --offline` command opens Inbox on loopback. No remote reads, account checks, target access, recovery, worker launches or notification delivery. The server permits local history, read receipts and private alert preferences only. Clarifications remain visible. |
| Merged | [2 · Conversations and unread controls](https://github.com/RobMKR/automated-development/issues/2) | Compact, accessible threads name Sol, Astra, coordinator or operator when known. Show meaningful safe summaries, distinct outcomes and expandable details. Preserve search, drafts and keyboard focus. Include an unread filter and explicit bulk read across pages that leaves concurrent arrivals unread and questions pending. |
| P1 | [3 · Run outcomes and navigation](https://github.com/RobMKR/automated-development/issues/3) | Lead with the outcome, explain blockers and the next safe action, then show the stop condition. Link runs and threads in both directions. Distinguish a review from human acceptance or installation. Include elapsed time and observed weekly allowance change in percentage points when trustworthy. Never infer a bill or per-run cost from a shared account. |
| P1 | [4 · Project names in alerts](https://github.com/RobMKR/automated-development/issues/4) | Use an optional short, locally configured name for each profile, with port fallback. Preserve existing fingerprints, preferences and read receipts. Keep lock-screen text generic. No notification on reading historical events. |
| P1 | Local progress dashboard | Show active time separately from paused time, commits, completed features, remaining work, reviews used and remaining, blockers and the next decision. Distinguish built, tested, independently approved and installed. A resumed run must count once. Opening this view starts no work. |

### Supervised release criteria

- Keep self-development runs and private evidence local. Publishing a reviewed tool change is a separate action. Keep Slack and Projects disabled on these profiles. Preserve the 30% weekly reserve for any separately authorized run.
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

## Milestone 4 · Supervised reliability and operator visibility (next)

Reproduce the original P0 findings against the merged revision before creating implementation tasks. Bootstrap and PR #8 already changed parts of A1–A5 and B1–B5. Record each remaining failure with a disposable fixture, expected behavior and a bounded change. Keep unattended operation disabled.

- **Watching a run (#5).** Show whether a dashboard is actually listening, how to follow a detached run, the stage, last activity, remaining allowance and time, reviews versus test retries, and the last local commit. Opening status must never launch work or recover a batch. Test with the dashboard closed, before the first commit and after interruption.
- **Outcomes and navigation (#3).** Clicking an issue number or title should open the matching local detail or authorized issue link. Keep the disclosure control separate. A reviewer should be able to follow a run to its thread and back, identify the blocker or next action, and distinguish a tested change from one approved, published or installed.
- **Phone usability and notifications (#6 and #4).** At 390 px, check that the read action looks actionable, labels survive missing symbol fonts and the next action stands apart from timing and counts. Add an optional private profile label to generic alerts, retaining the port fallback. Replaying history must never resend a banner.

**Milestone 5** adds versioned activation and rollback before unattended use. Keep the coordinator and per-profile dashboards until isolation, recovery and shared usage gates are demonstrated.

## Original audit baseline · `3b0af1d`

The following evidence, code locations, test counts and gap descriptions refer to the original audit. They are historical. Use the handoff above for deployment status and the acceptance criteria below to reassess outstanding work.

### What worked at audit time

The coordinator owns Git writes, calls Sol and Astra separately, runs checks on an archive of the commit, and ties passing results to the head and ordered scripts. On a detected advance of main, the workflow invalidates results, updates the branch, asks Sol to verify it, tests again and requests fresh review. Real Git tests cover repeated advances and conflicts without overwriting the worktree. Preserve those invariants.

The local adapter rejects GitHub writes and projects private state onto issues. The direct adapter checks repository identity, author, branch, PR content and handoff history. The dashboard uses loopback, origin checks, a profile fingerprint, safe text rendering and distinct timestamps for agent activity and runner health. Slack checks the destination and designated responder. These are useful boundaries to build on.

| Operator goal | Current assessment | What changes the decision |
|---|---|---|
| Supervised, local review | Useful for a trusted target. Inspect interruptions and handoffs manually. | A1–A5, B1–B5 |
| Two unattended local queues | Defer. Different ports and state directories do not coordinate account usage or enforce credential isolation. | Local release gate below |
| Direct draft publication | Separate opt-in for eligible repositories. The configured projects require a publishing bridge that is absent. | Local release gate, B6 if enabled, C3 where required |
| Unattended merge | Defer. Client-side checks leave a final race with main. Required external reviews are incompatible with the current gate. | Direct release gate below |

### Evidence and scope at audit time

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

**Progress.** Milestone 2a delivered a cumulative change budget for local self-development. Shared-account scheduling remains here at P1.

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

**Progress.** The installed Inbox supports clarification requeue, stable IDs and opt-in alerts. PR #9 added offline viewing and conversation controls. Broader health, progress and integration work remains open.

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

1. **Milestone 4** — Reconcile installed and merged versions under separate approval. Recheck the original P0 failures, then prioritize run visibility, outcomes, mobile usability and named alerts. Keep legacy history changes isolated. Prove versioned activation and rollback in Milestone 5 before unattended use.
2. **Local release gate** — Complete A1–A5 and B1–B5. Run two synthetic profiles through repeated interruption, pause, budget exhaustion, main advances, conflicts, clarification and recovery. Require zero unintended writes, zero cross-profile data exposure, zero duplicate commits or handoffs from recovery, bounded agent calls and a visible next action for every unresolved issue. Confirm Docker and UI behavior in disposable environments before an authorized supervised pilot.
3. **Direct release gate** — Keep disabled for the current projects. Require the local gate, A6 for merging, B6 for enabled integrations and C3 where an App is mandatory. Exercise remote races and denied permissions with fakes first. Only after explicit authorization validate in a dedicated test repository and workspace. Require distinct evidence for publishing and merging.
4. **Every change** — Add a focused regression, update operator documentation and run affected offline suites. Preserve existing workers and resumable evidence. Report observed results, unsupported cases and rollback steps before activating a release.

The immediate design choice is to retain the current single-machine coordinator and per-profile dashboards. Harden them before adding a shared control surface, broader runtime support or additional automation.
