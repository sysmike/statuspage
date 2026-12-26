// Reads STILLUP_SECRETS, the one secret that holds every private monitor and
// notification target: a JSON object of the names and values that would
// otherwise be variables.
//
// It is one secret because a workflow has to name each secret it passes on, and
// monitors are named by whoever runs the page. Passing them all without naming
// them takes toJSON(secrets), which is also how a stolen workflow empties a
// repository of its credentials, and GitHub holds runs it suspects of that.

const NAME = /^(MONITOR|GROUP|NOTIFY)_./;

// A parser's message quotes the text it failed on, which here is the secret, and
// the log is public. Where it failed is all that can be repeated.
export function jsonFault(error) {
  return error.message.match(/at position \d+.*$/)?.[0] || 'check its quotes, commas and brackets';
}

// Every value comes back as the string a variable would hold, whether it was
// written as a string or as an object.
export function parseSecrets(raw) {
  const text = (raw || '').trim();
  if (!text) return {};

  let parsed;
  try {
    parsed = JSON.parse(text);
  } catch (error) {
    throw new Error(`Secret STILLUP_SECRETS is not valid JSON: ${jsonFault(error)}`);
  }
  if (!parsed || typeof parsed !== 'object' || Array.isArray(parsed)) {
    throw new Error('Secret STILLUP_SECRETS is not a JSON object');
  }

  return Object.fromEntries(
    Object.entries(parsed).map(([name, value]) => {
      // A misspelled name would otherwise be a monitor that is quietly missing.
      if (!NAME.test(name)) {
        throw new Error(`STILLUP_SECRETS has an entry "${name}", expected MONITOR_*, NOTIFY_* or GROUP_*`);
      }
      if (value === null) throw new Error(`STILLUP_SECRETS has no value for ${name}`);
      return [name, typeof value === 'string' ? value : JSON.stringify(value)];
    }),
  );
}

// The update that brought STILLUP_SECRETS is applied by the Sync workflow from
// before it, which runs these scripts, and deploys the page, with the whole
// secrets context in CONFIG_SECRETS. Reading that as before keeps the page whole
// for that one run, and it is the only one that can still see which secrets
// have to move.
export function secretsFromEnv(env, log = console.log) {
  if (!env.CONFIG_SECRETS) return parseSecrets(env.STILLUP_SECRETS);

  const context = JSON.parse(env.CONFIG_SECRETS);
  const moved = parseSecrets(context.STILLUP_SECRETS);
  const separate = Object.fromEntries(Object.entries(context).filter(([name]) => NAME.test(name)));
  const left = Object.keys(separate).filter((name) => !Object.hasOwn(moved, name));
  if (left.length) {
    log(
      `::warning::Secrets of their own are no longer read once this update is applied. Move these into STILLUP_SECRETS: ${left.sort().join(', ')}. See docs/sync.md.`,
    );
  }
  return { ...separate, ...moved };
}

// GitHub masks a secret where it appears whole, which one value out of a JSON
// object never does. These are the parts worth masking on their own. Short ones
// are left alone: masking "true" would hide it everywhere, job outputs included,
// and a job output with a masked value in it is dropped.
const SHORTEST = 8;

export function maskable(secrets) {
  const values = new Set();
  for (const raw of Object.values(secrets)) {
    let entry = { url: raw.trim() };
    if (entry.url.startsWith('{')) {
      try {
        entry = JSON.parse(entry.url);
      } catch {
        // Reported by whoever reads the value, without quoting it.
        continue;
      }
    }
    values.add(entry.url);
    for (const value of Object.values(entry.headers || {})) values.add(value);
    try {
      const { password } = new URL(entry.url);
      values.add(password);
      values.add(decodeURIComponent(password));
    } catch {
      // Not a URL, or not percent-encoded: there is no password to find.
    }
  }
  return [...values].filter((value) => typeof value === 'string' && value.length >= SHORTEST);
}

const escaped = (value) => value.replace(/%/g, '%25').replace(/\r/g, '%0D').replace(/\n/g, '%0A');

// Only a runner takes this line as an instruction. Anywhere else it would print
// the very thing it is meant to hide.
export function maskSecrets(secrets, env, log = console.log) {
  if (env.GITHUB_ACTIONS !== 'true') return;
  for (const value of maskable(secrets)) log(`::add-mask::${escaped(value)}`);
}
