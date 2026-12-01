// The product's names in one place. Orb.dev is the development (this repository); the program is Orb (Orb.exe); its robot
// is Orbe (drawn as the Orb·E wordmark at the top of the sidebar). To rename the program, change these values and the same ones in package.json (productName, build.appId,
// build.productName, artifact names); `npm run check` warns if they differ. Each user can still call their assistant
// whatever they like (that name lives in their orb.json).
export const PRODUCT = {
  name: 'Orb', // the program: window titles, notifications, installer, Orb.exe
  assistant: 'Orbe', // the robot's default name
  folder: 'Orb', // the assistant's folder (D:\\Orb), whatever the assistant is called
  appId: 'dev.orb.app', // Windows' id of the app (notifications, taskbar, installer); must match build.appId
  // Until 2.3.3 the program was "Orb.dev": its app data (where the Orb folder is, interface size) stays in that folder
  // of %APPDATA% so an update finds everything where it was.
  dataDir: 'Orb.dev'
};

// The developer: GitHub (also where the releases live) and the contribution link (Ajustes → Contribuye).
export const AUTHOR = { github: 'danielfinchdev', url: 'https://github.com/danielfinchdev', repo: 'danielfinchdev/orb-dev', paypal: 'https://paypal.me/DanielFinch' };

// The folders of a workspace that are Orb's own, now or in older versions (platform/paths.mjs › isReservedName and
// isReservedInCategory refuse them in the engine). Here so the dialog can refuse them while the user types.
const ORB_FOLDERS = ['core', 'sin-proyecto', 'bitacora', 'mcp-servers', 'bitacoras', 'bots', 'node_modules', '$recycle.bin', 'system volume information', 'adb-tools'];

// What stops a new project from taking this name: → { key, vars } (a text of the locales), or null when it is fine.
export function newProjectProblem(name) {
  const clean = String(name ?? '').normalize('NFC').trim();
  const key = projectNameProblem(clean);
  if (key) return { key, vars: { name: clean } };
  const dir = folderName(clean, 'proyecto');
  return dir.startsWith('.') || ORB_FOLDERS.includes(dir.toLowerCase()) ? { key: 'msg.projects.reserved', vars: { dir } } : null;
}

// A name that is safe as a folder name on Windows (the assistant's folder and project folders). Here, without Node, so the
// first-run screen shows exactly the folder that will be created.
export function folderName(name, fallback = PRODUCT.folder) {
  const clean = String(name ?? '').normalize('NFC').replace(/[<>:"/\\|?*\u0000-\u001f]/g, '').replace(/[. ]+$/g, '').trim().slice(0, 60);
  if (!clean || /^(con|prn|aux|nul|com\d|lpt\d)$/i.test(clean)) return fallback;
  return clean;
}

// a project's name is also its folder's name, so a name that the folder could not keep as it is (\ / : * ? " < > |,
// a final dot or space, CON, NUL…) is refused instead of showing one name and saving another. Returns the text key of the
// problem, or null when the name is fine. Without Node, so the dialog can say it while the user types.
export function projectNameProblem(name) {
  const n = String(name ?? '').normalize('NFC').trim();
  if (!n) return 'msg.projects.needName';
  if (/[<>:"/\\|?*\u0000-\u001f]/.test(n)) return 'msg.projects.badChars';
  if (/[. ]$/.test(n)) return 'msg.projects.badEnd';
  if (n.length > 60) return 'msg.projects.tooLong';
  if (/^(con|prn|aux|nul|com\d|lpt\d)$/i.test(n)) return 'msg.projects.windowsName';
  return null;
}
