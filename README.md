# Automated Development

Run a GitHub issue queue from a Mac. Astra checks the scope, Sol implements in a separate Git worktree, Docker runs the target project's npm scripts, and Astra reviews the result. The dashboard shows the current stage, recent actions, elapsed time, checks, review rounds and remaining weekly usage.

**Already have local profiles?** [Open saved Inbox history](#view-local-inbox-history-offline) with the viewer. The separate [offline installation walkthrough](#install-the-reviewed-inbox-offline) covers the reviewed inbox patch and macOS alert tests. For a new project, see [Quick start with GitHub](#quick-start-with-github).

## View local Inbox history offline

From the automation installation, choose an existing profile with local delivery and Slack disabled. Both GitHub-backed local queues and activated file-based self-development profiles work. Replace `NAME` with the explicit profile name.

```sh
npm start -- --profile NAME --offline
```

Open the printed `http://127.0.0.1:PORT` address on this machine. **Offline viewing** opens Inbox on the profile's configured port. The viewer needs the saved profile and local state. It works with the target checkout missing and credentials unavailable. It never checks Git, GitHub, Projects, Slack, Codex, Docker or power, recovers runs, starts workers or delivers notifications. A **Localhost disconnected** warning means the page lost access to its local server. It retries automatically and disables writes until the server responds.

**Reload required** means the server no longer accepts this view, for example after a profile or mode change on the same port. The last snapshot stays readable. Polling and writes stop until you reload. Check which server is running before reopening the page.

Search the loaded messages, switch between issues and runs, or load earlier history. If another tab changes history while a page loads, the viewer rebuilds the open pages once from a fresh snapshot. If history changes again, the last complete view stays available and the next automatic refresh tries again.

The viewer can save [Inbox receipts](#private-inbox) for individual messages, the displayed page or a confirmed selection across this profile. It can also change the alert preference for future runs. Both use the existing private state and writer lock. If a worker holds the lock, retry after it finishes. Reading a question leaves it pending. Replies, queue edits, service refresh and run controls require the connected dashboard.

The viewer applies the same profile binding and summary filters as [Private Inbox](#private-inbox). An empty Inbox can mean the profile has no matching, readable history. Damaged, unbound or differently bound records may be omitted. Filtered titles and messages can still contain private information. Anyone with local access to the port can view history and change receipts or preferences. Keep the port private and close the tab when finished.

Press **Control-C** in the launch terminal to stop the viewer. Closing the tab alone leaves the server running. To return to connected mode, restore the checkout and normal access, run `npm start -- --profile NAME` and reopen the page. Normal startup may contact services and recover interrupted work. Answer eligible questions from the connected Inbox. To undo offline preference changes, restore the checkbox before stopping. Saved receipts persist across restarts.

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

### Guided registration

From the automation installation, use the wizard for the first project or run it again for another independent checkout. The existing flag-based setup examples below also work.

Run the wizard from a Git clone of the automation tool with matching canonical GitHub fetch and push URLs for `origin`. **Read local origin** compares the installation and project names locally. Inspection and save also use signed-in `gh` to read both repositories’ GitHub IDs. The account needs read access to both. If either identity is unavailable or changes during review, check the origin URLs and account access before inspecting again. A separate clone of the automation repository requires supervised self-development even after a rename or transfer.

```sh
node cli.mjs wizard --checkout "$HOME/www/product-api"
```

1. Open the complete private loopback link from Terminal on this Mac. Keep the link to yourself. The final fragment authorizes this setup session. If you refresh, reopen the original link. Select **Read local origin** and verify the exact owner and repository before confirming inspection. To switch targets, cancel, stop the wizard with Control-C and supply another trusted root.
2. Inspection and final verification need connectivity. GitHub main must match `refs/remotes/origin/main`, and the runner’s shorthand `origin/main` must resolve uniquely to that tracking ref. Check for a conflicting local branch or tag named `origin/main` and resolve any ambiguity. Update stale tracking data manually, then inspect again. The wizard reads committed files at that revision, so uncommitted edits have no effect. It runs neither dependency installation nor target scripts.
3. Review the framework hint and click scripts in execution order. Select a script again to remove it. Include at least one test or check, including variants like `test:unit`. Select PostgreSQL for database checks. Choosing `migrate` enables it automatically. Enter a unique profile name and dashboard port. Use the suggested port if your browser blocks a custom port such as 6000. The wizard checks IPv4 loopback availability during review and again before saving. Another application can still claim the port later.
4. Keep **local** for the first run. GitHub issue reads and signed-in Codex require network access. Direct delivery authorizes labels, comments, pushes and draft PRs. A public repository requires separate permission to disclose those changes. Merge permission allows approved squash merges and makes merging the CLI default unless you use `--draft-only`. Check branch rules and the dashboard merge switch. Slack and Project sync start disabled. In local mode choose macOS alerts separately under Inbox.
5. Review the signed-in account, repository, visibility, exact commit, effective checks and permissions. Back lets you correct choices. If verification detects a change, return to project selection and inspect again. **Verify and save** repeats the read-only checks and publishes a private `.profiles/NAME.json`. It leaves execution, notifications and GitHub changes to separate actions. Stop the wizard with Control-C once you have the commands.

Use an independent full clone outside the automation installation, with one canonical github.com origin for fetch and push (`git@github.com:OWNER/REPO.git` or HTTPS), an active repository, Issues, push permission and default branch main. Empty repositories, linked worktrees, shared object stores, self-development targets and scaffolding are outside guided setup. The wizard supports regular root `package.json` and `package-lock.json` files up to 1 MiB each, npm lock formats 1–3 and up to 256 eligible script names of at most 128 characters. The usual file and container policies apply. Confirm Git transport access and Codex sign-in separately before a run.

**Verify and launch separately.** In the installation directory substitute the saved profile name for `api`. Use `npm run verify -- --profile api` for a read-only preflight. Add `--run-checks` only when ready for Docker to build and run project checks. For authorized direct delivery, initialize labels separately with `npm run runner -- --profile api --init` before operating the queue. Copy the wizard’s exact launch command, for example `npm start -- --profile api`. Dashboard startup can recover interrupted work. Open the displayed loopback address and confirm the repository in the header. Before pressing **Start run**, set one issue, 60 minutes and a 30% weekly reserve. These recommendations are manual settings.

**Cancel and recover.** Cancel before saving to discard the review. If a connection drops during save, retry Save in that tab to confirm the result. If the server stopped, inspect the named profile before retrying. Registration rejects existing names, assigned ports, reserved self directories and existing target state, even after a rename. Keep earlier profiles and private history intact. After an interruption, stop all setup processes and inspect `.profiles/.register` and any `.register-*` staging folders. Remove an abandoned empty lock only after confirming that every writer has stopped. A staged file is private and incomplete until published. To undo an unused registration, stop its dashboard, ensure its workers are idle, and move only the new JSON file to a private backup outside `.profiles`. Preserve any history under `~/.automated-development`. Reuse the original profile to recover existing work.

Wizard and CLI setup share a registration lock. If another writer finishes first, check the saved profiles, then review the name, port and target again. A **Profile saved** cleanup warning means the complete profile is already available. Keep its launch command and inspect the lock and staging folders as described above before the next registration. Retrying Save in the same session returns the same result.

If the browser loses the response to **Back**, select **Back** again. You must review the settings again before saving. Use one tab per setup link. If another tab has already saved the profile, close the wizard and check the saved profile before starting another session.

Run `npm test` for synthetic inspection, authorization, registration and failure cases. The existing `npm run test:ui` suite also exercises wizard navigation, retry and handoff on desktop and 390px Chromium with simulated services and disposable storage.

### Git replacement refs

Guided setup refuses target checkouts with Git replacement refs, including packed refs. It checks before inspecting the project, repeats inspection on **Verify and save**, and checks again just before publishing the profile. A failed check stops registration. The wizard leaves all refs in place.

Inspect `git for-each-ref refs/replace/` in the target checkout and check whether your launch environment sets `GIT_REPLACE_REF_BASE` to another prefix. Consult the checkout owner before changing any refs. Use a separate clean clone or resolve the replacements independently, then inspect the project again, review the commit and checks, and approve a fresh save.

For existing profiles, the coordinator disables object substitution on each Git invocation, even when replacements appear after registration or between reads. CLI verification, worktrees, ancestry checks, review diffs and test archives use the original objects. A manual Git command with replacements enabled can show different content for the same ID. Use `git --no-replace-objects show COMMIT:package.json` to compare. Registration cannot lock the repository against concurrent changes. Keep the checkout and its Git configuration trusted and avoid concurrent edits during setup and runs.

### Command-line registration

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

Bootstrap checks for browser-blocked ports before reserving a profile. If an older, unused pending profile specifies a blocked port, stop setup, confirm there is no active `.profiles/NAME.json`, and move only its `pending.json` to a private backup outside `.profiles`. Repeat preparation with the same name and an available port. Keep the checkout and history intact.

Bootstrap publishes each JSON file only after writing it completely. If activation stops after publishing a valid pending profile, retry with the same name and port. After an interruption, check for the shared `.profiles/.register` lock and private `.register-*` staging directories under `.profiles` and `.profiles/NAME` as described in [Guided registration](#guided-registration).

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

### Review limits for local issue files

The coordinator tracks one budget per change in the private checkpoint and indexes completed attempts in `review-budgets.sqlite` in the same profile directory. Back up the whole profile directory, including the dated run reports and private `review-<change-id>.json` files. These small files record issue numbers and the last saved attempt so a rebuild can detect missing history. A new run repairs a missing final archive from the finished checkpoint before replacing it. Conflicting copies require inspection. The index imports older reports once and tracks attempts in sequence, so identical timestamps cannot reopen a stopped change.

Requeueing the same number or resuming a checkpoint keeps that budget. When an authorized issue replaces an earlier guarded issue, add `"continues": 7` to its JSON, using the earlier issue number. This links review history only. It grants no permission to queue work or reuse an approval. Keep the reports and issue numbers intact. A missing or inconsistent predecessor blocks the attempt. Both the implementer and independent reviewer receive open findings and reproduction evidence as untrusted context. Unlinked new numbers are independent, even with identical titles.

- Astra records the acceptance criterion, failing scenario and reproduction evidence for each release blocker. If the same blocker survives two attempted fixes or Astra requests changes three times, the batch stops. A lower `--rounds` value takes precedence across the entire change. Self-development requires a weekly reserve of at least 30% on start and resume.
- Sol has four fixes in total, including fixes for failed tests and repeat implementations after a change request. The existing limit of three test fixes per round still applies. A change also allows at most two updates from main and twelve worker calls, including triage and rechecks. A call reserved before an interruption counts even if the worker never finishes. Time, battery and usage limits still apply.
- **Architecture review required** ends the batch and disables requeue for the blocked issue. Inspect `items[].reviewGuard` in the private report for the scope, revisions, open examples, resolved findings, last checks, time and next action. Elapsed time includes pauses. Worker time counts returned calls. The dashboard shows the stop without exposing private evidence.

There is no automatic reset. Before starting a redesigned change, record the design decision, revised scope and new budget, then obtain explicit authorization. A linked replacement stays blocked. A new candidate still needs independent review of the exact tested commit and separate human approval for installation. Earlier in-flight checkpoints without a budget require manual assessment.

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
- The default picker accepts individual open issues. Optional P1, P2, P3 labels can have descriptions such as `P1: High`. Add `--strict` to require a leading `Epic #N` and one priority. In strict mode the optional check:docs script receives the issue number and a docs/features diff on stdin. Decisions, deferred work and approval gates remain blocked.
- GitHub-backed queues check native **Blocked by** relationships and explicit declarations together. Use a separate line such as `**Blocked by** #12, example/mobile#108` for a mix of local and cross-repository issues. Repository names are case-insensitive. A matching number in another repository never substitutes for the named issue. For text-only external references, the signed-in account reads the named GitHub issue. Only identity and completion evidence is retained for the dependency check. Each inventory refresh or individual issue inspection allows up to ten distinct text-only external lookups, including failures. Additional unresolved tasks stay ineligible. Prefer native relationships for larger queues.
- Open, inaccessible, missing, cancelled or unverifiable blockers prevent pickup. Check the source issue and repository access, then refresh the dashboard. A queued task can wait for a prerequisite without consuming a worker attempt. A changed blocker set can invalidate a saved claim. Inspect the original checkpoint before retrying. File-only queues never contact GitHub and cannot resolve external references.
- Declare prerequisites on their own line with `Depends on #12, #13`. Use positive issue numbers from the same repository. Every prerequisite must close as completed before pickup. A separate sentence such as `Related to #14` adds no prerequisite. Markdown emphasis is supported, including `**Depends on #12**. Related to #14`.
- Keep each list on one line. You can use a final `and` on that line or repeat `Depends on` on the next line. A continuation such as `and #13` on the next line blocks pickup. Empty lists, semicolons, repository-qualified references in `Depends on`, URLs and other unsupported text in a declaration also block the task. Correct the declaration and refresh the queue.
- If an issue is both the parent epic and an explicit dependency, it must also close as completed. A parent reference alone does not require completion.
- Inspect [the file policy](workspace.mjs) before adopting a different layout. The runner limits changes to application and test code, migrations and selected documentation. It refuses dependency manifests, hidden files, CI and agent configuration, unexpected file modes, oversized patches and potential secrets. Review these cases manually.

## Operating a batch

Sol uses **High** reasoning effort for implementation, fixes and read-only rechecks after branch updates. Astra uses **Medium** for issue assessment and code review. The configured time and credit limits still apply.

Queue items by hand or sort by priority and creation date. Use **Apply to queue** to persist picker ordering. Dragging respects dependencies. Each pick reads GitHub again. One workflow runs per target state directory. Avoid overlapping runs on the same checkout. All processes using the same Codex account share its usage allowance.

Before pickup, the runner saves the issue identity, a fingerprint of the task, discussion and related issues, and the specific Ready authorization. It checks these again along with eligibility and competing pull requests before creating a worktree and starting triage. Removing and requeuing a task invalidates the previous claim. An ineligible pickup counts toward the issue limit and appears in the report. A service failure during selection stops the batch. An interrupted label change can resume only with matching evidence of the original transition. If that evidence is missing or has changed, inspect the private report and queue before proceeding. Finish or resolve pending claims on the original version before upgrading. Older claim and triage checkpoints lack this evidence.

Pause at a stage boundary, stop after an issue, or stop immediately and preserve a checkpoint. A fresh run cannot take over an unfinished batch. Resume verifies saved work and restores the original settings. Use `--resume` without new run options. The dashboard binds Resume to the checkpoint on screen. The CLI and automatic recovery select the checkpoint when requesting the launch. The runner checks the session, saved settings, control request and expiry again under the writer lock before replacing the checkpoint. If the run changed, refresh and inspect it before trying again. If validation fails, inspect the private report and original profile. Keep the checkpoint intact. Resuming an expired batch renews its time allowance. Allow up to three Sol test fixes before each Astra review. Review changes require another passing run and fresh approval. Time, battery and remaining usage limits apply throughout. AC power bypasses the battery floor. Usage readings may lag, so leave a buffer.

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

Local delivery profiles without Slack have an **Inbox** on the loopback dashboard. **Issues** groups conversations across runs. **Runs** shows batch summaries. **Activity** and **Needs input** still show the latest run and current queue. Search by issue number, title, speaker, displayed text or full revision ID. Clear search to see the rest of the thread.

Each conversation opens at the newest 20 matching entries. Use **Earlier messages** to go back. **Unread only** works with search in Issues and Runs. Both filters apply to loaded history. Use **Load earlier history** to extend the search in 200-entry increments. The unread and pending counts include all pages. Turn off the filter to see read questions. Replies stay in this tab through updates and return only for the same verified question. Closing or reloading the page clears unsent text.

The conversation names Sol, Astra, the coordinator and the operator when local records support that attribution. Open a disclosure with Enter or Space for longer filtered text and validated revision IDs. Inbox and Activity use fixed categories for implementation and review reports. Inbox can also show a short revision, a review decision and the number of linked local checks. Missing or conflicting evidence can leave only a category. Free-form report text and check commands stay in the private records, even for older runs. **Automated approval** records a workflow verdict. Human review and separate authorization are still required for installation.

Select the unread dot or checkmark labelled **Mark read** for one entry. **Mark displayed read** covers the visible conversation page. **Mark all read** shows the entire profile's unread count. Review the count and scope before confirming. This includes every issue and run, even outside search results and on pages you have never opened. Cancel or press Escape to leave receipts alone. Focus returns to **Mark all read**, or to **Unread only** if the button became unavailable during a refresh. Later arrivals stay unread. Reading leaves questions pending and preserves queue eligibility.

The server keeps up to eight pending confirmations per profile viewer in memory for two minutes each. A restart, changed ownership, expiry or eviction can invalidate a selection. Refresh and select again. Receipt writes are individually durable. An interrupted write can leave some messages read. Check the remaining count and confirm a fresh selection to finish. Large histories can take longer to save.

**Rollback** — After the coordinator stops the dashboard and any active work has finished, restore the previously approved viewer and reopen the tab under the normal startup procedure. Restarting discards open confirmations. Both versions use the same reports and per-message receipts. Rolling back the interface keeps completed reads. There is no bulk undo. Keep the private state directory intact.

New local Inbox runs use version 1 message IDs. The runner saves each ID along with its source before attempting a notification. A run retains its ID when resumed, even though the control session changes. Each issue attempt has its own ID. Stage starts and results have separate receipts. New attempts, retries and revisions start unread, even when the clock and text match. Restoring earlier events or moving a reply from the queue into a report preserves its read state.

The dashboard checks the entire selection against current history before marking anything read. Messages arriving during selection remain unread. If two copies disagree on who owns an ID, Inbox withholds the conflicting copies. Keep the private reports intact for inspection. Reading a question leaves it pending until the queue changes.

New dated archives include the run ID after the timestamp so runs started at the same instant can coexist. Existing reports and receipts stay in place. Runs already in progress without IDs continue using the older format. An older coordinator cannot read the new archive filenames after rollback.

When importing older reports, Inbox and Activity collapse repeated copies of the same check outcome across pause and resume. The original result keeps its read receipt even if the runner advanced the fix counters before pausing. A new check after a fix, an update or in a new round gets its own entry.

GitHub-backed local queues and local issue files use the same conversation and receipt controls.

**Answer and requeue** is available while idle on a current, verifiable question. Only the safe first question line is shown. The complete handoff, including any private report after that line, is checked for changes. Answer with short plain text (up to 480 characters). Omit credentials, paths, commands, prompts and output. The dashboard rejects recognizable passwords, passcodes, PINs, authentication codes and HTTP Basic values. It also filters these from titles and summaries. The filter can reject ordinary phrases that resemble credentials. Rephrase the answer if needed. The form keeps a draft during a temporary disconnect while the same question stays open. Reloading the browser discards unsent text. The dashboard checks the pending question, issue, discussion, related scope, dependencies and queue eligibility again. If submission is interrupted, refresh and check the thread and Ready state before retrying. A local writer lock serializes queue changes with the runner. The reply and Ready state commit together. The next separately started run checks scope again and uses the private clarification as untrusted context at fresh triage. No worker starts on submit. All normal approval, review, testing and human installation gates apply. For older, changed or withheld questions, inspect the private report, update the task through its normal source and use ordinary Requeue when eligible.

If scope or discussion changes after submission, the runner cancels the stale Ready entry at claim time and keeps the reply in private history. Review the updated task and explicitly add it to the queue again. The new claim starts without the old answer.

The local queue ignores direct-delivery review history. If the newest attempt for a paused issue belongs to a different profile or delivery mode, the dashboard blocks retries from older reports. Inspect the private state before retrying. An active worker that predates checkpoints supports only **Stop**. It cannot pause, resume or restart automatically. If the dashboard cannot validate the saved run controls, it disables run actions. Inspect the checkpoint before continuing.

During local checks, **Activity** updates the last action time for test image preparation, isolated database startup, workspace type checks and recognized npm scripts from the profile. It omits arbitrary test output and screens edited filenames for recognizable credentials. Each completed check run gets one short outcome in the issue thread, even across a pause and resume or an immediate advance of main. The updated revision still requires fresh checks and review. Older archives may lack outcomes that the runner never saved.

While browsing Inbox by keyboard, automatic refresh keeps focus on the same issue or individual read button while it remains available. If arrivals move that entry or an open question into earlier history, the dashboard loads the additional pages automatically. During search, it follows the focused issue until it finds a matching message. Drafts stay with the same verified question. Incoming messages retain their own unread state.

**macOS alerts** is off by default. Enable it per profile in Inbox. The runner attempts generic clarification, block, stop and completion alerts with the profile port, even after the dashboard closes. macOS notification settings and Focus can prevent display. Delivery is best effort and each attempt is consumed at checkpoint time, including denial or interruption. Refresh, restart and archive import are silent.

The existing private state directory holds the queue, read receipts, preference, `latest.json` and dated reports. Replies can enter local worker context. Protect these files like source code. Use `npm run runner -- --profile NAME --report` for the local report location. History reads the checkpoint and attributable local archives in place. Missing events cannot be reconstructed. Damaged, foreign, oversized (over 32 MiB) or ambiguous archives are skipped. Only reports with the current profile fingerprint and local delivery evidence are included. Older reports without a binding, and reports from before a profile configuration change that changed its fingerprint, are omitted. Older questions in matching reports can be read without reply authority. A newer unverified attempt prevents answering from an older copy. The dashboard caches filtered history in memory and checks file metadata for changes. Each status refresh still enumerates the state directory. The dashboard filters short plain-text summaries and falls back to fixed categories for complex details. Plain-text filtering can miss sensitive information in ordinary words. Keep private details out of titles, question lines and replies. Consult the private files for complete evidence.

## Optional integrations for direct delivery

These are disabled by default. Add the relevant object to the ignored profile and restart. Use independent credentials and a dedicated destination for each project.

**Slack** uses a `slack` object with `team` and `channel` IDs, `name` without the hash, and `workspace` as the workspace subdomain. Install [the bot manifest](slack-manifest.json) in the intended workspace. Invite it only to the matching unshared channel. Create a private `.env` with permissions 600 in the printed state directory. Set SLACK_BOT_TOKEN there. Optionally add SLACK_NOTIFY_USER_ID and SLACK_ANSWERS=true to let that member answer a pending question with an `answer:` thread reply. The listener may update GitHub and requeue answered issues while the dashboard is open. It does not start a run. Enable reporting in the dashboard or use `--slack`.

**GitHub Projects** uses a `project` object with `kind` (user or organization), `owner`, numeric `number`, node `id` and numeric `autoClose` workflow number. Use a private target and dedicated private project with auto-close disabled. Configure Priority options P1, P2 and P3. Status options must match [the board mapping](project-sync.mjs). Dashboard startup enables sync including writes. Only a verified move by the configured login to Ready for development after activation can add a new issue. Do not configure this integration until board writes are authorized.

## Continuous integration

[CI](.github/workflows/ci.yml) runs on every pull request into `main`, on merge groups and after pushes to `main`. Keep the three job names stable because the branch rules use them.

| Check | What it verifies |
| --- | --- |
| Automated tests | Node 24 runs `npm test` against disposable fixtures. |
| Browser tests | Playwright runs `npm run test:ui` with Chromium. |
| Security checks | Gitleaks scans the commit history reachable from the tested revision with redaction enabled. The npm audit fails on high or critical advisories in the lockfile, including development dependencies. |

For a local repeat, run `npm ci --ignore-scripts`, `npm test`, `npx playwright install chromium` and `npm run test:ui`. Use `npm audit --package-lock-only --include=dev --audit-level=high` and `gitleaks git --redact=100 --no-banner --log-opts=HEAD .` for the security checks. Never paste detected credentials into a pull request. Revoke any exposed credential before following up on the finding.

## Test the runner

For supervised visual review, set `AUTOMATION_TEST_SCREENSHOTS` to a separate private output directory for each revision in the isolated UI runs. Retain the fictional screenshots locally before discarding the containers. Compare matching desktop and phone dashboard views on the baseline and candidate. Review the candidate's empty and populated offline Inbox and compare each `offline-before-refresh` image with its `offline-after-refresh` partner for the same width. Check the search, focused message, pending question and connection indicator. The candidate UI suite saves images in a temporary directory when the variable is unset. See the [supervised release criteria](PLAN.md#supervised-release-criteria).

Run `npm test` for the offline suites and `npm run test:ui` for an isolated headless dashboard with fictional issues. Inbox regressions use temporary state directories, fictional local and read-only queues and an injected alert sender. The UI fixture exercises keyboard use, narrow screens, offline drafts, read receipts, replies and alert settings. Native delivery requires separate authorized macOS verification. The browser test uses installed Chrome or Playwright Chromium. No target profile is needed for these suites.
