// the «Auto» permission level (src/domain/security/guard.mjs) and its switch in the chats and in Settings.
export default {
  'msg.guard.diskWipe': 'wipes or formats a disk, or changes how the PC boots',
  'msg.guard.credentials': 'touches personal credentials (SSH keys, browsers, the agents’ logins or the Windows credential store), which Orb doesn’t allow',
  'msg.guard.otherSecret': 'reads another project’s secrets (.env, keys or certificates), which Orb doesn’t allow',
  'msg.guard.outside': 'writes outside the project folder ({what})',
  'msg.guard.publishAsked': 'publishes because you asked for it in your message',
  'msg.guard.searchParent': 'searches a folder that holds Orb’s data or personal credentials, which Orb doesn’t allow',
  'msg.guard.checkpoint': 'deletes the project folder, its git history or Orb’s snapshots, which «Undo» could not bring back',
  'msg.guard.ignoredFiles': 'deletes files git ignores (they are not in the «Undo» snapshot)',
  'msg.sessions.autoStopped': 'Orb stopped the turn: the agent ran on its own something that is not allowed ({why}).',
  'msg.sessions.autoAllowed': 'Auto: {what} ({why}). It can be undone.',
  'msg.auto.notice': 'Agents work without asking inside the project folder and everything can be undone. They still ask before publishing, sending data or leaving it.',
  'auto.noticeTitle': 'Auto mode is on',
  'auto.noticeAsk': 'Use «Accept edits»',
  'msg.board.publishWords': 'publishing',
  'msg.scheduler.safetyDeletedShare': 'deleted {deleted} of the project’s {total} files ({pct} %)',
  'settings.autonomy': 'Agent permissions'
};
