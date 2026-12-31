export const html = `<!doctype html>
<html lang="en">
<head>
  <meta charset="utf-8">
  <meta name="viewport" content="width=device-width, initial-scale=1">
  <title>New project · Automated Development</title>
  <link rel="stylesheet" href="/wizard.css">
  <script type="module" src="/wizard.js"></script>
</head>
<body>
<main>
  <header><strong>Automated Development</strong><span>New project</span></header>
  <ol aria-label="Registration steps">
    <li>Project</li><li>Checks</li><li>Settings</li><li>Review</li>
  </ol>
  <div class="panel">
    <p role="alert" tabindex="-1" hidden></p>
    <p role="status"></p>
    <fieldset id="steps">
      <section id="choose">
        <h1 tabindex="-1">Confirm your checkout</h1>
        <p>Use the trusted checkout selected in Terminal. To switch folders, cancel and restart with another path.</p>
        <p>Git will read the local fetch and push addresses. Confirm the repository before contacting GitHub.</p>
        <button id="detect" class="primary">Read local origin</button>
        <div id="origin" hidden>
          <h2>GitHub origin</h2><code id="repo"></code>
          <p>Inspection checks Git, local Docker and read-only GitHub metadata using your signed-in gh account.
          It reads the npm files on origin/main without fetching or running scripts.</p>
          <button class="primary" id="inspect">Confirm and inspect</button>
        </div>
      </section>
      <section hidden id="checks">
        <h1 tabindex="-1">Choose your checks</h1>
        <p id="target"></p>
        <p>Choose existing scripts in execution order. Include test, check or a variant such as test:unit.</p>
        <div id="scripts" role="group" aria-label="Available scripts"></div>
        <h2>Run order</h2>
        <code id="order" aria-live="polite"></code>
        <button id="clear">Clear selection</button>
        <label><input id="postgres" type="checkbox"> Start disposable PostgreSQL 17</label>
        <p id="database" aria-live="polite"></p>
        <div class="actions"><button id="project">Back</button><button class="primary" id="settings">Profile settings</button></div>
      </section>
      <section hidden id="preferences">
        <h1 tabindex="-1">Set up a private profile</h1>
        <div class="row">
          <label>Profile name<input id="name" maxlength="50" autocomplete="off" spellcheck="false"></label>
          <label>Dashboard port<input id="port" type="number" min="1024" max="65535" required></label>
        </div>
        <p>Use lowercase letters, digits, underscores or hyphens. Start with a letter or digit. Each dashboard needs its own loopback port.</p>
        <h2>Delivery</h2>
        <p>Local delivery reads GitHub issues and keeps the queue, commits and reviews on this Mac.</p>
        <label><input type="checkbox" id="direct"> Allow direct delivery to GitHub</label>
        <p>Direct runs write labels and comments, push branches and open draft pull requests.</p>
        <div id="permissions" hidden>
          <label id="visibility"><input type="checkbox" id="public"> Allow public disclosure of branches, comments and pull requests</label>
          <label><input type="checkbox" id="merge"> Allow approved changes to squash merge</label>
          <p id="policy"></p>
        </div>
        <p>Integrations start off. For local delivery, choose macOS alerts later in Inbox.</p>
        <div class="actions"><button id="previous">Back</button><button class="primary" id="review">Review settings</button></div>
      </section>
      <section hidden id="summary">
        <h1 tabindex="-1">Review registration</h1>
        <dl id="details"></dl>
        <p>Saving verifies the project again and creates one private profile. The dashboard and workers stay stopped.</p>
        <div class="actions"><button id="edit">Back</button><button class="primary" id="save">Verify and save</button></div>
      </section>
      <section hidden id="complete">
        <h1 tabindex="-1">Profile saved</h1>
        <p id="registered"></p>
        <p id="cleanup" hidden></p>
        <p>In the installation folder, verify the profile. Add <b>--run-checks</b> only when ready to execute project checks in containers.</p>
        <code id="verify"></code>
        <div id="labels" hidden>
          <p>Direct delivery needs a separate authorized step to create GitHub labels.</p>
          <code id="init"></code>
        </div>
        <h2>Launch dashboard</h2>
        <p>Starting a dashboard can recover interrupted work. Confirm the profile, then copy and run this command yourself.</p>
        <code id="command" tabindex="0"></code>
        <p id="address"></p>
        <p>Before Start run, set Max issues to 1, Time limit to 60 minutes and Weekly reserve to 30%.
        Leave merging off. GitHub reads and signed-in Codex need connectivity.</p>
        <p>Stop this wizard with Control-C. To add another project, restart with its checkout.</p>
      </section>
      <section hidden id="cancelled">
        <h1 tabindex="-1">Registration cancelled</h1>
        <p>Stop the wizard with Control-C. Restart it to choose another project.</p>
      </section>
      <button id="cancel">Cancel setup</button>
    </fieldset>
  </div>
</main>
</body>
</html>`;

