import { settings, owner, name } from './settings.mjs';
import { spawn } from 'node:child_process';
import { writeFileSync } from 'node:fs';
import { fileURLToPath, pathToFileURL } from 'node:url';
import { resolve } from 'node:path';
import { setTimeout as sleep } from 'node:timers/promises';
import { acceptMoves, moveHistory, ready } from './project-ready.mjs';
import { Github, account, check, repo } from './github.mjs';
import { eligibility, names, prefix, priority } from './issue-selector.mjs';
import { home, latest, running } from './reporter.mjs';

const projectId = settings.project?.id;
const repositoryId = settings.node;
const page = 'pageInfo { hasNextPage endCursor }';
const snapshot = `query AutomationBoard($issues:String, $cards:String, $readIssues:Boolean!, $readCards:Boolean!) {
  viewer { login id }
  repository(owner:"${owner}", name:"${name}") {
    id isPrivate nameWithOwner
    issues(first:100, after:$issues) @include(if:$readIssues) {
      ${page}
      nodes { id number title body state stateReason labels(first:100) { nodes { name } } }
    }
  }
  user: ${settings.project?.kind}(login:"${settings.project?.owner}") {
    projectV2(number:${settings.project?.number}) {
      id closed public viewerCanUpdate
      workflows(first:50) { nodes { number enabled } }
      fields(first:50) { nodes { ... on ProjectV2SingleSelectField { id name options { id name } } } }
      items(first:100, after:$cards) @include(if:$readCards) {
        ${page}
        nodes {
          id isArchived
          content { ... on Issue { id number repository { nameWithOwner } } }
          status:fieldValueByName(name:"Status") { ... on ProjectV2ItemFieldSingleSelectValue { name optionId updatedAt } }
          priority:fieldValueByName(name:"Priority") { ... on ProjectV2ItemFieldSingleSelectValue { name } }
        }
      }
    }
  }
}`;

async function graph(gh, query, variables) {
  const result = await gh.api('graphql', 'POST', { query, variables }, true);
  check(result?.data && !result.errors?.length, 'Incomplete GitHub Projects response');
  return result.data;
}

export async function inventory(gh) {
  check(settings.project && settings.delivery === 'direct', 'Project sync disabled');
  const issues = new Map(),
    cards = new Map();
  const cursor = { issues: null, cards: null, readIssues: true, readCards: true };
  for (let n = 0; n < 50; n++) {
    const data = await graph(gh, snapshot, { ...cursor });
    const r = data.repository,
      p = data.user?.projectV2;
    check(
      data.viewer?.login === account && r?.nameWithOwner === repo && r.id === repositoryId && r.isPrivate,
      'Expected private Automation repository and owner',
    );
    check(
      p?.id === projectId && p.viewerCanUpdate && p.public === false && p.closed === false,
      'Expected the configured private Project',
    );
    check(
      p.workflows.nodes.find((w) => w.number === settings.project?.autoClose)?.enabled === false,
      'Check auto-close workflow',
    );
    if (cursor.readIssues) {
      for (const i of r.issues.nodes) {
        issues.set(i.number, {
          ...i,
          node_id: i.id,
          labels: i.labels.nodes,
          state: i.state.toLowerCase(),
          state_reason: i.stateReason?.toLowerCase(),
        });
      }
      cursor.readIssues = r.issues.pageInfo.hasNextPage;
      cursor.issues = r.issues.pageInfo.endCursor;
    }
    if (cursor.readCards) {
      for (const c of p.items.nodes) {
        if (c.content?.repository?.nameWithOwner === repo) cards.set(c.content.id, c);
      }
      cursor.readCards = p.items.pageInfo.hasNextPage;
      cursor.cards = p.items.pageInfo.endCursor;
    }
    if (!cursor.readCards && !cursor.readIssues)
      return {
        issues,
        cards,
        fields: p.fields.nodes,
        project: p.id,
        owner: data.viewer.id,
        repository: r.id,
      };
  }
  throw Error('Incomplete Project pagination');
}

