import { privateAccess } from './private-storage.mjs';
import { settings, stateDir, offline, offlineAccess, fixture } from './settings.mjs';
import { serverFor } from './dashboard-http.mjs';
import { historyReader, inboxPage, inboxAction } from './inbox.mjs';

export function offlineDashboard(dir = stateDir) {
  const access = dir === stateDir && offline ? offlineAccess : privateAccess(dir);
  const history = historyReader('.');
  const page = (box) => ({
    ...box,
    messages: box.messages.map(({ question, ...message }) => message),
  });
  return {
    offline: true,
    status() {
      return access(() => ({ offline: true, inbox: page(inboxPage(history())) }));
    },
    action(op, data) {
      const result = access(() => inboxAction(op, data, '.', history));
      if (result?.inbox) return { inbox: page(result.inbox) };
      return result;
    },
  };
}

export function startOffline() {
  if (!offline || fixture) throw Error('Expected an offline dashboard profile');
  const server = serverFor(offlineDashboard());
  server.on('error', () => {
    console.error('Offline Inbox unavailable. Check the profile port.');
    process.exitCode = 1;
  });
  server.listen(settings.port, '127.0.0.1', () => {
    console.log('Offline Inbox · http://127.0.0.1:' + settings.port);
  });
}
