import assert from 'node:assert/strict';
import { existsSync, readFileSync, readdirSync, rmSync } from 'node:fs';
import { join } from 'node:path';
import { listenWizard, wizardSession } from './wizard.mjs';
import { registration } from './wizard-store.mjs';
import { wizardFixture } from './wizard-fixture.mjs';

export async function checkWizard(browser) {
  const f = wizardFixture();
  const errors = [];
  try {
    for (const [width, cancel] of [[1360, true], [1360, false], [390, false]]) {
      f.calls.length = 0;
      const second = width === 390;
      if (second) {
        f.project.identity.repo = 'second/catalog';
        f.project.identity.checkout = join(f.root, 'second');
        f.project.identity.node = 'R_second';
      }
      // Simulate a cleanup error after removing the disposable staging link.
      const interruptedCleanup = (path, options) => {
        rmSync(path, options);
        throw Error('private cleanup detail');
      };
      const session = second
        ? wizardSession(f.source, registration(f.folder, f.state, f.free, undefined, interruptedCleanup))
        : f.session();
      const { server, url } = await listenWizard(session);
      const page = await browser.newPage({ viewport: { width, height: 844 } });
      page.setDefaultTimeout(10000);
      const origin = new URL(url).origin;
      const layout = async () => {
        assert.ok(await page.evaluate(() => document.documentElement.scrollWidth <= innerWidth));
      };
      const focused = async (selector) => {
        await page.waitForSelector(selector + ':focus');
      };
      const alert = async () => {
        await focused('[role=alert]');
        assert.ok(await page.textContent('[role=alert]'));
      };
      try {
        page.on('pageerror', (error) => errors.push(error.message));
        await page.route('**/*', (route) => {
          if (route.request().url().startsWith(origin + '/')) return route.continue();
          errors.push('Unexpected external request');
          return route.abort();
        });
        const start = async () => {
          await page.goto(url);
          await focused('#choose h1');
          await page.keyboard.press('Tab');
          await focused('#detect');
          await page.keyboard.press('Enter');
          await focused('#inspect');
          assert.equal(await page.textContent('#repo'), f.project.identity.repo);
        };
        await start();
        assert.deepEqual(f.calls, ['detect']);
        await page.keyboard.press('Enter');
        await focused('#checks h1');
        await layout();
        await page.click('#clear');
        await page.click('#settings');
        await alert();
        await page.locator('#scripts button', { hasText: 'migrate' }).press('Enter');
        assert.ok(await page.isDisabled('#postgres'));
        assert.ok(await page.isChecked('#postgres'));
        await page.locator('#scripts button', { hasText: 'test:unit' }).press('Enter');
        assert.match(await page.textContent('#order'), /migrate.*test:unit/);
        await page.click('#settings');
        await focused('#preferences h1');
        await layout();
        assert.equal(await page.isChecked('#direct'), false);
        assert.equal(await page.isVisible('#permissions'), false);
        await page.fill('#name', '../bad');
        await page.click('#review');
        await alert();
        const name = width === 1360 ? 'first' : 'second';
        await page.fill('#name', name);
        const suggested = await page.inputValue('#port');
        await page.fill('#port', '6000');
        await page.click('#review');
        await alert();
        assert.match(await page.textContent('[role=alert]'), /browser.*port/i);
        await page.fill('#port', suggested);
        await page.check('#direct');
        await page.click('#review');
        await alert();
        await page.check('#public');
        await page.check('#merge');
        await page.uncheck('#direct');
        await page.check('#direct');
        assert.ok(!await page.isChecked('#merge') && !await page.isChecked('#public'));
        await page.uncheck('#direct');
        await page.route('**/review', (route) => route.abort(), { times: 1 });
        await page.click('#review');
        await alert();
        assert.equal(await page.inputValue('#name'), name);
        await page.click('#review');
        await focused('#summary h1');
        await layout();
        assert.match(await page.textContent('#details'), /migrate.*test:unit/);
        // The server accepted Back but its response never reached the page.
        await page.route('**/edit', async (route) => {
          const response = await route.fetch();
          assert.equal(response.status(), 200);
          await route.abort();
        }, { times: 1 });
        await page.click('#edit');
        await alert();
        assert.ok(await page.isVisible('#summary'));
        await page.click('#edit');
        await focused('#preferences h1');
        await page.click('#previous');
        await focused('#checks h1');
        assert.match(await page.textContent('#order'), /migrate.*test:unit/);
        await page.click('#settings');
        await page.click('#review');
        await focused('#summary h1');
        if (cancel) {
          await page.click('#cancel');
          await focused('#cancelled h1');
          assert.ok(!existsSync(f.folder));
          continue;
        }
        if (second) {
          const file = join(f.folder, 'first.json');
          const before = readFileSync(file, 'utf8');
          const first = JSON.parse(before);
          assert.notEqual(Number(await page.inputValue('#port')), first.port);
          f.project.head = 'b'.repeat(40);
          await page.click('#save');
          await alert();
          assert.deepEqual(readdirSync(f.folder), ['first.json']);
          await page.click('#edit');
          await page.click('#previous');
          await page.click('#project');
          await page.click('#detect');
          await page.click('#inspect');
          await page.click('#settings');
          await page.fill('#name', 'first');
          await page.click('#review');
          await alert();
          await page.fill('#name', name);
          await page.click('#review');
          await focused('#summary h1');
          assert.equal(readFileSync(file, 'utf8'), before);
        }
        await page.click('#save');
        await focused('#complete h1');
        await layout();
        assert.equal(await page.isVisible('#cleanup'), second);
        if (second) {
          assert.match(await page.textContent('#cleanup'), /saved.*cleanup/i);
          assert.doesNotMatch(await page.textContent('#complete'), /private cleanup detail/);
        }
        assert.equal(await page.textContent('#command'), 'npm start -- --profile ' + name);
        await page.focus('#command');
        assert.equal(await page.evaluate(() => String(getSelection())), 'npm start -- --profile ' + name);
        assert.match(await page.textContent('#complete'), /60 minutes/);
        assert.ok(!await page.isVisible('#labels'));
        assert.deepEqual(readdirSync(f.folder).sort(), second ? ['first.json', 'second.json'] : ['first.json']);
        const saved = JSON.parse(readFileSync(join(f.folder, name + '.json'), 'utf8'));
        assert.equal(saved.delivery, 'local');
        assert.equal(saved.merge, false);
        assert.equal(saved.port, Number(await page.inputValue('#port')));
        assert.ok((await page.textContent('#address')).includes(':' + saved.port));
        const reads = ['detect', 'inspect', 'inspect'];
        assert.deepEqual(f.calls, second ? [...reads, ...reads] : reads);
      } finally {
        await page.close();
        server.close();
      }
    }
    assert.deepEqual(errors, []);
  } finally {
    f.dispose();
  }
}