const stages = {
  claim: 'Scope review',
  triage: 'Scope review',
  implement: 'In development',
  fix: 'In development',
  update: 'In development',
  recheck: 'In development',
  local: 'Testing',
  CI: 'Testing',
  review: 'Code review',
  merge: 'Code review',
};

export function boardStatus(issue, issues, active) {
  if (issue.state === 'closed') return issue.state_reason === 'completed' ? 'Done' : 'Not planned';
  const flags = names(issue).filter((l) => l.startsWith(prefix));
  if (flags.length > 1) return; // A label transition is in progress.
  const status = flags[0]?.slice(prefix.length);
  if (status === 'needs-input') return 'Needs input';
  if (status === 'blocked') return 'Blocked';
  if (status === 'ready') return eligibility(issue, issues) ? 'Blocked' : ready;
  if (status === 'running' || status === 'review') {
    if (active?.number === issue.number && active.status === 'running') return stages[active.stage];
    return status === 'review' ? 'Code review' : 'Blocked';
  }
  return 'Backlog';
}

export function planUpdates({ issues, cards, fields }, active, deferred = new Set()) {
  const changes = [],
    counts = {};
  for (const i of issues.values()) {
    const card = cards.get(i.id);
    if (!card || card.isArchived) continue;
    const status = deferred.has(card.id) ? undefined : boardStatus(i, issues, active);
    if (status) counts[status] = (counts[status] || 0) + 1;
    const labels = priority(i);
    const rank = labels.length === 1 ? labels[0].slice(0, 2) : undefined;
    for (const [name, target] of [
      ['Status', status],
      ['Priority', rank],
    ]) {
      if (!target || card[name.toLowerCase()]?.name === target) continue;
      const field = fields.find((f) => f?.name === name);
      const option = field?.options.find((o) => o.name === target);
      check(option?.id, 'Missing Project option ' + target);
      changes.push({
        projectId,
        itemId: card.id,
        fieldId: field.id,
        value: { singleSelectOptionId: option.id },
      });
    }
  }
  return { changes, counts };
}

export async function syncProject(gh, active, apply = false, dir = resolve(home, 'project-moves')) {
  const board = await inventory(gh);
  const lookups = new Map();
  // The GraphQL board snapshot has no blocker evidence. Use the same
  // REST-backed view as the picker for every queued card.
  for (const [number, issue] of board.issues) {
    if (issue.state !== 'open' || !names(issue).includes(prefix + 'ready')) continue;
    const fresh = await gh.issue(number, lookups);
    check(fresh.node_id === issue.id && fresh.number === number, 'Project issue changed');
    board.issues.set(number, { ...fresh, id: issue.id });
  }
  const history = moveHistory(dir, apply);
  const { requests, deferred } = await acceptMoves(gh, graph, board, history, apply, Date.now(), lookups);
  const missing = [...board.issues.values()].filter((i) => !board.cards.has(i.id));
  const { changes, counts } = planUpdates(board, active, deferred);
  const status = board.fields.find((f) => f?.name === 'Status');
  const readyId = status?.options.find((o) => o.name === ready)?.id;
  const numbers = new Map([...board.cards.values()].map((c) => [c.id, c.content.number]));
  if (apply) {
    for (const i of missing) {
      const data = await graph(
        gh,
        `mutation($input:AddProjectV2ItemByIdInput!) {
        addProjectV2ItemById(input:$input) { item { id } } }`,
        { input: { projectId, contentId: i.id } },
      );
      check(data.addProjectV2ItemById?.item?.id, 'Unable to add Project issue');
    }
    // Bounded batches. A later pass compares fresh values after a partial write.
    for (let offset = 0; offset < changes.length; offset += 8) {
      const batch = changes.slice(offset, offset + 8);
      const args = batch.map((_, i) => '$v' + i + ':UpdateProjectV2ItemFieldValueInput!').join(',');
      const fields = batch
        .map(
          (_, i) =>
            'a' +
            i +
            ':updateProjectV2ItemFieldValue(input:$v' +
            i +
            '){projectV2Item{id status:fieldValueByName(name:"Status"){... on ProjectV2ItemFieldSingleSelectValue {name updatedAt}}}}',
        )
        .join(' ');
      const inputs = Object.fromEntries(batch.map((change, i) => ['v' + i, change]));
      const mirrors = batch.map((c) =>
        c.fieldId === status?.id && c.value.singleSelectOptionId === readyId ? numbers.get(c.itemId) : null,
      );
      for (const n of mirrors) if (n) history.record(n, 'pending');
      const result = await graph(gh, 'mutation(' + args + '){' + fields + '}', inputs);
      check(
        batch.every((c, i) => result['a' + i]?.projectV2Item?.id === c.itemId),
        'Unconfirmed Project edit',
      );
      mirrors.forEach((n, i) => {
        if (!n) return;
        const value = result['a' + i].projectV2Item.status;
        if (value?.name === ready && Number.isFinite(Date.parse(value.updatedAt)))
          history.record(n, Date.parse(value.updatedAt));
      });
      if (offset + 8 < changes.length) await sleep(1000);
    }
  }
  return {
    requests,
    pending: deferred.size,
    issues: board.issues.size,
    cards: board.cards.size,
    missing: missing.length,
    changes: changes.length,
    counts,
  };
}

