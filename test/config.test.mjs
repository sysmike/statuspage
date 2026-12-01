import { test } from 'node:test';
import assert from 'node:assert/strict';
import { loadConfig, redact, statusMatches } from '../scripts/lib/config.mjs';

const vars = (object) => JSON.stringify(object);

test('a bare URL becomes an http monitor with the defaults', () => {
  const { monitors } = loadConfig(vars({ MONITOR_PUBLIC_API: 'https://example.com/health' }));
  assert.equal(monitors.length, 1);
  assert.partialDeepStrictEqual(monitors[0], {
    slug: 'public-api',
    name: 'Public Api',
    type: 'http',
    url: 'https://example.com/health',
    method: 'GET',
    timeout: 10000,
    retries: 1,
    expectedStatus: '2xx',
    private: false,
  });
});

test('a JSON value overrides the defaults', () => {
  const { monitors } = loadConfig(
    vars({
      MONITOR_API: JSON.stringify({
        url: 'https://example.com',
        name: 'Public API',
        group: 'Public',
        method: 'head',
        timeout: 2500,
        degradedMs: 800,
        expectedStatus: ['200', '301'],
      }),
    }),
  );
  assert.partialDeepStrictEqual(monitors[0], {
    name: 'Public API',
    group: 'Public',
    method: 'HEAD',
    timeout: 2500,
    degradedMs: 800,
  });
});

test('the scheme picks the check type', () => {
  const { monitors } = loadConfig(
    vars({
      MONITOR_A: 'https://example.com',
      MONITOR_B: 'tcp://example.com:25',
      MONITOR_C: 'ping://example.com',
      MONITOR_D: 'dummy://placeholder',
    }),
  );
  assert.deepEqual(
    monitors.map((monitor) => [monitor.slug, monitor.type]).sort(),
    [
      ['a', 'http'],
      ['b', 'tcp'],
      ['c', 'ping'],
      ['d', 'dummy'],
    ],
  );
});

test('a tcp monitor without a port is rejected', () => {
  assert.throws(() => loadConfig(vars({ MONITOR_MAIL: 'tcp://example.com' })), /needs a port/);
});

test('a ping host that could pass for an option is rejected', () => {
  assert.throws(() => loadConfig(vars({ MONITOR_X: 'ping://-oProxyCommand' })), /unusable host/);
});

test('a monitor without a url is rejected', () => {
  assert.throws(() => loadConfig(vars({ MONITOR_X: JSON.stringify({ name: 'X' }) })), /has no url/);
});

test('a malformed JSON value names the variable', () => {
  assert.throws(() => loadConfig(vars({ MONITOR_X: '{oops' })), /MONITOR_X is not valid JSON/);
});

test('a monitor defined as a secret is private, a variable is not', () => {
  const { monitors } = loadConfig(
    vars({ MONITOR_PUBLIC: 'https://example.com' }),
    vars({ MONITOR_INTERNAL: 'https://intranet.example.com' }),
  );
  const bySlug = Object.fromEntries(monitors.map((monitor) => [monitor.slug, monitor]));
  assert.equal(bySlug.public.private, false);
  assert.equal(bySlug.internal.private, true);
});

test('private can be set explicitly on a variable', () => {
  const { monitors } = loadConfig(
    vars({ MONITOR_X: JSON.stringify({ url: 'https://example.com', private: true }) }),
  );
  assert.equal(monitors[0].private, true);
});

test('monitors sort by order, then by name', () => {
  const { monitors } = loadConfig(
    vars({
      MONITOR_B: JSON.stringify({ url: 'https://b.example.com', name: 'Beta' }),
      MONITOR_A: JSON.stringify({ url: 'https://a.example.com', name: 'Alpha' }),
      MONITOR_F: JSON.stringify({ url: 'https://f.example.com', name: 'First', order: 1 }),
    }),
  );
  assert.deepEqual(
    monitors.map((monitor) => monitor.name),
    ['First', 'Alpha', 'Beta'],
  );
});

test('a group variable carries the order and keeps the name the monitors use', () => {
  const { groups } = loadConfig(
    vars({
      MONITOR_A: JSON.stringify({ url: 'https://example.com', group: 'Public API' }),
      GROUP_PUBLIC_API: '2',
      GROUP_INTERNAL: JSON.stringify({ order: 1 }),
    }),
  );
  assert.deepEqual(groups, { 'Public API': { order: 2 }, Internal: { order: 1 } });
});

test('a group without a usable order is ignored', () => {
  const { groups } = loadConfig(vars({ GROUP_PUBLIC: 'first', GROUP_OTHER: '' }));
  assert.deepEqual(groups, {});
});

