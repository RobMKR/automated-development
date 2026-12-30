import { lstatSync } from 'node:fs';
import { join } from 'node:path';
import { check } from './check.mjs';
import { serverFor, StaleHistory } from './dashboard-server.mjs';
import { historyReader, inboxPage, localInbox, updateInbox } from './inbox.mjs';
import { offline, settings, stateDir } from './settings.mjs';
import { claimWriter } from './writer.mjs';

export function startOffline() {
  check(offline && localInbox, 'Expected the offline Inbox command');
  const history = historyReader();
  const server = serverFor({
    status() {
      return { inbox: inboxPage(history()) };
    },
    action(op, data) {
      if (op === 'history') {
        check(typeof data.version === 'string' && data.version, 'Expected a history version');
        if (history(data.version).version !== data.version) throw new StaleHistory();
        return updateInbox(op, data, stateDir, history);
      }
      check(op === 'read' || op === 'alerts', 'Inbox only');
      const lock = lstatSync(join(stateDir, 'writer.sqlite'), { throwIfNoEntry: false });
      check(!lock || lock.isFile(), 'Invalid writer lock');
      const release = claimWriter(stateDir);
      try {
        return updateInbox(op, data, stateDir, history);
      } finally {
        release();
      }
    },
  }, settings.port, { offline: true });
  server.once('error', () => {
    console.error('Could not open the local Inbox. Check the configured port.');
    process.exitCode = 1;
  });
  server.listen(settings.port, '127.0.0.1', () => {
    console.log('Offline Inbox · http://127.0.0.1:' + settings.port);
  });
}
