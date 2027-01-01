import { requireClaim } from './check.mjs';
import { createHash } from 'node:crypto';
import {
  readFileSync,
  writeFileSync,
  renameSync,
  unlinkSync,
  readdirSync,
  realpathSync,
  lstatSync,
} from 'node:fs';
import { dirname, join } from 'node:path';
import { fingerprint, settings, stateDir } from './settings.mjs';
import { Github, check } from './github.mjs';
import { prefix, names } from './issue-selector.mjs';

// Local queues never consume labels from a different installation. GitHub is read-only.
export class LocalQueue extends Github {
  constructor(signal, dir = stateDir) {
    super(signal);
    this.dir = dir;
    this.local = true;
  }
  async api(path, method = 'GET', body, global) {
    check(method === 'GET', 'Local queue cannot write to GitHub');
    return super.api(path, method, body, global);
  }
  file(n) {
    check(Number.isSafeInteger(n) && n > 0, 'Invalid issue');
    return join(this.dir, 'issue-' + n + '.json');
  }
  project(i) {
    const labels = i.labels.filter((l) => !l.name.startsWith(prefix));
    try {
      const record = this.record(i.number);
      check(
        ['ready', 'running', 'review', 'blocked', 'needs-input', 'reviewed', 'human-review'].includes(
          record.state,
        ),
        'Unknown local status',
      );
      // Local profiles can share a checkout. A private answer only grants
      // its owner permission to claim or retire this queue entry.
      const foreign = record.reply && record.reply.binding !== fingerprint;
      labels.push({ name: prefix + (foreign ? 'blocked' : record.state) });
    } catch (e) {
      if (e.code !== 'ENOENT') throw e;
    }
    return { ...i, labels };
  }
  async issues() {
    return (await super.issues()).map((i) => this.project(i));
  }
  async issue(n) {
    return this.project(await super.issue(n));
  }
  async init() {
    throw Error('Local mode needs no GitHub labels');
  }
  async requireLabels() {}
  // Bind the approval and any reply together. Legacy Ready files lack an
  // approval ID, so bind them to the original file until the next rename.
  readyIdentity(n, record) {
    const hash = createHash('sha256').update(JSON.stringify(record));
    if (!record.approvalId) {
      const { dev, ino, birthtimeNs, ctimeNs } = lstatSync(this.file(n), { bigint: true });
      hash.update([dev, ino, birthtimeNs, ctimeNs].join(':'));
    }
    return hash.digest('hex');
  }
  async queuedByOwner(n, phase = 'ready') {
    const record = this.record(n);
    requireClaim(record.state === phase && (!record.reply || record.reply.binding === fingerprint),
      'Missing local queue authorization');
    if (phase === 'ready') return this.readyIdentity(n, record);
    check(['running', 'blocked'].includes(phase) && record.authorization, 'Unbound local claim');
    return record.authorization;
  }
  record(n) {
    return JSON.parse(readFileSync(this.file(n), 'utf8'));
  }
  async setState(n, next, expected, previous, transition = {}) {
    const current = await this.issue(n);
    const state = names(current)
      .find((l) => l.startsWith(prefix))
      ?.slice(prefix.length);
    check((state ?? null) === (expected ?? null), 'Local queue changed');
    const path = this.file(n);
    if (state) {
      const { reply } = this.record(n);
      check(!reply || reply.binding === fingerprint, 'Private clarification belongs to another profile');
    }
    if (expected === 'ready' && transition.authorization)
      check(transition.authorization === this.readyIdentity(n, this.record(n)), 'Local queue authorization changed');
    if (next) {
      // Commit the private reply and the ready label with one rename.
      const record = { state: next };
      if (next === 'ready') record.approvalId = crypto.randomUUID();
      if (expected === 'ready' && ['running', 'blocked'].includes(next)) {
        check(transition.authorization, 'Missing local claim authorization');
        record.authorization = transition.authorization;
      }
      if (next === 'needs-input' && transition.question) record.question = transition.question;
      if (transition.reply) {
        check(
          next === 'ready' && expected === 'needs-input' &&
            this.record(n).question === transition.reply.question,
          'Question changed',
        );
        await transition.verify(current);
        const pending = this.record(n);
        check(pending.state === expected && pending.question === transition.reply.question, 'Question changed');
        record.reply = { ...transition.reply, messageVersion: 1, messageId: crypto.randomUUID() };
      }
      const temp = path + '.' + crypto.randomUUID();
      writeFileSync(temp, JSON.stringify(record), { flag: 'wx', mode: 0o600 });
      renameSync(temp, path);
    } else {
      // Removing a ready issue cancels its authorization. Keep an accepted
      // reply readable even if no subsequent claim checkpoint exists.
      const { reply } = this.record(n);
      if (reply && /^[a-f0-9]{64}$/.test(reply.question))
        renameSync(path, join(this.dir, 'reply-' + reply.question + '.json'));
      else unlinkSync(path);
    }
    return this.project(current);
  }
  async handoff(item, role, status, report, recovering = false) {
    const body = '[Automation][' + role + '][' + status + '] issue=' + item.number + '\n\n' + report;
    // A transition checkpoint can already include its local handoff.
    const last = item.handoffs.at(-1);
    if (recovering && last?.local && last.head === item.head && last.body === body) return last.url;
    const ref = 'local-' + (item.handoffs.length + 1);
    item.handoffs.push({
      ...(item.attemptId && { messageId: crypto.randomUUID() }),
      local: true,
      time: new Date().toISOString(),
      n: item.number,
      url: ref,
      body,
      head: item.head,
    });
    return ref;
  }
}
// Local issue files supply scope only. They never carry queue authorization.
export class FileQueue extends LocalQueue {
  localIssues = true;
  async api() {
    throw Error('Local issues cannot use the GitHub API');
  }
  async preflight() {
    await this.issues();
  }
  async list(path) {
    check(['labels', 'pulls?state=open'].includes(path), 'Unexpected local issue request');
    return [];
  }
  async comments() {
    return [];
  }
  async issues() {
    const dir = join(dirname(this.dir), 'issues');
    check(realpathSync(dir) === dir, 'Unexpected issue directory');
    return readdirSync(dir)
      .filter((f) => f.endsWith('.json'))
      .map((file) => {
        const path = join(dir, file);
        const stat = lstatSync(path);
        check(
          /^[1-9]\d{0,7}\.json$/.test(file) && stat.isFile() && stat.size <= 64000,
          'Expected a local issue named NUMBER.json',
        );
        const { title, body, continues } = JSON.parse(readFileSync(path, 'utf8'));
        const number = parseInt(file, 10);
        check(continues === undefined || (Number.isSafeInteger(continues) && continues > 0 && continues < number),
          'Expected continues to identify an earlier local issue');
        check(
          typeof title === 'string' &&
            title.trim() &&
            title.length <= 200 &&
            typeof body === 'string' &&
            body.trim(),
          'Expected local issue title and body',
        );
        return this.project({
          number,
          ...(continues !== undefined && { continues }),
          title,
          body,
          labels: [],
          state: 'open',
          created_at: stat.birthtime.toISOString(),
        });
      });
  }
  async issue(n) {
    const issue = (await this.issues()).find((i) => i.number === n);
    check(issue, 'Local issue unavailable');
    return issue;
  }
}
export const client = (signal) =>
  settings.localIssues
    ? new FileQueue(signal)
    : settings.delivery === 'local'
      ? new LocalQueue(signal)
      : new Github(signal);
