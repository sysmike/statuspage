import { test } from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { cpSync, existsSync, mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from 'node:fs';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { configFromEnv, loadConfig, requireMonitors } from '../scripts/lib/config.mjs';
import { maskSecrets, maskable, parseSecrets, secretsFromEnv } from '../scripts/lib/secrets.mjs';

const ROOT = fileURLToPath(new URL('../', import.meta.url));
const json = JSON.stringify;

test('an entry is a URL, an object, or an object written as a string', () => {
  const monitor = { url: 'tcp://mail.example.com:993', name: 'IMAP', cert: true };
  const { monitors } = loadConfig(
    '{}',
    json({ MONITOR_A: 'https://a.example.com', MONITOR_B: monitor, MONITOR_C: json(monitor) }),
  );
  const bySlug = Object.fromEntries(monitors.map((entry) => [entry.slug, entry]));
  assert.equal(bySlug.a.url, 'https://a.example.com');
  for (const slug of ['b', 'c']) assert.partialDeepStrictEqual(bySlug[slug], { ...monitor, type: 'tcp' });
  assert.ok(monitors.every((entry) => entry.private));
});

test('notification targets and groups are read from the secret too', () => {
  const { notifications, groups } = loadConfig(
    '{}',
    json({ NOTIFY_OPS: { url: 'https://example.com/hook', events: ['down'] }, GROUP_CORE: 3 }),
  );
  assert.partialDeepStrictEqual(notifications[0], { name: 'Ops', events: ['down'] });
  assert.deepEqual(groups, { Core: { order: 3 } });
});

test('no secret at all is no entries', () => {
  for (const raw of [undefined, '', ' \n']) assert.deepEqual(parseSecrets(raw), {});
});

test('a mistake in the secret is refused without quoting it', () => {
  const refuses = (raw, pattern) =>
    assert.throws(
      () => loadConfig('{}', raw),
      (error) => {
        assert.match(error.message, pattern);
        assert.doesNotMatch(error.message, /hidden/);
        return true;
      },
    );
  refuses('https://hidden.example.com', /STILLUP_SECRETS is not valid JSON/);
  refuses('{"MONITOR_A":"https://hidden.example.com" "x"}', /not valid JSON: at position \d+/);
  refuses('["https://hidden.example.com"]', /not a JSON object/);
  refuses(json({ MONITOR_A: null }), /no value for MONITOR_A/);
  refuses(json({ MONITOR_A: '{hidden' }), /MONITOR_A is not valid JSON/);
  refuses(json({ MONITOR_A: '{"url":hidden}' }), /MONITOR_A is not valid JSON/);
});

test('a misspelled or misplaced name is refused rather than ignored', () => {
  assert.throws(() => parseSecrets(json({ MONTIOR_A: 'https://example.com' })), /"MONTIOR_A", expected MONITOR_\*/);
  assert.throws(() => parseSecrets(json({ SYNC_TOKEN: 'token' })), /"SYNC_TOKEN"/);
});

test('the parts of the secret are masked, short ones aside', () => {
  const values = maskable(
    parseSecrets(
      json({
        MONITOR_A: { url: 'https://a.example.com', headers: { authorization: 'Bearer abcdef', 'x-flag': 'true' } },
        NOTIFY_MAIL: { url: 'smtps://me%40example.com:p%40ssw0rd@mail.example.com', to: 'me@example.com' },
      }),
    ),
  );
  assert.deepEqual(values, [
    'https://a.example.com',
    'Bearer abcdef',
    'smtps://me%40example.com:p%40ssw0rd@mail.example.com',
    'p%40ssw0rd',
    'p@ssw0rd',
  ]);
});

test('masks are only printed where a runner takes them as such', () => {
  const lines = [];
  const secrets = { MONITOR_A: 'https://example.com/%20' };
  maskSecrets(secrets, {}, (line) => lines.push(line));
  assert.deepEqual(lines, [], 'a terminal would show them');
  maskSecrets(secrets, { GITHUB_ACTIONS: 'true' }, (line) => lines.push(line));
  assert.deepEqual(lines, ['::add-mask::https://example.com/%2520']);
});

test('the sync that applies the update still reads the old secrets, and names them', () => {
  const lines = [];
  const context = {
    SYNC_TOKEN: 'token',
    github_token: 'token',
    MONITOR_OLD: 'https://old.example.com',
    MONITOR_BOTH: 'https://before.example.com',
    STILLUP_SECRETS: json({ MONITOR_BOTH: 'https://after.example.com' }),
  };
  const secrets = secretsFromEnv({ CONFIG_SECRETS: json(context) }, (line) => lines.push(line));
  assert.deepEqual(secrets, { MONITOR_OLD: 'https://old.example.com', MONITOR_BOTH: 'https://after.example.com' });
  assert.equal(lines.length, 1);
  assert.match(lines[0], /^::warning::.*STILLUP_SECRETS: MONITOR_OLD\. /);

  // Once everything has moved there is nothing to say.
  delete context.MONITOR_OLD;
  secretsFromEnv({ CONFIG_SECRETS: json(context) }, (line) => lines.push(line));
  assert.equal(lines.length, 1);
});

test('the environment is read as the workflows set it', () => {
  const { monitors } = configFromEnv({
    CONFIG_VARS: json({ MONITOR_PUBLIC: 'https://example.com' }),
    STILLUP_SECRETS: json({ MONITOR_PRIVATE: 'https://intranet.example.com' }),
  });
  assert.deepEqual(
    monitors.map((monitor) => [monitor.slug, monitor.private]),
    [
      ['private', true],
      ['public', false],
    ],
  );
});

test('no monitors is fine on a new page and an error on one that had some', () => {
  requireMonitors([], {});
  requireMonitors([{ slug: 'a' }], { a: {}, removed: {} });
  assert.throws(() => requireMonitors([], { a: {} }), /STILLUP_SECRETS/);
});

// A copy of the project with a page's history, so the scripts can write to it.
function page() {
  const dir = mkdtempSync(join(tmpdir(), 'stillup-secrets-'));
  for (const path of ['scripts', 'site']) cpSync(join(ROOT, path), join(dir, path), { recursive: true });
  mkdirSync(join(dir, 'history'));
  writeFileSync(join(dir, 'history/state.json'), json({ home: { status: 'up', since: '2026-12-01T00:00:00Z' } }));
  return dir;
}

function run(dir, script, extra) {
  const env = { ...process.env, CONFIG_VARS: '{}', GITHUB_ACTIONS: '', ...extra };
  return new Promise((resolve) =>
    execFile(process.execPath, [join(dir, 'scripts', script)], { env }, (error, stdout, stderr) =>
      resolve({ failed: Boolean(error), output: stdout + stderr }),
    ),
  );
}

test('a page whose secrets were not moved fails and publishes nothing', async () => {
  const dir = page();
  try {
    for (const script of ['check.mjs', 'build.mjs']) {
      const { failed, output } = await run(dir, script, { STILLUP_SECRETS: '' });
      assert.ok(failed, script);
      assert.match(output, /Private monitors belong in the STILLUP_SECRETS secret/);
    }
    assert.ok(!existsSync(join(dir, '_site')));
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

test('the page is built from the new secret and, during the update, from the old ones', async () => {
  const dir = page();
  const entry = { url: 'dummy://hidden', name: 'Home' };
  try {
    for (const env of [
      { STILLUP_SECRETS: json({ MONITOR_HOME: entry }) },
      { CONFIG_SECRETS: json({ MONITOR_HOME: json(entry) }) },
    ]) {
      const check = await run(dir, 'check.mjs', env);
      assert.ok(!check.failed, check.output);
      const build = await run(dir, 'build.mjs', env);
      assert.ok(!build.failed, build.output);
      const summary = readFileSync(join(dir, '_site/api/summary.json'), 'utf8');
      assert.deepEqual(JSON.parse(summary).monitors.map((monitor) => monitor.name), ['Home']);
      assert.doesNotMatch(summary + check.output + build.output, /hidden/);
    }
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});
