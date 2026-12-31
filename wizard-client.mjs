const token = location.hash.slice(1);
history.replaceState(null, '', '/');
const byId = (id) => document.getElementById(id);
const alertBox = document.querySelector('[role=alert]');
const status = document.querySelector('[role=status]');
let project, review, repo;
let checks = [];

function message(reason) {
  alertBox.textContent = reason;
  alertBox.hidden = !reason;
  if (reason) alertBox.focus();
}
function show(id, step) {
  message('');
  for (const section of document.querySelectorAll('section')) section.hidden = section.id !== id;
  document.querySelectorAll('li').forEach((item, i) => {
    if (i + 1 === step) item.setAttribute('aria-current', 'step');
    else item.removeAttribute('aria-current');
  });
  byId('cancel').hidden = !step;
  byId(id).querySelector('h1').focus();
}

async function request(action, payload, done) {
  if (byId('steps').disabled) return;
  message('');
  byId('steps').disabled = true;
  status.textContent = action === 'save' ? 'Rechecking and saving…' :
    action === 'inspect' ? 'Checking Git, Docker and GitHub…' : 'Please wait…';
  const offline = 'Connection lost. Check the Terminal wizard and try again.';
  try {
    const response = await fetch('/' + action, {
      method: 'POST',
      headers: { 'Content-Type': 'application/json', 'X-Wizard': token },
      body: JSON.stringify(payload),
    });
    const result = await response.json();
    // Restore focusability before moving to the next step.
    byId('steps').disabled = false;
    if (response.ok) done(result);
    else message(result.error || offline);
  } catch {
    message(action === 'save' ? offline + ' Retry Save to confirm whether it completed.' : offline);
  } finally {
    byId('steps').disabled = false;
    status.textContent = '';
  }
}

function updateOrder() {
  for (const button of byId('scripts').children)
    button.setAttribute('aria-pressed', String(checks.includes(button.textContent)));
  byId('order').textContent = checks.join(' → ') || 'Select a test or check';
  const required = checks.includes('migrate');
  byId('postgres').disabled = required;
  byId('postgres').checked = required || project.postgres;
  byId('database').textContent = required
    ? 'PostgreSQL will run because migrate requires it.'
    : byId('postgres').checked ? 'PostgreSQL enabled for checks.' : 'PostgreSQL off.';
}
function permissions() {
  const direct = byId('direct').checked;
  byId('permissions').hidden = !direct;
  byId('visibility').hidden = project.private;
  byId('merge').disabled = !project.squash;
  byId('policy').textContent = project.squash
    ? 'With merge permission, CLI runs merge by default unless you pass --draft-only. Check the dashboard switch before starting.'
    : 'Squash merge is unavailable for this repository.';
  if (!direct) byId('public').checked = byId('merge').checked = false;
}
function configure(result) {
  project = result;
  checks = [...project.checks];
  byId('target').textContent = [repo, project.private ? 'Private' : 'Public', project.account,
    'main @ ' + project.head.slice(0, 12), project.framework].join(' · ');
  byId('scripts').replaceChildren();
  for (const name of project.scripts) {
    const button = document.createElement('button');
    button.textContent = name;
    button.onclick = () => {
      checks = checks.includes(name) ? checks.filter((value) => value !== name) : [...checks, name];
      updateOrder();
    };
    byId('scripts').append(button);
  }
  byId('name').value = project.name;
  byId('port').value = project.port;
  byId('postgres').checked = project.postgres;
  byId('public').checked = byId('direct').checked = byId('merge').checked = false;
  permissions();
  updateOrder();
  show('checks', 2);
}

function summarize(result) {
  review = result.review;
  const rows = {
    Repository: repo,
    Visibility: project.private ? 'Private' : 'Public',
    Account: project.account,
    'Verified main': project.head,
    Profile: result.name,
    Dashboard: '127.0.0.1:' + result.port,
    Checks: result.checks.join(' → '),
    PostgreSQL: result.postgres ? 'On' : 'Off',
    Delivery: result.publicDelivery ? 'Direct · public writes' : result.delivery,
    Merge: result.merge ? 'Allowed · CLI defaults to merge' : 'Off',
    Integrations: 'Off',
  };
  byId('details').replaceChildren();
  for (const [label, value] of Object.entries(rows)) {
    const term = document.createElement('dt'), description = document.createElement('dd');
    term.textContent = label;
    description.textContent = value;
    byId('details').append(term, description);
  }
  show('summary', 4);
}

byId('detect').onclick = () => request('detect', {}, (result) => {
  repo = result.repo;
  byId('repo').textContent = repo;
  byId('detect').textContent = 'Recheck local origin';
  byId('origin').hidden = false;
  byId('inspect').focus();
});
byId('inspect').onclick = () => request('inspect', { repo }, configure);
byId('project').onclick = () => {
  byId('detect').hidden = false;
  byId('origin').hidden = true;
  show('choose', 1);
};
byId('clear').onclick = () => {
  checks = [];
  updateOrder();
};
byId('postgres').onchange = () => {
  project.postgres = byId('postgres').checked;
  updateOrder();
};
byId('settings').onclick = () => {
  if (!checks.some((name) => /^(test|check)(:|$)/.test(name)))
    return message('Select at least one test or check script to continue.');
  show('preferences', 3);
};
byId('direct').onchange = permissions;
byId('previous').onclick = () => show('checks', 2);
byId('review').onclick = () => request('review', {
  inspection: project.inspection, checks, name: byId('name').value, port: Number(byId('port').value),
  postgres: byId('postgres').checked, direct: byId('direct').checked,
  public: byId('public').checked, merge: byId('merge').checked,
}, summarize);
byId('edit').onclick = () => request('edit', { review }, () => show('preferences', 3));
byId('command').onfocus = () => {
  const range = document.createRange();
  range.selectNodeContents(byId('command'));
  window.getSelection().removeAllRanges();
  window.getSelection().addRange(range);
};
byId('save').onclick = () => request('save', { review }, ({ name, port, warning }) => {
  byId('registered').textContent = repo + ' · ' + name + ' · ' + port;
  byId('cleanup').textContent = warning || '';
  byId('cleanup').hidden = !warning;
  byId('verify').textContent = 'npm run verify -- --profile ' + name;
  byId('labels').hidden = !byId('direct').checked;
  byId('init').textContent = 'npm run runner -- --profile ' + name + ' --init';
  byId('command').textContent = 'npm start -- --profile ' + name;
  byId('address').textContent = 'Open http://127.0.0.1:' + port + ' and confirm ' + repo + ' in the header.';
  show('complete');
});
byId('cancel').onclick = () => request('cancel', {}, () => show('cancelled'));
show('choose', 1);
