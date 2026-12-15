// Isolate each packaged browser run and keep invitations out of test logs.
import assert from 'node:assert/strict';
import { execFileSync, spawn } from 'node:child_process';
import { once } from 'node:events';
import { mkdtempSync, rmSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';

export const card = (page, text) => page.locator('article').filter({ hasText: text });
export const click = (scope, name) => scope.getByRole('button', { name, exact: true }).click();
export const go = (page, route) => page.locator('nav a[href="#' + route + '"]').click();
export const modal = page => page.getByRole('dialog');
export async function confirm(page) {
  await page.locator('#confirm').click();
  await modal(page).waitFor({ state: 'hidden' });
}

export function workspace(app) {
  const program = resolve(app, 'writ-exchange');
  const root = mkdtempSync(join(tmpdir(), 'writ-pilot-'));
  const data = join(root, 'pilot');
  const env = { HOME: root, TMPDIR: root, PATH: '/usr/bin:/bin' };
  const run = (...args) => execFileSync(program, args, {
    env, cwd: root, timeout: 20000, encoding: 'utf8', stdio: ['ignore', 'pipe', 'pipe']
  }).trim();
  const report = () => Object.fromEntries(run('--data', data, '--summary').split('\n').slice(1).map(line => line.split('\t')));
  const jobs = new Set();
  function start(...args) {
    const child = spawn(program, args, { env, cwd: root, stdio: ['pipe', 'pipe', 'pipe'] });
    const exited = once(child, 'exit');
    const timeout = setTimeout(() => child.kill('SIGKILL'), 150000);
    const stop = async () => { child.kill('SIGTERM'); await exited; };
    jobs.add(stop);
    child.once('exit', () => { jobs.delete(stop); clearTimeout(timeout); });
    return { child, exited, stop };
  }
  async function launch(...args) {
    const { child, stop } = start('--data', data, ...args);
    let output = '';
    for await (const chunk of child.stdout.iterator({ destroyOnReturn: false })) {
      output += chunk;
      if (!output.includes('Press Ctrl+C')) continue;
      const local = output.match(/http:\/\/127\.0\.0\.1:\d+\/#[-\w]+/g) || [];
      const remote = output.match(/https:\/\/127\.0\.0\.2:\d+\/#[-\w]+/g) || [];
      assert.ok(local.length);
      return { stop, local, remote };
    }
    throw Error('Package exited before inviting members.');
  }
  async function save(page, name) {
    const [file] = await Promise.all([page.waitForEvent('download'), click(page, name)]);
    const path = join(root, file.suggestedFilename());
    await file.saveAs(path);
    return path;
  }
  async function dispose() {
    await Promise.all([...jobs].map(stop => stop()));
    rmSync(root, { recursive: true, force: true });
  }
  return { root, data, run, report, start, launch, save, dispose };
}
