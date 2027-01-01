import { settings } from './settings.mjs';
import { issueOrder } from './issue-order.mjs';
import defaults from './config.json' with { type: 'json' };
import { parseArgs } from 'node:util';

export const help = `Automated Development

npm run runner -- [options]
  --hours 8       Maximum wall time in hours (fractions allowed, up to 24)
  --minutes 90    Alternatively set a maximum of 1–1440 minutes
  --battery 25    Stop at or below this battery percentage when unplugged (1–99)
  --reserve 60    Stop at or below this remaining weekly Codex % (1–95, self-development 30–95)
                  Start new issues only above reserve + 5 points
  --issues 10     Maximum issues to attempt (1–100)
  --rounds 3      Maximum Sol/Astra rounds per issue (1–10)
  --order priority-asc,date-asc    Queue by urgency and creation date in either order (asc or desc)
  --slack         Send issue threads, clarification alerts and a run summary to the configured Slack channel
  --draft-only    Leave approved PRs in draft for the owner
  --plan          Read-only queue preview
  --doctor        Check account, repository, labels, models, battery and usage
  --init          Install missing automation labels without starting work
  --queue-rebase N@SHA  Queue a conflict-resolved draft on this Mac
  --queue N       Mark one open task ready for the next run
  --report        Show the latest local summary
  --pause         Save and pause after the current stage
  --after         Finish the current issue, then stop
  --continue      Cancel pending pause or stop after issue
  --stop          Interrupt now and keep the checkpoint
  --resume        Resume a saved run with its original settings

With no mode flag, process the approved queue once and exit. No recurring schedule.
Example: npm run runner -- --hours 4 --battery 30 --reserve 20 --issues 3`;

export function options(args) {
  const flags = [
    'help',
    'plan',
    'doctor',
    'init',
    'report',
    'stop',
    'pause',
    'after',
    'continue',
    'resume',
    'recover',
    'draft-only',
    'slack',
  ];
  const values = [
    'hours',
    'minutes',
    'battery',
    'reserve',
    'issues',
    'rounds',
    'queue',
    'order',
    'resume-issue',
    'queue-rebase',
    'checkpoint',
  ];
  const { values: v } = parseArgs({
    args,
    options: Object.fromEntries(
      [...flags, ...values].map((k) => [k, { type: flags.includes(k) ? 'boolean' : 'string' }]),
    ),
  });
  function get(k, fallback, low, high, decimal = false) {
    if (v[k] === undefined) return fallback;
    const n = Number(v[k]);
    if (
      !/^\d+(?:\.\d+)?$/.test(v[k]) ||
      !Number.isFinite(n) ||
      (!decimal && !Number.isInteger(n)) ||
      n < low ||
      n > high
    )
      throw Error('Invalid --' + k + ' (range ' + low + ' to ' + high + ')');
    return n;
  }
  const modes = [...flags.slice(0, -2), 'queue', 'resume-issue', 'queue-rebase'].filter(
    (k) => v[k] !== undefined,
  );
  if (modes.length > 1 || (v.hours !== undefined && v.minutes !== undefined))
    throw Error('Choose one mode and one time limit');
  if (v.checkpoint !== undefined && (!(v.resume || v.recover) ||
      !/^[a-f0-9-]{36}:[a-f0-9]{64}$/.test(v.checkpoint)))
    throw Error('Invalid checkpoint selector');
  if ((v.resume || v.recover) && (Object.keys(v).length !== (v.checkpoint ? 2 : 1) ||
      args.length !== (v.checkpoint ? 3 : 1)))
    throw Error('Resume uses saved settings. Remove conflicting run options.');
  const rebase = v['queue-rebase'];
  if (rebase !== undefined && !/^[1-9]\d{0,7}@[a-f0-9]{40}$/.test(rebase))
    throw Error('Expected --queue-rebase NUMBER@HEAD');
  const resume = v['resume-issue'];
  if (resume !== undefined && !/^[1-9]\d{0,7}@[a-f0-9]{40}$/.test(resume))
    throw Error('Expected --resume-issue NUMBER@HEAD');
  const reserve = get('reserve', defaults.stopAtPercent, settings.selfDevelopment ? 30 : 1, 95);
  return {
    ...defaults,
    order: issueOrder(v.order),
    slack: !!v.slack,
    mode: modes[0] ?? 'run',
    ...(v.checkpoint && { expectedCheckpoint: v.checkpoint }),
    queue: get('queue', undefined, 1, 99999999),
    maxHours:
      v.minutes === undefined
        ? get('hours', defaults.maxHours, 1 / 60, 24, true)
        : get('minutes', 0, 1, 1440) / 60,
    batteryPercent: get('battery', defaults.batteryPercent, 1, 99),
    stopAtPercent: reserve,
    startAbovePercent: Math.min(99, reserve + 5),
    maxIssues: resume ? 1 : get('issues', defaults.maxIssues, 1, 100),
    ...(rebase && { rebaseIssue: Number(rebase.split('@')[0]), rebaseHead: rebase.split('@')[1] }),
    ...(resume && { resumeIssue: Number(resume.split('@')[0]), resumeHead: resume.split('@')[1] }),
    maxRounds: get('rounds', defaults.maxRounds, 1, 10),
    autoMerge: settings.delivery === 'direct' && settings.merge && !v['draft-only'],
  };
}
