import { check } from './check.mjs';
import { dependencies, reference } from './issue-selector.mjs';

// Only keep identity and completion evidence. Never import a foreign issue's
// title, body, comments or labels into a task or a worker prompt.
function evidence(row, native) {
  const repo = row?.repository_url?.match(/^https:\/\/api\.github\.com\/repos\/([\w-]+\/[\w.-]+)$/i)?.[1];
  check(repo && !row.pull_request && Number.isSafeInteger(row.number) && row.number > 0 &&
    typeof row.node_id === 'string' && row.node_id && ['open', 'closed'].includes(row.state),
    'Invalid GitHub blocker');
  return {
    ref: reference(repo, row.number), id: row.node_id, native,
    completed: row.state === 'closed' && row.state_reason === 'completed',
  };
}

export async function withBlockers(gh, issue, cache = new Map()) {
  if (issue.state !== 'open' || issue.pull_request) return issue;
  let declared;
  try {
    declared = dependencies(issue.body);
  } catch {
    return issue; // The selector reports the original declaration error.
  }
  try {
    const summary = issue.issue_dependencies_summary;
    if (summary !== undefined)
      check(Number.isSafeInteger(summary?.total_blocked_by) && summary.total_blocked_by >= 0 &&
        Number.isSafeInteger(summary.blocked_by) && summary.blocked_by >= 0 &&
        summary.blocked_by <= summary.total_blocked_by, 'Invalid GitHub dependency summary');
    const rows = summary?.total_blocked_by === 0 ? [] :
      await gh.list('issues/' + issue.number + '/dependencies/blocked_by');
    const found = new Map();
    for (const row of rows) {
      const entry = evidence(row, true);
      check(!found.has(entry.ref), 'Duplicate blocker');
      found.set(entry.ref, entry);
    }
    if (summary) check(rows.length === summary.total_blocked_by &&
      rows.filter(row => row.state === 'open').length === summary.blocked_by, 'Incomplete blocker list');

    const external = declared.filter(ref => typeof ref === 'string' && !found.has(ref));
    // Bound text-driven GETs across the entire inventory, including failed
    // lookups. A fresh single-issue read uses a new cache for claim checks.
    check(cache.size + external.filter(ref => !cache.has(ref)).length <= 10,
      'External dependency lookup limit reached');
    for (const ref of external) {
      if (!cache.has(ref)) {
        cache.set(ref, null);
        const [repo, number] = ref.split('#');
        const row = await gh.api('repos/' + repo + '/issues/' + number, 'GET', undefined, true);
        const entry = evidence(row, false);
        check(entry.ref === ref, 'External dependency changed');
        cache.set(ref, entry);
      }
      check(cache.get(ref), 'Unavailable external dependency');
      found.set(ref, cache.get(ref));
    }
    if (!found.size) return issue;
    const blockerEvidence = [...found.values()].sort((a, b) => String(a.ref).localeCompare(String(b.ref)));
    return { ...issue, blockerEvidence };
  } catch (error) {
    gh.signal?.throwIfAborted();
    return { ...issue, blockersUnavailable: true };
  }
}