function activeItem() {
  if (!running()) return;
  const report = latest();
  if (!report.finished) return report.items.at(-1);
}

// One detached observer follows each entry point. The dashboard yields to
// the batch observer, which can outlive the dashboard but never the run.
export function followProject(role, parent = process.pid) {
  if (!settings.project || settings.delivery !== 'direct') return;
  try {
    const child = spawn(process.execPath, [fileURLToPath(import.meta.url), role, String(parent)], {
      detached: true,
      stdio: 'ignore',
    });
    child.once('error', () => console.warn('Automation Project observer unavailable'));
    child.unref();
    return child.pid;
  } catch {
    console.warn('Automation Project observer unavailable');
  }
}

function alive(pid) {
  try {
    process.kill(pid, 0);
    return true;
  } catch {
    return false;
  }
}

export async function observe(
  role,
  parent,
  {
    isAlive = alive,
    isRunning = running,
    item = activeItem,
    wait = sleep,
    now = Date.now,
    sync = (task) => syncProject(new Github(), task, true),
    record = (summary) =>
      writeFileSync(
        resolve(home, 'project-' + role + '.json'),
        JSON.stringify({ time: new Date().toISOString(), parent, ...summary }) + '\n',
        { mode: 0o600 },
      ),
  } = {},
) {
  check(
    ['dashboard', 'worker'].includes(role) && Number.isSafeInteger(parent) && parent > 1,
    'Bad observer target',
  );
  let next = 0,
    stage,
    retry = 0;
  for (;;) {
    const final = !isAlive(parent);
    if (final && role === 'dashboard') return;
    try {
      if (role === 'dashboard' && isRunning()) {
        next = 0;
      } else {
        const active = item();
        const key = [active?.number, active?.status, active?.stage].join('/');
        if (final || (now() >= retry && (stage !== key || now() >= next))) {
          const result = await sync(active);
          record({ ok: true, ...result });
          stage = key;
          retry = 0;
          next = now() + (result.missing || result.pending ? 10000 : 30000);
        }
      }
    } catch {
      // Never expose gh output, issue content or worker reports in diagnostics.
      retry = now() + 120000;
      try {
        record({ ok: false, message: 'Check GitHub CLI, Project permissions and workflow settings.' });
      } catch {}
    }
    if (final) return;
    await wait(5000);
  }
}

if (process.argv[1] && import.meta.url === pathToFileURL(resolve(process.argv[1])).href) {
  const mode = process.argv[2];
  if (mode === '--check' || mode === '--apply') {
    console.log(await syncProject(new Github(), activeItem(), mode === '--apply'));
  } else {
    await observe(mode, Number(process.argv[3]));
  }
}