test('site settings fall back and the theme is limited to the three values', () => {
  assert.partialDeepStrictEqual(loadConfig(vars({})).site, { title: 'Status', theme: 'auto' });
  assert.equal(loadConfig(vars({ SITE_THEME: 'dark' })).site.theme, 'dark');
  assert.equal(loadConfig(vars({ SITE_THEME: 'neon' })).site.theme, 'auto');
  assert.equal(loadConfig(vars({})).site.lang, 'en');
  assert.equal(loadConfig(vars({ SITE_LANG: ' de ' })).site.lang, 'de');
});

test('incident settings fall back', () => {
  const headings = { monitorsHeading: 'Affected monitors', windowHeading: 'Window' };
  assert.deepEqual(loadConfig(vars({})).incidents, {
    threshold: 2,
    labels: ['status', 'incident'],
    ...headings,
  });
  assert.deepEqual(loadConfig(vars({ INCIDENT_THRESHOLD: '4', INCIDENT_LABELS: 'status, outage ,' })).incidents, {
    threshold: 4,
    labels: ['status', 'outage'],
    ...headings,
  });
});

test('a threshold that is not a number is refused rather than never reached', () => {
  assert.throws(() => loadConfig(vars({ INCIDENT_THRESHOLD: 'two' })), /INCIDENT_THRESHOLD is not a number/);
});

test('statusMatches understands codes, classes, ranges and lists', () => {
  assert.equal(statusMatches(200, '2xx'), true);
  assert.equal(statusMatches(304, '2xx'), false);
  assert.equal(statusMatches(301, '301'), true);
  assert.equal(statusMatches(204, '200-299'), true);
  assert.equal(statusMatches(400, '200-299'), false);
  assert.equal(statusMatches(301, ['2xx', '301']), true);
  assert.equal(statusMatches(500, ['2xx', '301']), false);
});

test('redact removes the url, the bare host and any address that leaked with it', () => {
  const url = 'https://intranet.example.com:8443/health';
  assert.equal(redact(`request to ${url} failed`, url), 'request to [redacted] failed');
  assert.equal(redact('getaddrinfo ENOTFOUND intranet.example.com', url), 'getaddrinfo ENOTFOUND [redacted]');
  assert.equal(redact('connect ECONNREFUSED 10.0.0.4:8443', url), 'connect ECONNREFUSED [redacted]:8443');
  assert.equal(redact('connect ECONNREFUSED [2001:db8::1]:443', url), 'connect ECONNREFUSED [redacted]:443');
  assert.equal(redact('INTRANET.EXAMPLE.COM refused', url), '[redacted] refused');
  assert.equal(redact('connect ECONNREFUSED intranet.example.com:8443', url), 'connect ECONNREFUSED [redacted]');
});

test('redact passes empty messages through', () => {
  assert.equal(redact(null, 'https://example.com'), null);
  assert.equal(redact('', 'https://example.com'), '');
});

test('the maintenance label is reserved and never applied to an incident', () => {
  assert.deepEqual(
    loadConfig(vars({ INCIDENT_LABELS: 'status,incident,maintenance' })).incidents.labels,
    ['status', 'incident'],
  );
});

test('a label list that leaves nothing behind falls back to the defaults', () => {
  assert.deepEqual(loadConfig(vars({ INCIDENT_LABELS: 'maintenance' })).incidents.labels, [
    'status',
    'incident',
  ]);
  assert.deepEqual(loadConfig(vars({ INCIDENT_LABELS: ' , ' })).incidents.labels, ['status', 'incident']);
});

test('a destination declares its kind, and a plain URL is a custom webhook', () => {
  const { notifications } = loadConfig(
    vars({
      NOTIFY_OPS: JSON.stringify({ url: 'https://hooks.slack.com/services/T/B/X', type: 'slack' }),
      NOTIFY_PAGER: 'https://example.com/hook',
      NOTIFY_MAIL: JSON.stringify({ url: 'smtps://status@example.com:pw@mail.example.com', to: 'ops@example.com' }),
    }),
  );
  assert.deepEqual(
    notifications.map((target) => [target.name, target.type]),
    [
      ['Mail', 'email'],
      ['Ops', 'slack'],
      ['Pager', 'custom'],
    ],
  );
});

test('a Slack URL without a type is not taken for Slack', () => {
  const { notifications } = loadConfig(vars({ NOTIFY_OPS: 'https://hooks.slack.com/services/T/B/X' }));
  assert.equal(notifications[0].type, 'custom');
});

