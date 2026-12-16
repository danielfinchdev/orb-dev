// A GitHub issue as the new-task dialog's prefill: the title stays the issue's, the description carries the link, the
// labels and the body. The body comes from the internet, so it is framed as quoted text (data for the task, not orders).
const TITLE_MAX = 200; const DESC_MAX = 12000;
export function issueBrief(issue) {
  const n = issue?.number; const title = String(issue?.title ?? '').replace(/\s+/g, ' ').trim().slice(0, TITLE_MAX) || `Issue #${n}`;
  const labels = (Array.isArray(issue?.labels) ? issue.labels : []).map((l) => (typeof l === 'string' ? l : l?.name)).filter(Boolean);
  // Every line is quoted: URL and labels also come from the issue's author.
  const head = [`> GitHub issue #${n}${issue?.url ? `: ${issue.url}` : ''}`, labels.length ? `> Labels: ${labels.join(', ')}` : ''].filter(Boolean).join('\n');
  const body = String(issue?.body ?? '').replace(/\r\n/g, '\n').trim();
  const quoted = body ? `\n\n${body.split('\n').map((l) => `> ${l}`).join('\n')}` : '';
  return { title, description: `${head}${quoted}`.slice(0, DESC_MAX) };
}

// The comments of a PR as the new-task dialog's description. Authors and paths come from GitHub, so every line is quoted.
export function prCommentsBrief(comments) {
  const quote = (s) => String(s ?? '').replace(/\r\n/g, '\n').split('\n').map((l) => `> ${l}`).join('\n');
  return (Array.isArray(comments) ? comments : []).map((c) => `${quote(`${c.path}:${c.line}${c.author ? ` (@${c.author})` : ''}`)}\n${quote(c.body)}`).join('\n\n').slice(0, DESC_MAX);
}