export const css = `
:root {
  color-scheme: dark;
  font: 15px/1.5 'Helvetica Neue', Helvetica, sans-serif;
  color: #eef2f6;
  background: #0b0e12;
  --line: #303c49;
  --mint: #67efbb;
}
* { box-sizing: border-box }
[hidden] { display: none !important }
main { max-width: 690px; margin: 6vh auto; padding: 0 16px; overflow-wrap: anywhere }
header, .actions, .row { display: flex; justify-content: space-between; align-items: center; gap: 14px }
header span, p, dt { color: #acb9c9 }
ol { display: grid; grid-template-columns: repeat(4, 1fr); list-style: none; padding: 0; gap: 6px; margin: 28px 0 16px }
li { font-size: 13px; color: #acb9c9; padding-top: 9px; border-top: 3px solid var(--line) }
[aria-current] { color: var(--mint); border-color: currentColor }
.panel { background: #13181f; border: 1px solid var(--line); border-radius: 14px; padding: clamp(16px, 4vw, 32px) }
fieldset { border: 0; padding: 0; margin: 0; min-width: 0 }
h1 { font-size: 25px; letter-spacing: -.03em; line-height: 1.2; margin: 0 }
h2 { font-size: 16px; margin: 24px 0 8px }
button, input {
  background: #1b212a; border: 1px solid #405061; color: inherit;
  border-radius: 7px; min-height: 44px; padding: 9px 14px; font: inherit; max-width: 100%;
}
button, input[type=checkbox] { cursor: pointer }
button:hover { border-color: var(--mint) }
.primary, [aria-pressed=true] { color: #09241b; background: var(--mint); font-weight: 600 }
#cancel { background: none; border: 0; margin: 14px 0 0; color: #acb9c9; padding-left: 0 }
:focus-visible { outline: 3px solid #80beff; outline-offset: 3px }
h1:focus { outline: none }
:disabled { cursor: wait; opacity: .65 }
label { display: flex; gap: 10px; align-items: center; margin-top: 16px }
input[type=checkbox] { flex: none; width: 20px; height: 20px; min-height: 0; margin: 0; accent-color: var(--mint) }
.row label { display: block; min-width: 0; flex: 2 }
.row label:last-child { flex: 1 }
.row input { width: 100%; margin-top: 6px; padding: 8px }
.actions { border-top: 1px solid var(--line); padding-top: 20px; margin-top: 24px }
#scripts { display: flex; gap: 8px; flex-wrap: wrap }
code, dl {
  display: block; font: 14px/1.5 Menlo, monospace; background: #0b0e12;
  border-radius: 8px; padding: 14px; margin: 12px 0; color: #a1d3ff;
}
dl { display: grid; grid-template-columns: auto minmax(0,1fr); gap: 10px 16px }
dd { margin: 0 }
[role=alert] { color: #ff8c91; margin-top: 0 }
[role=status] { color: var(--mint) }
[role=status]:empty { margin: 0 }
@media (max-width: 480px) {
  main { margin: 18px auto }
  .row, dl { display: block }
  dt { margin-top: 8px }
  li { font-size: 12px }
}
`;
