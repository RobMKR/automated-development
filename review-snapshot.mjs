const sha = /^[0-9a-f]{40}$/;
export function stoppedReview(item, n) {
  return (
    item?.status === 'stopped' &&
    item.stage === 'review' &&
    item.label === 'review' &&
    hasSolRevision(item, n)
  );
}

export function hasSolRevision(item, n) {
  if (
    !item ||
    item.number !== n ||
    item.checkpoint ||
    item.merge ||
    item.workerPid ||
    !item.path ||
    !item.branch ||
    !Number.isSafeInteger(item.pr) ||
    item.pr <= 0 ||
    !sha.test(item.base) ||
    !sha.test(item.head) ||
    !Number.isSafeInteger(item.round) ||
    item.round < 1 ||
    !Array.isArray(item.handoffs)
  )
    return false;
  const latest = item.handoffs.filter((h) => h.n === item.pr).at(item.status === 'blocked' ? -2 : -1);
  const role = item.round === 1 ? 'IMPLEMENTED' : 'FIXES';
  return (
    item.handoffs[0]?.n === n &&
    item.handoffs[0]?.body?.split('\n')[0] === '[Automation][Astra][READY] issue=' + n &&
    latest?.n === item.pr &&
    latest.body?.split('\n')[0] ===
      '[Automation][Sol][' +
        role +
        '] issue=' +
        n +
        ' pr=' +
        item.pr +
        ' round=' +
        item.round +
        ' head=' +
        item.head
  );
}
