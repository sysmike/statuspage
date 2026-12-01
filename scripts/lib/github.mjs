const API = process.env.GITHUB_API_URL || 'https://api.github.com';

export const repo = process.env.GITHUB_REPOSITORY || '';

// Where links for a person point: github.com, or an Enterprise server's own.
export const server = process.env.GITHUB_SERVER_URL || 'https://github.com';

export async function api(path, { method = 'GET', body } = {}) {
  const response = await fetch(`${API}${path}`, {
    method,
    headers: {
      accept: 'application/vnd.github+json',
      authorization: `Bearer ${process.env.GITHUB_TOKEN}`,
      'content-type': 'application/json',
    },
    body: body ? JSON.stringify(body) : undefined,
  });
  if (!response.ok) {
    throw new Error(`${method} ${path} → ${response.status} ${await response.text()}`);
  }
  return response.status === 204 ? null : response.json();
}

export async function ensureLabel(name, color, description) {
  try {
    await api(`/repos/${repo}/labels`, { method: 'POST', body: { name, color, description } });
  } catch (error) {
    if (!String(error.message).includes('422')) throw error;
  }
}

// Says why on an issue, then closes it.
export async function closeIssue(number, comment) {
  await api(`/repos/${repo}/issues/${number}/comments`, { method: 'POST', body: { body: comment } });
  await api(`/repos/${repo}/issues/${number}`, {
    method: 'PATCH',
    body: { state: 'closed', state_reason: 'completed' },
  });
}

// One issue a workflow keeps about something ongoing: opened the first time,
// edited when what it says has changed, and otherwise left alone so it does
// not fill up with a comment every run. Says which of the three it did.
export async function keepIssue(issue, { title, body }) {
  if (!issue) {
    const created = await api(`/repos/${repo}/issues`, { method: 'POST', body: { title, body } });
    return { action: 'opened', number: created.number };
  }
  if (issue.body === body) return { action: 'unchanged', number: issue.number };
  await api(`/repos/${repo}/issues/${issue.number}`, { method: 'PATCH', body: { body } });
  return { action: 'updated', number: issue.number };
}
