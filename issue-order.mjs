// Shared by the picker, the queue preview, and each selection in a run.
export const defaultOrder = 'priority-asc,date-asc';
const maxOrderLength = 1800;

export function issueOrder(value = defaultOrder) {
  if (
    typeof value !== 'string' ||
    value.length > maxOrderLength ||
    !/^(priority-(asc|desc),date-(asc|desc)|date-(asc|desc),priority-(asc|desc))(:[1-9]\d{0,7}(,[1-9]\d{0,7})*)?$/.test(
      value,
    )
  )
    throw Error('Choose urgency and creation date once each, with asc or desc');
  const ids = value.split(':')[1]?.split(',');
  if (ids && new Set(ids).size !== ids.length) throw Error('Duplicate issue in queue order');
  return value;
}

export function compareIssues(order = defaultOrder) {
  const dateFirst = issueOrder(order).startsWith('date');
  // The suffix ranks already-approved tasks. Eligibility is always evaluated separately.
  const positions = new Map(
    order
      .split(':')[1]
      ?.split(',')
      .map((id, i) => [Number(id), i]),
  );
  const urgency = order.includes('priority-asc') ? 1 : -1;
  const chronology = order.includes('date-asc') ? 1 : -1;
  const rank = (i) => Number(/^P(\d+)/.exec(i.priority)?.[1]) || 0;
  return (a, b) => {
    const manual = (positions.get(a.number) ?? positions.size) - (positions.get(b.number) ?? positions.size);
    if (manual) return manual;
    const x = rank(a),
      y = rank(b);
    const priority = x && y ? (x - y) * urgency : Number(!x) - Number(!y);
    const first = a.created_at || '',
      second = b.created_at || '';
    const missing = Number(!first) - Number(!second);
    // GitHub supplies ISO timestamps in UTC. Group by calendar day when date leads.
    const day = missing || first.slice(0, 10).localeCompare(second.slice(0, 10)) * chronology;
    const exact = missing || first.localeCompare(second) * chronology;
    return (dateFirst ? day || priority : priority) || exact || (a.number - b.number) * chronology;
  };
}

// Use the requested order only to break ties between tasks whose visible
// prerequisites are already above them. Never use this to authorize work.
export function queueLayout(issues, order = defaultOrder, current) {
  const rows = issues.filter((i) => i.state);
  const visible = new Set(rows.map((i) => i.number));
  const requires = new Map(
    rows.map((i) => {
      // A dashboard still running the previous server exposes waitFor and next.
      const legacy = i.reason?.startsWith('Unfinished dependency ')
        ? [...i.reason.matchAll(/#(\d+)/g)].map((m) => Number(m[1]))
        : [];
      const deps = i.requires ?? [i.waitFor, i.next, ...legacy];
      return [i.number, new Set(deps.filter((n) => visible.has(n)))];
    }),
  );
  const compare = compareIssues(order);
  const rank = (i) => {
    if (i.number === current) return -1;
    if (i.state !== 'ready') return 2;
    return order.includes(':') || i.order >= 0 ? 0 : 1;
  };
  rows.sort((a, b) => rank(a) - rank(b) || (a.state === 'ready' ? compare(a, b) : 0));
  const sorted = [];
  const remaining = new Set(visible);
  while (remaining.size) {
    const next = rows.find(
      (i) => remaining.has(i.number) && ![...requires.get(i.number)].some((n) => remaining.has(n)),
    );
    if (!next) break;
    remaining.delete(next.number);
    sorted.push(next);
  }
  // A cycle has no legal order. Keep every row visible for diagnosis.
  const cycle = remaining.size > 0;
  if (cycle) sorted.push(...rows.filter((i) => remaining.has(i.number)));
  const ids = sorted.filter((i) => i.state === 'ready').map((i) => i.number);
  const limits = new Map(ids.map((id) => [id, { min: 0, max: ids.length - 1 }]));
  // In a valid order a single row can move between its last prerequisite
  // and first dependent. Those bounds also protect every transitive edge.
  let index = 0;
  for (const i of sorted) {
    if (i.state !== 'ready') {
      // Paused rows have no drag handle and must stay fixed.
      for (const [pos, id] of ids.entries()) {
        const bound = limits.get(id);
        if (pos < index) bound.max = Math.min(bound.max, index - 1);
        else bound.min = Math.max(bound.min, index);
      }
      continue;
    }
    for (const dep of requires.get(i.number)) {
      if (!limits.has(dep)) continue;
      const bound = limits.get(i.number);
      bound.min = Math.max(bound.min, ids.indexOf(dep) + 1);
      limits.get(dep).max = Math.min(limits.get(dep).max, index - 1);
    }
    index++;
  }
  return { sorted, ids, limits, cycle };
}

export function reconcileOrder(issues, order) {
  const [base, manual] = issueOrder(order).split(':');
  if (!manual) return base;
  const { ids, cycle } = queueLayout(issues, order);
  if (cycle || !ids.length) return base;
  const ranked = new Set(manual.split(',').map(Number));
  // Include any newly queued prerequisites, but leave new trailing tasks
  // under automatic sorting until the user explicitly ranks them.
  const last = ids.findLastIndex((id) => ranked.has(id));
  const repaired = base + ':' + ids.slice(0, last + 1).join(',');
  return last === -1 || repaired.length > maxOrderLength ? base : issueOrder(repaired);
}
