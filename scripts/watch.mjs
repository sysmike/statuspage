// Keeps an issue open for as long as GitHub holds one of this repository's
// workflows for approval, and closes it once nothing is held. Run by the Watch
// workflow, which is not one it can report on: a held run does nothing.

import { load } from '../site/lang/i18n.mjs';
import { api, closeIssue, keepIssue, repo, server } from './lib/github.mjs';
import { HELD_MARKER, heldBody, heldSince } from './lib/held.mjs';
import { findWorkflowIssue } from './lib/issues.mjs';

const { t } = await load(process.env.SITE_LANG);

const { workflows } = await api(`/repos/${repo}/actions/workflows?per_page=100`);
const held = [];
for (const workflow of workflows) {
  // A disabled workflow is meant not to run, and Watch is running.
  if (workflow.state !== 'active' || workflow.path === '.github/workflows/watch.yml') continue;
  const { workflow_runs: runs } = await api(`/repos/${repo}/actions/workflows/${workflow.id}/runs?per_page=50`);
  const since = heldSince(runs);
  if (since) {
    held.push({ name: workflow.name, url: `${server}/${repo}/actions/workflows/${workflow.path.split('/').pop()}`, since });
  }
}

// A page has a handful of open issues at most, so one page of them is plenty.
const notice = findWorkflowIssue(await api(`/repos/${repo}/issues?state=open&per_page=100`), HELD_MARKER);

if (held.length) {
  const names = held.map((item) => item.name).join(', ');
  const { action, number } = await keepIssue(notice, { title: t('issue.heldTitle'), body: heldBody({ t, held }) });
  const outcome = { opened: `Opened #${number}`, updated: `Updated #${number}`, unchanged: `#${number} already says so` };
  console.log(`Held: ${names}. ${outcome[action]}.`);
} else if (notice) {
  await closeIssue(notice.number, t('issue.heldCleared'));
  console.log(`Nothing is held. Closed #${notice.number}.`);
} else {
  console.log('Nothing is held.');
}