test('a misspelled kind is rejected rather than silently sent as JSON', () => {
  assert.throws(
    () => loadConfig(vars({ NOTIFY_OPS: JSON.stringify({ url: 'https://example.com', type: 'slak' }) })),
    /unknown type "slak"/,
  );
});

test('an email target needs recipients and a sender', () => {
  assert.throws(
    () => loadConfig(vars({ NOTIFY_MAIL: JSON.stringify({ url: 'smtp://mail.example.com' }) })),
    /no recipient/,
  );
  assert.throws(
    () => loadConfig(vars({ NOTIFY_MAIL: JSON.stringify({ url: 'smtp://mail.example.com', to: 'ops@example.com' }) })),
    /no sender/,
  );
  const { notifications } = loadConfig(
    vars({
      NOTIFY_MAIL: JSON.stringify({ url: 'smtp://status%40example.com:pw@mail.example.com', to: 'a@x.com, b@x.com' }),
    }),
  );
  assert.deepEqual(notifications[0].to, ['a@x.com', 'b@x.com']);
  assert.equal(notifications[0].from, 'status@example.com', 'the login stands in for the sender');
});

test('a destination hears about every event unless it says otherwise', () => {
  const { notifications } = loadConfig(
    vars({
      NOTIFY_ALL: 'https://example.com/a',
      NOTIFY_SOME: JSON.stringify({ url: 'https://example.com/b', events: ['down', 'nonsense'] }),
    }),
  );
  assert.deepEqual(notifications[0].events, ['down', 'degraded', 'up', 'cert', 'update']);
  assert.deepEqual(notifications[1].events, ['down']);
});

test('the window heading is configurable too', () => {
  assert.equal(loadConfig(vars({ WINDOW_HEADING: ' Zeitfenster ' })).incidents.windowHeading, 'Zeitfenster');
  assert.equal(loadConfig(vars({ WINDOW_HEADING: '' })).incidents.windowHeading, 'Window');
});

test('the heading the maintenance form writes is configurable', () => {
  const { incidents } = loadConfig('{}');
  assert.equal(incidents.monitorsHeading, 'Affected monitors');

  const renamed = loadConfig(JSON.stringify({ MONITORS_HEADING: ' Betroffene Monitore ' }));
  assert.equal(renamed.incidents.monitorsHeading, 'Betroffene Monitore');

  // An empty variable is the same as an unset one.
  assert.equal(loadConfig(JSON.stringify({ MONITORS_HEADING: '' })).incidents.monitorsHeading, 'Affected monitors');
});

test('a script is a URL, an object, or a list of either', () => {
  const of = (value) => loadConfig(vars({ SITE_SCRIPTS: value })).site.scripts;

  assert.deepEqual(of(undefined), []);
  assert.deepEqual(of('  '), []);
  assert.deepEqual(of('https://cloud.umami.is/script.js'), [{ src: 'https://cloud.umami.is/script.js' }]);

  const umami = { src: 'https://cloud.umami.is/script.js', defer: true, 'data-website-id': 'abc' };
  assert.deepEqual(of(JSON.stringify(umami)), [umami]);
  assert.deepEqual(of(JSON.stringify([umami, { code: 'ping()' }])), [umami, { code: 'ping()' }]);
});

test('a script may come from the site rather than a vendor', () => {
  const of = (value) => loadConfig(vars({ SITE_SCRIPTS: value })).site.scripts;
  assert.deepEqual(of('/custom.js'), [{ src: '/custom.js' }]);
  assert.deepEqual(of('custom.js'), [{ src: 'custom.js' }]);
});

test('a script that would not work is refused while the site is built', () => {
  const fails = (value, pattern) =>
    assert.throws(() => loadConfig(vars({ SITE_SCRIPTS: value })), pattern, `${value} should be refused`);

  fails('javascript:alert(1)', /javascript: src/);
  fails('data:text/javascript,alert(1)', /data: src/);
  fails('{"defer":true}', /neither "src" nor "code"/);
  fails('[{"src":"https://a.example/x.js"},{"nope":1}]', /SITE_SCRIPTS\[1\]/);
  fails('{"src":"https://a.example/x.js","data website id":"abc"}', /unusable attribute name/);
  fails('[{', /not valid JSON/);

  // The closing tag ends the element wherever it appears, so an inline script
  // carrying one would cut the document in half.
  fails('{"code":"var a = \\"</script><img src=x onerror=alert(1)>\\";"}', /would end the tag early/);
  fails('{"code":"</SCRIPT >"}', /would end the tag early/);
});
