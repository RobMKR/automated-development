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
import { settings, stateDir } from './settings.mjs';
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
      const record = JSON.parse(readFileSync(this.file(i.number), 'utf8'));
      check(
        ['ready', 'running', 'review', 'blocked', 'needs-input', 'reviewed', 'human-review'].includes(
          record.state,
        ),
        'Unknown local status',
      );
      labels.push({ name: prefix + record.state });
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
  async queuedByOwner(n) {
    check(names(await this.issue(n)).includes(prefix + 'ready'), 'Missing local queue authorization');
  }
  async setState(n, next, expected) {
    const current = await this.issue(n);
    const state = names(current)
      .find((l) => l.startsWith(prefix))
      ?.slice(prefix.length);
    check((state ?? null) === (expected ?? null), 'Local queue changed');
    const path = this.file(n);
    if (next) {
      const temp = path + '.' + crypto.randomUUID();
      writeFileSync(temp, JSON.stringify({ state: next }), { flag: 'wx', mode: 0o600 });
      renameSync(temp, path);
    } else unlinkSync(path);
    return this.project(current);
  }
  async handoff(item, role, status, report) {
    const ref = 'local-' + (item.handoffs.length + 1);
    item.handoffs.push({
      local: true,
      n: item.number,
      url: ref,
      body: '[Automation][' + role + '][' + status + '] issue=' + item.number + '\n\n' + report,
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
        const { title, body } = JSON.parse(readFileSync(path, 'utf8'));
        check(
          typeof title === 'string' &&
            title.trim() &&
            title.length <= 200 &&
            typeof body === 'string' &&
            body.trim(),
          'Expected local issue title and body',
        );
        return this.project({
          number: parseInt(file, 10),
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
