import { spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { existsSync } from 'node:fs';
import { run } from './process.mjs';

const bundled = '/Applications/ChatGPT.app/Contents/Resources/codex-cli/CodexCLI.app/Contents/MacOS/codex';
export const codex = existsSync(bundled) ? bundled : 'codex';

export function remaining(snapshot, now = Date.now()) {
  const bucket = snapshot?.rateLimitsByLimitId?.codex ?? snapshot?.rateLimits;
  const windows = [bucket?.primary, bucket?.secondary].filter(Boolean);
  const weekly = windows.find((w) => w.windowDurationMins === 10080);
  if (
    !weekly ||
    (bucket.limitId && bucket.limitId !== 'codex') ||
    !Number.isFinite(weekly.resetsAt) ||
    weekly.resetsAt * 1000 <= now ||
    windows.some((w) => !Number.isFinite(w.usedPercent) || w.usedPercent < 0 || w.usedPercent > 100)
  )
    throw Error('Missing, stale or invalid weekly Codex usage');
  if (bucket.spendControlReached || bucket.rateLimitReachedType || windows.some((w) => w.usedPercent >= 100))
    throw Error('Codex usage limit reached');
  return 100 - weekly.usedPercent;
}

// Only request read-only account and model metadata over the local stdio protocol.
export async function usageClient(signal) {
  const child = spawn(codex, ['app-server', '--stdio'], {
    stdio: ['pipe', 'pipe', 'ignore'],
    signal,
  });
  let sequence = 0;
  const pending = new Map();
  const send = (obj) => child.stdin.write(JSON.stringify(obj) + '\n');
  function close() {
    for (const reject of pending.values()) reject(Error('Codex usage connection lost'));
    pending.clear();
    child.kill();
  }
  child.on('error', close);
  child.stdin.on('error', close);
  child.on('exit', close);
  const lines = createInterface({ input: child.stdout });
  function call(method, params = {}) {
    if (child.killed || child.exitCode !== null) throw Error('Codex app-server unavailable');
    const id = ++sequence;
    return new Promise((resolve, reject) => {
      const timer = setTimeout(() => finish(Error('Timeout reading ' + method)), 15000);
      function finish(error, result) {
        clearTimeout(timer);
        pending.delete(id);
        if (error) reject(error);
        else resolve(result);
      }
      pending.set(id, finish);
      send({ method, params, id });
    });
  }
  lines.on('line', (line) => {
    try {
      const { id, result, error, method } = JSON.parse(line);
      if (!method) pending.get(id)?.(error && Error('Codex read failed: ' + error.message), result);
    } catch {
      close();
    }
  });
  try {
    await call('initialize', { clientInfo: { name: 'automation_automated_development', version: '1.0.0' } });
    send({ method: 'initialized' });
    return {
      close,
      read: async () => remaining(await call('account/rateLimits/read')),
      async models() {
        const all = [];
        let cursor;
        do {
          const page = await call('model/list', { cursor, limit: 100 });
          all.push(...page.data.map((m) => m.model));
          cursor = page.nextCursor;
        } while (cursor);
        return all;
      },
    };
  } catch (error) {
    close();
    throw error;
  }
}

export function selectModels(models) {
  function latest(role) {
    const result = models
      .filter((m) => new RegExp('^gpt-[0-9]+(?:[.][0-9]+)?-' + role + '$').test(m))
      .sort((a, b) => b.localeCompare(a, 'en', { numeric: true }))[0];
    if (!result) throw Error('No available ' + role + ' model');
    return result;
  }
  return { Astra: latest('astra'), Sol: latest('sol') };
}

export function monitor(client, config, control, report, save) {
  let active;
  async function refresh(starting) {
    control.signal.throwIfAborted();
    try {
      active ??= Promise.all([client.read(), client.power()]);
      const [left, power] = await active;
      control.signal.throwIfAborted();
      report.batteryPercent = power?.battery;
      report.onAC = power?.onAC === true;
      if (!Number.isFinite(left) || left > 100 || left < 0) throw Error('Codex usage unavailable');
      report.initialPercent ??= left;
      report.remainingPercent = left;
      save();
      checkPower(power, config.batteryPercent);
      if (left <= config.stopAtPercent || (starting && left <= config.startAbovePercent))
        throw Error('Weekly usage reserve reached (' + left + '% remaining)');
    } catch (err) {
      control.abort(err);
      throw err;
    } finally {
      active = null;
    }
  }
  const timer = setInterval(() => refresh(false).catch(() => {}), config.pollSeconds * 1000);
  return { refresh, close: () => clearInterval(timer) };
}

export function checkPower(power, floor) {
  const battery = power?.battery;
  if (!Number.isFinite(battery) || battery > 100 || battery < 0) throw Error('Mac battery unavailable');
  if (power.onAC !== true && battery <= floor) throw Error('Battery threshold reached (' + battery + '%)');
}

export async function readPower(signal) {
  return parsePower(await run('/usr/bin/pmset', ['-g', 'batt'], { signal, timeout: 5000 }));
}

export function parsePower(pmset) {
  const value = pmset.match(/InternalBattery[^\n]*?\s(\d{1,3})%/);
  if (!value || Number(value[1]) > 100) throw Error('Mac battery level unavailable');
  // Optimized charging can pause even while the adapter powers the Mac.
  const onAC = /^Now drawing from 'AC Power'\s*$/.test(pmset.split('\n', 1)[0]);
  return { battery: Number(value[1]), onAC };
}
