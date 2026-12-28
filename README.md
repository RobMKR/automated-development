# Automated Development

Run a GitHub issue queue from a Mac. Astra checks the scope, Sol implements in a separate Git worktree, Docker runs the target project's npm scripts, and Astra reviews the result. The dashboard shows the current stage, recent actions, elapsed time, checks, review rounds and remaining weekly usage.

**Already have local profiles?** [Open saved history](#open-local-inbox-history) or see the [historical installer](#historical-installer-for-inbox-10). For a new project, see [Quick start with GitHub](#quick-start-with-github).

## Open local Inbox history

With Inbox 2.0 installed and Node 24, run this from the automation checkout. Replace `NAME` with a configured profile.

```sh
npm start -- --profile NAME --offline
```

Open the printed `http://127.0.0.1:PORT` on this Mac. **Offline Inbox** identifies intentional local viewing. Stop the server with Control-C in its terminal. If the disconnected banner appears, restart the same command to reconnect. Each tab reconnects only to its original profile and mode. If a connected server takes over the port, the offline tab keeps its last snapshot and stays disconnected. To switch modes, open the new server address deliberately.

This view supports local delivery without Slack, including GitHub-backed queues and activated self profiles. The target checkout may be missing. History comes from private saved records. An empty Inbox is valid. The server skips checkout and account checks, queue access, external polling, recovery, runners and native alerts. A separately running worker can still add messages and send enabled alerts. Only read receipts and local alert preferences are writable. For a pending question, stop the viewer and restart with `npm start -- --profile NAME` when connected. Normal startup checks the checkout, can contact services and may resume eligible interrupted work. Open the current question in Issues and use the private reply form.

Offline startup requires a regular, single-link profile file in the original `.profiles` directory. The viewer verifies the opened file's identity and size before reading it. It creates missing history directories one level at a time inside verified parents. It checks the private state directory and its parent on every request. If either moves or becomes a symbolic link, stop the server and restore the original directories before reopening the profile. A cached page cannot authorize access to replacement storage.

### Read conversations and runs

- Issues group messages by number. Each page reads in time order. Older events, reports and interruptions recorded to the second keep their saved times. Existing read receipts still apply when these entries appear. Messages at the same instant retain checkpoint order within a thread. Use the earlier messages and history controls to reach older entries. Search covers loaded history. **Unread only** filters issues, messages and runs independently of pending questions. Opening a thread leaves its read state intact.
- Use a row's read control, mark the displayed page read, or confirm **Mark entire inbox read**. The last action covers all issues and runs in this profile, including other pages and entries outside search results. All three controls check the displayed history version before saving receipts. If an archive arrives or history changes before submission, refresh and select the messages again. After an interrupted write, refresh and retry the remaining unread entries. Only valid saved receipts count. A damaged receipt or a directory in its place leaves that message unread. If a history link fails, reconnect and try it again. Return keeps your last successful navigation. Later arrivals keep their own unread state.
- A matching summary and result share one row when an archive and the current checkpoint overlap. If the first saved check omits its revision, matching issue and CI revisions and a compatible verdict can identify it at either timestamp precision, including after a pause or stop in a later round. An update, conflicting revision or new attempt ends inference from current CI. A matching archived start can still supply the revision after a fix clears CI while that archive remains available.
- Older reports can append a whole-second result to an earlier running start with both revisions missing. Inbox can recognize a read summary by its saved start, revision and verdict while leaving the result’s revision blank.
- When an archived summary and the first check identify different revisions, each has its own read state. New individual and bulk reads follow the revision even if the older archive arrives later. Some older receipts record only a shared fallback position. When revisions conflict, Inbox applies that legacy receipt to the archived summary. If the receipt originally belonged to the newer revision, you may need to mark that revision read again.
- A pause or stop can record the first result of a check. When an earlier start reappears after pickup or planning, Inbox matches the interruption at its original position. Each event can use seconds or milliseconds, even when both retry counters advanced. A read interruption with only a saved CI verdict keeps its read state when a compatible resume first records the result, including after repeated pauses or stops. A restored start can also supply a missing revision for an already read interruption. Inbox and Activity show one result at the first event that recorded it. If the interruption changes timestamp precision on the same known revision, Inbox shows the replacement once.
- A saved interruption and its restored start share one row even while both events still lack a detailed result. This also applies to later rounds with matching counters or a verified advance before a fix. When a whole-second pause or stop follows an archived running start, the first millisecond retry starts unread. The earlier check keeps its archived revision and receipt after a fix clears CI, even if the retry has only a saved verdict. If the retry appeared before the start was restored, Inbox counts the compatible pair once when matching that retry and still checks its revision, time, counters and result.
- When you read a recorded failure on an interruption or its restored start, the receipt includes the failure category. A different failure starts unread even before archive import. A receipt saved on a summary alone can match any failure category for that execution because the summary records only pass or fail.
- A revision recorded at the start stays visible after a fix clears CI, including on later checks. If a check omitted its revision, the checkpoint can restore it directly or a matching archived start and saved CI can supply it while the archive is available. When the checkpoint changes, Inbox reloads the same run’s archive before matching revisions. The read state follows the recorded execution when the revision appears. A later check after a fix or update retains its own read state.
- If an archived CI summary and the checkpoint disagree on retry counters at the same first start, Inbox shows the recorded result once. The conflicting summary cannot supply a missing revision or a read receipt. Two explicitly different revisions still appear separately.
- New check receipts use the available revision, outcome and saved start evidence within the run and issue, including for later rounds and retries. A change in start position, time, status, round, review round, fix count or pass/fail outcome can leave a replacement checkpoint unread even on the same revision. When overlapping records contradict each other for that revision, Inbox shows the checkpoint and ignores ambiguous older receipts. A summary without a local event has only the saved revision and verdict to match. Older position-only receipts and attempts with identical surviving evidence can share a read state.
- A failed check can advance both retry counters before a pause or stop. If an earlier revision passed and the resumed revision failed, the failure keeps its own receipt as the counters advance. The failure can first appear on a later resume. If a later check records its revision at the start, Inbox keeps that revision after a fix clears the saved summary. This includes a failure first recorded on a pause, stop or resume that omits the revision. Reading the failure leaves the earlier pass and a new retry unread.
- Receipts saved before the interruption, during it or on resume still apply through repeated pauses and stops. If the installed reader skipped a whole-second start, a read summary or resume keeps its message ID when the failure is restored. At fix entry the saved failure keeps its receipt even if the resume has no result. Once the fix clears CI, the earlier failure needs a recorded result or an archived summary to stay visible. When both counters advanced at the interruption, a matching failure copied onto resume still counts once. If that resume first identifies the revision, the original failure keeps it after CI clears. A retry after the fix has its own receipt even if it fails the same way.
- When a check exhausts the available fixes, Inbox shows the failure once. The Coordinator's exhaustion report and the matching **Work blocked** transition share one read control, separate from the failure. A failure can first appear on the running event, pause or stop before a resultless resume. Inbox pairs the notice with the block only when the completed check and recovery agree on the attempt and have no conflicting revision evidence. If an archive ends with the report and the checkpoint records the transition, reading either notice marks the single blocker read. This also works for older failed events that omit the revision when saved CI and the timed exhaustion report agree on the current revision. If the check records a conflicting revision, the two notices stay separate. A matching Coordinator exhaustion report timed between the running event and the block identifies the blocked revision when the transition omits it. Inbox then shows one **Work blocked** row with general verification guidance and keeps the report independently readable. Earlier blockers keep their own controls.
- After a fix or update, a new revision with saved CI and a local running event appears even while its detailed result is missing. If the issue and saved CI agree on a revision that differs from the earlier recorded check, Inbox uses the first local run of the matching attempt to identify the new revision. When a resume starts a new round after copying a pending failure, the copy stays with the earlier check. The new round starts unread even if it fails the same way. Its read control stays independent through repeated pauses, stops, review and entry into a fix. The detailed result replaces the summary and keeps its receipt, including when a later resume of the same attempt first records the revision.
- When a resume omits its revision, reading its saved summary applies to the revision identified by CI. Changing that revision starts a fresh read state even if the verdict stays the same. Inbox also saves a recovery receipt for a matching detailed result that later loses all revision evidence. This receipt cannot mark another known revision read. After CI clears, Inbox and Activity keep both recorded results even when they match. The resumed check loses its revision label if saved CI was its only source. Legacy copies of results on interruptions can leave the execution boundary ambiguous.
- A retry in a new round starts unread even when its revision is the first one recorded after a pause or stop. If the older check lacks a revision, opposite outcomes can still distinguish the two checks. Matching saved CI can identify the resumed check before its detailed result arrives. The revision may first appear on an intermediate resume and the failure only after both counters advance. The failure keeps the first compatible resume's receipt after CI clears. When only opposite outcomes distinguish the attempts, a revision on a resultless resume alone cannot identify a later result that omits its revision. Inbox leaves that label blank until the result records its revision or matching CI returns. Pauses and stops can repeat before and after the counter change. A fix, a conflicting revision or a new retry ends that search. The earlier revision stays unknown.
- Older summaries sometimes lack a visible check event. An initial pickup, scope check or implementation can precede that first check. A fix, update or previous execution ends that initial sequence. If a legacy record lacks revision and attempt evidence, identical executions can be indistinguishable. Consult the private report to confirm which checks ran.
- Resuming work keeps a previously read pause or stop message read. A pause, stop or block shown only in the current issue status has its own read control. Each recorded resume starts a new read state for status-only interruptions. A generic receipt from before a recorded resume cannot mark a later interruption read. Older receipts without an identifiable boundary may require marking that message again. Each recorded interruption and the completed run have separate receipts.
- If a saved blocker belongs to a different stage or attempt, Inbox gives it general checkpoint guidance and shows the current block separately. When the blocked event omits a revision or attempt counter, Inbox checks the immediately preceding running event for compatible evidence in the same stage. Two review attempts on different revisions have independent read controls even if only the current status records the second block.
- Runs show the recorded result and next step before the stop condition. For pauses and operator stops, the condition can show **Paused at checkpoint** or **Stop requested**. Missing or unrecognized reasons appear as **Unavailable**. Local review and human review are separate outcomes. Both require a separate decision on installation or publication.
- Follow an issue number to its thread or use **View run** to inspect the batch. **Return to previous view** restores search, unread filtering and reading position, even after using **Newest** or paging through earlier messages. It focuses the link you clicked or activated by keyboard. If new messages arrive while you're away, Return loads history through the oldest entry on the saved page so you can resume reading with the surrounding rows in view.
- Inbox and Activity show the recorded outcome for implementation and review reports. Even short report bodies stay private. Inbox shows a short revision when available. Open **Details** for the full revision or longer check evidence. A local check result beside a revision applies to that exact commit. Issue totals cover all recorded checks for that issue in the run. Older archives can lack the link between checks and commits. Inspect the private report for the original findings.
- A blocked issue directs you to the check report only when the local verification stage retains a failure for the current revision. Earlier failed checks stay in the thread. Blockers from earlier attempts and notices that cannot be tied to the current attempt direct you to the private checkpoint before retrying.
- Dates use the browser's local time. Elapsed wall time spans the saved start and finish or pause, including intervening waits. The weekly allowance figure is an account-wide observation in percentage points between valid readings in the same reset window. Other work may affect it. Per-issue cost cannot be inferred. Missing dates, single samples, old checkpoints, resets and inconsistent readings can leave metrics blank.

### Label this profile and verify alerts

In **Inbox → Local name**, enter up to 28 ASCII letters or digits, starting with a letter. Use single spaces or hyphens between words. Choose a neutral label such as **Cedar 7** that is safe on a lock screen. The server rejects security-sensitive terms and recognized credential prefixes. If an older saved name fails validation, the dashboard shows the port and disables delivery. Save a valid label and enable alerts again to resume delivery. Save an empty name to restore **Port PORT**. The private preference sits beside history and preserves profile identity, receipts and alert opt-in. Existing boolean settings still work.

macOS alerts start disabled. Enable them separately per profile in Inbox. Only new saved events from connected work can send a generic banner. Browsing, polling and reopening history never replay alerts. To verify on a Mac, check notification permissions and Focus, then observe the title on the next authorized completion or input request in Notification Center. If permission is denied or the platform lacks support, the event stays in Inbox. Turn off delivery with the same checkbox.

## Historical installer for Inbox 1.0

The archived walkthrough below targets the earlier installation and port-only titles. Use the startup instructions above with an approved Inbox 2.0 installation.

## Install the reviewed inbox offline

Install the code **once** in the standalone automation checkout. Enable alerts **separately** for each profile. This walkthrough uses two existing profiles on one Mac.

| Profile | Dashboard port | Expected notification title |
| --- | --- | --- |
| `api` | 47832 | Automation · Port 47832 |
| `mobile` | 47833 | Automation · Port 47833 |

These steps use local files and macOS only. Leave the dashboards closed. Local delivery still reads GitHub for GitHub-backed queues, and a dashboard can check Codex usage or resume interrupted work. Skip setup, verify, doctor and dashboard startup during this offline walkthrough.

### 1. Check the existing installation

Use Terminal with Node 24 and Git. Run the blocks in order in the same shell. Adjust the first path if you installed the tool elsewhere. Wait for all workers using this checkout to finish, then quit any dashboard servers with Control-C in their own terminals. Closing a browser tab alone leaves its server running.

```sh
cd "$HOME/www/automated-development"
node --version
git status --short
node --input-type=module <<'NODE'
import { existsSync } from 'node:fs';
import { loadProfile, statePath } from './profile.mjs';
for (const name of ['api', 'mobile', 'self']) {
  const p = loadProfile(name);
  const locked = existsSync(statePath(p) + '/runner.lock');
  console.log(name, p.port, p.delivery, locked ? 'check runner lock' : 'no runner lock');
  if (locked || p.delivery !== 'local' || p.merge || p.project || p.slack)
    throw Error('Stop and inspect ' + name + ' before continuing');
}
NODE
```

Check that the ports match your profiles and that all three lines say `local` and `no runner lock`. Stop on any error. Inspect any lock before continuing. Never delete a lock to force an update. Keep the existing bootstrap edits, including untracked files. The approved patch builds on them.

### 2. Verify and apply the approved patch

This example uses the local self-development pilot at revision `561dd2e3f61441fc2f0c2fcd2c9c3ead9eb41cb2`. Its [review report](.profiles/self/inbox-pilot.md) and patch are private, Git-ignored files on the reviewing Mac. A fresh clone will lack them. If you already have `inbox.mjs` installed, skip the patch and continue at step 3. If the patch is missing, stop and locate the approved artifact.

```sh
patch_file=.profiles/self/inbox-561dd2e3f6.patch
expected=198da32c5348b6c6a8c7ee85a85acffc9c55c6f819d45f0a6aff784d2de4a46f
printf '%s  %s\n' "$expected" "$patch_file" | shasum -a 256 -c - &&
  git apply --stat "$patch_file" &&
  git apply --check --whitespace=error "$patch_file"
```

Expect `OK`, a summary of 15 files and no errors. This only previews the update. If a check fails, leave the checkout alone and compare it with the review report. When ready, run the following block to change the working files. It leaves both target repositories, the Git index and your profiles alone.

```sh
printf '%s  %s\n' "$expected" "$patch_file" | shasum -a 256 -c - &&
  git apply --whitespace=error "$patch_file" &&
  git apply --reverse --check "$patch_file" &&
  node --check inbox.mjs &&
  git status --short
```

The reverse check confirms the patch is present without undoing it. You should now see `inbox.mjs` and `inbox.test.mjs`. No dependency installation, commit, push or target checkout change is needed.

### 3. Configure alerts without starting a dashboard

Paste this function once in the same Terminal window. It uses the installed inbox code and selects exactly one profile per call. The function disappears when you close the shell. The on/off preference persists in that profile's private state directory.

```sh
automation_inbox_alerts() {
  AUTOMATION_PROFILE="${1:?Supply a profile name}" node --input-type=module - "${2:-status}" <<'NODE'
import { fixture, settings } from './settings.mjs';
import { inbox, localInbox, localSave, updateInbox } from './inbox.mjs';
const action = process.argv[2];
if (fixture || !localInbox || settings.merge || settings.project)
  throw Error('Expected a local profile without integrations');
if (!['status', 'on', 'off', 'test'].includes(action))
  throw Error('Choose status, on, off or test');
if (action === 'on' || action === 'off')
  updateInbox('alerts', { enabled: action === 'on' });
const { alerts } = inbox();
console.log(process.env.AUTOMATION_PROFILE, settings.port, alerts ? 'on' : 'off');
if (action === 'test') {
  if (!alerts || process.platform !== 'darwin') throw Error('Enable alerts on a Mac first');
  const sample = { events: [] };
  const save = localSave(sample, () => {});
  sample.finished = new Date().toISOString();
  save();
  console.log('Requested one test banner. Check Notification Center.');
}
NODE
}
```

First read the current settings. Then turn alerts on for each profile. Each call starts a fresh Node process, so the final two commands check that the preferences were saved.

```sh
automation_inbox_alerts api status
automation_inbox_alerts mobile status
automation_inbox_alerts api on
automation_inbox_alerts mobile on
automation_inbox_alerts api status
automation_inbox_alerts mobile status
```

Expect `api 47832 on` and `mobile 47833 on`. The **Inbox → macOS alerts** checkbox uses the same preference when you later open a dashboard. Changing a profile's configuration can change its fingerprint, so recheck the setting after editing a profile.

### 4. Confirm both macOS notifications

Run one command at a time. Look for **Batch complete** under the matching port in the table above before testing the next profile.

```sh
automation_inbox_alerts api test
automation_inbox_alerts mobile test
```

The test passes an in-memory completion through the runner's notification path with a no-op report writer. It sends a real local notification without creating a batch, adding inbox messages, marking anything read or launching an agent. Terminal confirms only the request. **Seeing each port in Notification Center confirms delivery.**

If an alert is missing, check the profile's status, macOS **System Settings → Notifications** for the sender, and Focus. Allow notifications if macOS prompts you, then repeat just that profile's test. Native delivery is best effort. Real messages remain in Inbox even if macOS suppresses the banner.

### Turn alerts off or undo the update

To mute one profile, run `automation_inbox_alerts api off` or `automation_inbox_alerts mobile off`. This leaves its history intact. To remove the code too, turn off both preferences first, make sure the workers and servers are idle again, then run the following from the same checkout with `patch_file` and `expected` from step 2.

```sh
printf '%s  %s\n' "$expected" "$patch_file" | shasum -a 256 -c - &&
  git apply --reverse --check "$patch_file" &&
  git apply --reverse "$patch_file"
```

Stop if the reverse check fails. Review intervening edits before proceeding. Reversing the patch leaves the bootstrap, private reports and profile files in place.

## Quick start with GitHub

Use macOS, Node 24, npm, Git with a configured author, GitHub CLI signed in to github.com, a local Docker engine and a signed-in Codex installation with Sol and Astra available. The target must be a trusted npm project with a root package-lock.json, a writable GitHub origin and a main branch. Use a separate checkout for this tool.

```sh
npm ci
npm run setup -- --profile api --repo acme/product-api --checkout "$HOME/www/product-api" --port 47832 --checks build,migrate,test --postgres
npm run verify -- --profile api
npm run runner -- --profile api --doctor
npm start -- --profile api
```

Open [the dashboard](http://127.0.0.1:47832). Confirm the repository in the header. Choose **Add issue**, review the limits and press **Start run**. Starting a dashboard can resume a previously interrupted batch within its remaining limits. An intentional pause or stop requires Resume.

For a second repository use another profile and port.

```sh
npm run setup -- --profile mobile --repo acme/product-mobile --checkout "$HOME/www/product-mobile" --port 47833 --checks test,typecheck,export
npm run verify -- --profile mobile --run-checks
npm start -- --profile mobile
```

Replace the example owner, repositories, paths and scripts with real ones. You can set `AUTOMATION_PROFILE=mobile` instead of passing `--profile mobile`. The default profile name is `default`. Setup checks both fetch and push URLs and records the canonical repository name, GitHub node ID, visibility, account, and checkout in `.profiles/NAME.json`. Setup never overwrites an existing profile, creates labels, or starts a worker. The profile directory is ignored by Git. Restart after changing profile settings. An open browser tab cannot issue commands to a different profile on the same port.

## Supervised self-development

Run `npm run bootstrap:self` from the coordinator checkout to prepare a **pending** profile offline. The default name is `self` and the port is `47834`. Override either with `-- --profile NAME --port PORT`. The command reads the local GitHub origin URL and clones committed local main into `.profiles/NAME/checkout` with its own Git database. It leaves working edits, ignored files and credentials behind. It checks the lockfile and scripts, then records `.profiles/NAME/pending.json`. Repeating preparation checks the existing clone without resetting it. A pending profile cannot run.

**Local file mode** requires no GitHub connection. Activate with `npm run bootstrap:self -- --local`. Add a private `.profiles/self/issues/1.json` with string fields `title` and `body`. The number comes from the filename. Keep it unique across runs. Files cannot queue themselves. Use the following sequence only with authorization to run agents. The test image build may download public dependencies and Codex uses the signed-in account.

```sh
npm run verify -- --profile self --run-checks
npm run runner -- --profile self --doctor
npm run runner -- --profile self --queue 1
npm run runner -- --profile self --plan
npm run runner -- --profile self --issues 1 --minutes 90 --reserve 30
```

The coordinator uses the independent clone's committed local main as its baseline. It detects advances there and never fetches, pushes or contacts GitHub in file mode. Worktrees and reports live under `.profiles/self/state`. The original coordinator's working edits are excluded. To test a new bootstrap revision first review and commit the intended files in the independent clone. Avoid concurrent manual changes. Keep secrets outside issue files and tracked files. Agent processes receive an environment allowlist, which is not a full OS account boundary.

Alternatively, for a pending profile only and with authorization for GitHub reads, use `npm run bootstrap:self -- --bind` with the same name and port. This selects GitHub issues and remote main. Setup verifies the account, visibility and repository identity before creating the active profile. No labels, issues, dashboard or workers are created by setup.

Before a supervised pilot, follow [milestone 1](PLAN.md). The self profile requires `npm run test` (including disposable Git integration tests) followed by `npm run test:ui` using container Chromium. The test phase has no external network. A failed or incomplete check blocks handoff.

Start the bound dashboard manually with `npm start -- --profile self`. Recovery always requires explicit Resume for this profile. Candidates may change root JavaScript modules and tests using the repository's lowercase `.mjs` naming convention, the four dashboard assets, README and PLAN. Profiles, prompts, dependencies, CI and hidden files remain excluded. The coordinator uses its installed rules and never loads a candidate as an update.

Passing checks and Astra review leave **Human review required** on a local branch. Inspect the exact diff, check evidence and any changes to authorization, verification and isolation before deciding whether to accept it. There is no automatic installation, merge, push, Slack or Project sync. Leave the coordinator unchanged to decline a candidate. Retain the worktree for inspection and never replace files beneath active workers.

## Delivery modes

| Setup options | What happens when you start work |
| --- | --- |
| Default | Reads GitHub issues. Keeps queue state, handoffs, commits, reviews and approvals on this Mac. No remote writes, PRs, Slack, Project sync or merges. |
| `--direct` | Enables GitHub labels, comments, branch pushes and draft PRs. Only use this with authorization for the repository. Public targets additionally require `--public`. |
| `--direct --allow-merge` | Enables the dashboard merge switch. CLI runs in this profile default to merging unless you add `--draft-only`. |

In local mode open **Activity** for the branch, revision and reports. A reviewed branch stays in its worktree. Use your project's authorized process to publish it. Local review does not close a GitHub issue or unblock dependent issues. They become eligible after their prerequisites close as completed on GitHub.

For direct delivery, first run `npm run runner -- --profile NAME --init` to install automation labels. Only the configured GitHub login can authorize direct pickup. The coordinator posts structured GitHub comments and checks the original scope, discussion, PR owner, branch, revision, current main and exact local test evidence. Sol and Astra run independently. Their comments are posted by the configured login. This does not implement a separate GitHub App publishing bridge or replace required GitHub reviews. Repositories that require a bridge should use local mode.

Direct delivery uses local checks and GitHub mergeability. It does not wait for optional GitHub Actions. Keep branch protection enabled and leave merging disabled if you require additional gates. An advancing main triggers a fresh verification, checks and review. Conflicts stop the issue and preserve the PR.

## Project configuration

- `--checks` takes ordered, comma-separated npm script names. Include a test or check script. Without it setup selects `check` or commonly used build and test scripts from origin/main. Verify the choices for your repository. `--postgres` enables an ephemeral PostgreSQL 17 instance. It is also selected for a migrate script.
- `npm run verify -- --profile NAME` checks GitHub, the remote main revision, Docker and script availability. Add `--run-checks` for a test run on a Git archive of origin/main. This does not check out files into the target or start agents. A feature-only documentation checker may require a real issue diff.
- Tests run on Node 24 in disposable containers. The dependency build runs npm ci with lifecycle scripts disabled. Test containers have no external network or host credentials. The project must work with its locked dependencies under these conditions. The test environment supplies a loopback database URL when enabled and a local API URL for Expo exports. No deployment steps are included.
- The bundled [Sol instructions](roles/Sol.md) and [Astra instructions](roles/Astra.md) apply to every target. Optionally set `--sol SKILL_NAME` and `--astra SKILL_NAME` to read instructions from `.agents/skills/SKILL_NAME/SKILL.md` at the verified base revision. The skill name must match its front matter.
- The default picker accepts individual open issues. Optional P1, P2, P3 labels can have descriptions such as `P1: High`. Declare prerequisites on a line such as `Depends on #12, #13`. Add `--strict` to require a leading `Epic #N` and one priority. In strict mode the optional check:docs script receives the issue number and a docs/features diff on stdin. Decisions, deferred work and approval gates remain blocked.
- Inspect [the file policy](workspace.mjs) before adopting a different layout. The runner limits changes to application and test code, migrations and selected documentation. It refuses dependency manifests, hidden files, CI and agent configuration, unexpected file modes, oversized patches and potential secrets. Review these cases manually.

## Operating a batch

Queue items by hand or sort by priority and creation date. Use **Apply to queue** to persist picker ordering. Dragging respects dependencies. Each pick reads GitHub again. One workflow runs per target state directory. Avoid overlapping runs on the same checkout. All processes using the same Codex account share its usage allowance.

Pause at a stage boundary, stop after an issue, or stop immediately and preserve a checkpoint. A fresh run cannot take over an unfinished batch. Resume verifies saved work and restores the original settings. Use `--resume` without new run options. Resuming an expired batch renews its time allowance. Allow up to three Sol test fixes before each Astra review. Review changes require another passing run and fresh approval. Time, battery and remaining usage limits apply throughout. AC power bypasses the battery floor. Usage readings may lag, so leave a buffer.

```sh
npm run runner -- --profile api --plan
npm run runner -- --profile api --queue 42
npm run runner -- --profile api --minutes 90 --issues 2 --reserve 50 --battery 25 --draft-only
npm run runner -- --profile api --pause
npm run runner -- --profile api --resume
npm run runner -- --profile api --report
```

A direct-mode draft blocked by conflicts can be requeued with `--queue-rebase NUMBER@FULL_SHA` after pushing one resolved commit based on current main in the original worktree. The saved claim, discussion, branch and exact revision must match. A review label alone cannot authorize pickup.

Reports and locks live in a private per-target directory under `~/.automated-development`. The CLI prints its path. Protect reports like source code. Bind the dashboard to loopback only. Never expose its port to a network.

### Private Inbox

When importing older reports, Inbox and Activity collapse repeated copies of the same check outcome across pause and resume. The original result keeps its read receipt even if the runner advanced the fix counters before pausing. A new check after a fix, an update or in a new round gets its own entry.

Local delivery profiles without Slack have an **Inbox** on the loopback dashboard. Both GitHub-backed local queues and local issue files use the same view. **Issues** groups messages across batches. Search by title, number or displayed text. Opening a search result shows matching messages, even deep in a thread. Clear the search to see the full conversation. **Runs** shows batch outcomes separately. **Activity** and **Needs input** still show the latest run and current queue. Use the unread dot (**Mark read**) for one entry or **Mark displayed read** for the visible page. The dashboard loads 200 entries at a time. Use **Load earlier history** to extend the search window. Unread and pending counts include earlier pages. Read receipts belong to the profile. A new arrival stays unread, and the question stays open until the queue changes.

**Answer and requeue** is available while idle on a current, verifiable question. Only the safe first question line is shown. The complete handoff, including any private report after that line, is checked for changes. Answer with short plain text (up to 480 characters). Omit credentials, paths, commands, prompts and output. The dashboard rejects recognizable passwords, passcodes, PINs, authentication codes and HTTP Basic values. It also filters these from titles and summaries. The filter can reject ordinary phrases that resemble credentials. Rephrase the answer if needed. The form keeps a draft during a temporary disconnect while the same question stays open. Reloading the browser discards unsent text. The dashboard checks the pending question, issue, discussion, related scope, dependencies and queue eligibility again. If submission is interrupted, refresh and check the thread and Ready state before retrying. A local writer lock serializes queue changes with the runner. The reply and Ready state commit together. The next separately started run checks scope again and uses the private clarification as untrusted context at fresh triage. No worker starts on submit. All normal approval, review, testing and human installation gates apply. For older, changed or withheld questions, inspect the private report, update the task through its normal source and use ordinary Requeue when eligible.

If scope or discussion changes after submission, the runner cancels the stale Ready entry at claim time and keeps the reply in private history. Review the updated task and explicitly add it to the queue again. The new claim starts without the old answer.

The local queue ignores direct-delivery review history. If the newest attempt for a paused issue belongs to a different profile or delivery mode, the dashboard blocks retries from older reports. Inspect the private state before retrying. An active worker that predates checkpoints supports only **Stop**. It cannot pause, resume or restart automatically. If the dashboard cannot validate the saved run controls, it disables run actions. Inspect the checkpoint before continuing.

During local checks, **Activity** updates the last action time for test image preparation, isolated database startup, workspace type checks and recognized npm scripts from the profile. It omits arbitrary test output and screens edited filenames for recognizable credentials. Each completed check run gets one short outcome in the issue thread, even across a pause and resume or an immediate advance of main. The updated revision still requires fresh checks and review. Older archives may lack outcomes that the runner never saved.

While browsing Inbox by keyboard, automatic refresh keeps focus on the same issue or individual read button while it remains available. If arrivals move that entry or an open question into earlier history, the dashboard loads the additional pages automatically. During search, it follows the focused issue until it finds a matching message. Drafts stay with the same verified question. Incoming messages retain their own unread state.

**macOS alerts** is off by default. Enable it per profile in Inbox. The runner attempts generic clarification, block, stop and completion alerts with the local display name or port, even after the dashboard closes. macOS notification settings and Focus can prevent display. Delivery is best effort and each attempt is consumed at checkpoint time, including denial or interruption. Refresh, restart and archive import are silent.

The existing private state directory holds the queue, read receipts, preference, `latest.json` and dated reports. Replies can enter local worker context. Protect these files like source code. Use `npm run runner -- --profile NAME --report` for the local report location. History reads the checkpoint and attributable local archives in place. Missing events cannot be reconstructed. Damaged, foreign, oversized (over 32 MiB) or ambiguous archives are skipped. Only reports with the current profile fingerprint and local delivery evidence are included. Older reports without a binding, and reports from before a profile configuration change that changed its fingerprint, are omitted. Older questions in matching reports can be read without reply authority. A newer unverified attempt prevents answering from an older copy. The dashboard caches filtered history in memory and checks file metadata for changes. Each status refresh still enumerates the state directory. The dashboard filters short plain-text summaries and falls back to fixed categories for complex details. Plain-text filtering can miss sensitive information in ordinary words. Keep private details out of titles, question lines and replies. Consult the private files for complete evidence.

## Optional integrations for direct delivery

These are disabled by default. Add the relevant object to the ignored profile and restart. Use independent credentials and a dedicated destination for each project.

**Slack** uses a `slack` object with `team` and `channel` IDs, `name` without the hash, and `workspace` as the workspace subdomain. Install [the bot manifest](slack-manifest.json) in the intended workspace. Invite it only to the matching unshared channel. Create a private `.env` with permissions 600 in the printed state directory. Set SLACK_BOT_TOKEN there. Optionally add SLACK_NOTIFY_USER_ID and SLACK_ANSWERS=true to let that member answer a pending question with an `answer:` thread reply. The listener may update GitHub and requeue answered issues while the dashboard is open. It does not start a run. Enable reporting in the dashboard or use `--slack`.

**GitHub Projects** uses a `project` object with `kind` (user or organization), `owner`, numeric `number`, node `id` and numeric `autoClose` workflow number. Use a private target and dedicated private project with auto-close disabled. Configure Priority options P1, P2 and P3. Status options must match [the board mapping](project-sync.mjs). Dashboard startup enables sync including writes. Only a verified move by the configured login to Ready for development after activation can add a new issue. Do not configure this integration until board writes are authorized.

## Test the runner

Run `npm test` for the offline suites and `npm run test:ui` for an isolated headless dashboard with fictional issues. Inbox regressions use temporary state directories, fictional local and read-only queues and an injected alert sender. The UI fixture exercises keyboard use, narrow screens, offline drafts, read receipts, replies and alert settings. Native delivery requires separate authorized macOS verification. The browser test uses installed Chrome or Playwright Chromium. No target profile is needed for these suites.
