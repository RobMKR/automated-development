import { owner, name } from './settings.mjs';
import { mkdirSync, readFileSync, writeFileSync, renameSync } from 'node:fs';
import { join } from 'node:path';
import { account, check } from './github.mjs';
import { names, prefix, readiness, relatedPull } from './issue-selector.mjs';

export const ready = 'Ready for development';
const query = `query AutomationMove($n:Int!, $card:ID!) {
  viewer { login id }
  node(id:$card) {
    ... on ProjectV2Item {
      id isArchived project { id public closed }
      content { ... on Issue { id } }
      status:fieldValueByName(name:"Status") { ... on ProjectV2ItemFieldSingleSelectValue { name updatedAt optionId } }
    }
  }
  repository(owner:"${owner}", name:"${name}") {
    id isPrivate
    issue(number:$n) {
      id state
      timelineItems(last:50, itemTypes:[PROJECT_V2_ITEM_STATUS_CHANGED_EVENT, LABELED_EVENT, UNLABELED_EVENT]) {
        nodes {
          __typename
          ... on ProjectV2ItemStatusChangedEvent {
            actor { __typename login ... on User { id } }
            project { ... on ProjectV2 { id } }
            previousStatus status createdAt wasAutomated
          }
          ... on LabeledEvent { createdAt label { name } }
          ... on UnlabeledEvent { createdAt label { name } }
        }
      }
    }
  }
}`;

// The same GitHub login moves cards in the browser and mirrors labels.
// Remember the exact version we emitted, even when a label is removed
// before the next poll. A lost mutation response must fail closed.
export function moveHistory(dir, apply) {
  const start = join(dir, 'since');
  if (apply) {
    mkdirSync(dir, { recursive: true, mode: 0o700 });
    try {
      writeFileSync(start, String(Date.now()), { flag: 'wx', mode: 0o600 });
    } catch (e) {
      if (e.code !== 'EEXIST') throw e;
    }
  }
  function read(file, fallback) {
    try {
      return readFileSync(file, 'utf8');
    } catch (e) {
      if (e.code === 'ENOENT') return fallback;
      throw e;
    }
  }
  const since = Number(read(start, Infinity));
  check(since > 0, 'Invalid Project activation date');
  return {
    seen(n, time) {
      const last = read(join(dir, String(n)), '0');
      if (last === 'pending') return true;
      check(Number.isFinite(Number(last)), 'Invalid Project version');
      return !(time > Math.max(since, Number(last)));
    },
    record(n, time) {
      if (!apply) return;
      const path = join(dir, String(n));
      const value = read(path, '0');
      if (time !== 'pending' && Number(value) >= time) return;
      const tmp = path + '.' + process.pid;
      writeFileSync(tmp, String(time), { mode: 0o600 });
      renameSync(tmp, path);
    },
  };
}

function verify(data, board, issue, card, time) {
  const { node, viewer, repository } = data;
  const current = repository?.issue;
  check(
    viewer?.login === account &&
      viewer.id &&
      viewer.id === board.owner &&
      repository?.id === board.repository &&
      repository.isPrivate &&
      current?.id === issue.id &&
      node?.id === card.id &&
      node.content?.id === issue.id &&
      node.project?.id === board.project &&
      !node.project.public &&
      !node.project.closed,
    'Project or issue identity changed',
  );
  if (
    current.state !== 'OPEN' ||
    node.isArchived !== false ||
    node.status?.name !== ready ||
    node.status.optionId !== card.status.optionId ||
    node.status.updatedAt !== card.status.updatedAt
  )
    return 'changed';

  const events = current.timelineItems.nodes;
  const move = events.findLast(
    (e) => e?.__typename === 'ProjectV2ItemStatusChangedEvent' && e.project?.id === board.project,
  );
  // Timeline events can appear a few seconds after the field write.
  if (!move || move.status !== ready || !(Date.parse(move.createdAt) >= time)) return 'retry';
  if (
    move.actor?.__typename !== 'User' ||
    move.actor.login !== account ||
    move.actor.id !== viewer.id ||
    move.wasAutomated !== false ||
    !move.previousStatus ||
    move.previousStatus === ready ||
    events.some((e) => e?.label?.name?.startsWith(prefix) && !(Date.parse(e.createdAt) < time))
  )
    return 'ignore';
  return 'owner';
}

export async function acceptMoves(gh, graph, board, history, apply, now = Date.now(), lookups = new Map()) {
  const requests = [],
    deferred = new Set();
  let pulls;
  for (const issue of board.issues.values()) {
    const n = issue.number;
    const card = board.cards.get(issue.id);
    if (!card || card.isArchived !== false || card.status?.name !== ready) continue;
    const time = Date.parse(card.status.updatedAt);
    check(Number.isFinite(time), 'Missing Project field version');
    if (issue.state !== 'open' || names(issue).some((l) => l.startsWith(prefix)) || history.seen(n, time)) {
      history.record(n, time);
      continue;
    }
    const option = board.fields.find((f) => f?.name === 'Status')?.options.find((o) => o.name === ready);
    check(option?.id && card.status.optionId === option.id, 'Unexpected Ready option');
    const postpone = () => deferred.add(card.id);
    if (now - time < 5000) {
      postpone();
      continue;
    }
    pulls ??= await gh.list('pulls?state=open');
    const fresh = await gh.issue(n, lookups);
    check(fresh.node_id === issue.id && fresh.number === n && !fresh.pull_request, 'Issue identity changed');
    if (fresh.state !== 'open' || names(fresh).some((l) => l.startsWith(prefix))) {
      postpone();
      continue;
    }
    const data = await graph(gh, query, { n, card: card.id });
    const result = verify(data, board, issue, card, time);
    if (result === 'changed' || (result === 'retry' && now - time < 120000)) {
      postpone();
      continue;
    }
    const info = readiness({ ...fresh, labels: [...fresh.labels, { name: prefix + 'ready' }] }, board.issues);
    const reason =
      result !== 'owner'
        ? 'Unverified move'
        : pulls.some((p) => relatedPull(n, p))
          ? 'Open pull request'
          : info.waitFor
            ? null
            : info.reason;
    if (!reason && apply) {
      const updated = await gh.setState(n, 'ready', null, fresh, { lookups });
      board.issues.set(n, { ...updated, id: issue.id });
    }
    if (!reason && !apply) postpone();
    requests.push({ number: n, result: reason || (apply ? 'queued' : 'would queue') });
    history.record(n, time);
  }
  return { requests, deferred };
}
