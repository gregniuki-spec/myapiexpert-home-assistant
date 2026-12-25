// What the window and the Pi expert share: the server, the owner's settings and the locked key.
// The Home Assistant add-on is this same program: ADDON is true there, and it only offers the actions for the home.
import { spawnSync } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';
import { createHome, HOME_TOOLS, homeProblem } from './home.mjs';

export const HERE = path.dirname(fileURLToPath(import.meta.url));
export const ADDON = Boolean(process.env.SUPERVISOR_TOKEN);
export const DATA = process.env.PC_HELPER_DATA ?? (ADDON ? '/data' : path.join(os.homedir(), '.myapiexpert-pc'));
export const SERVER = (process.env.PC_HELPER_SERVER ?? 'https://gregniuki-myapiexpert-api.hf.space').replace(/\/$/, '');
if (!/^https:\/\/|^http:\/\/127\.0\.0\.1(:|$)/.test(SERVER)) throw new Error('The server address has to start with https://');
export const LIST = path.join(DATA, 'what-it-did.jsonl');
export const BACKUPS = path.join(DATA, 'earlier-versions');
/** What an expert is told about each action. actions.mjs checks and runs them. */
const { tools, kinds } = JSON.parse(fs.readFileSync(path.join(HERE, 'tools.json'), 'utf8'));
const homeTools = HOME_TOOLS.map((f) => ({ type: 'function', function: f }));
export const isHome = (slug) => ADDON || /^(pc|ha)-home-/.test(slug);
/** An expert of a kind (pc-website-…) gets only the actions of its job. Any other expert of the owner gets all for the PC. */
export const toolsFor = (slug) => { if (isHome(slug)) return homeTools; const list = kinds[/^pc-([a-z]+)-/.exec(slug)?.[1]]; return list ? tools.filter((t) => list.includes(t.function.name)) : tools; };
const FILE = path.join(DATA, 'settings.json');
fs.mkdirSync(DATA, { recursive: true });

/** The key is locked with Windows' own protection for this user account. The add-on keeps it in its own folder, which only Home Assistant reads. */
export function windowsLock(text, open) {
  if (ADDON) return text;
  const command = open
    ? '$s = ConvertTo-SecureString ([Console]::In.ReadToEnd().Trim()); [Console]::Out.Write([Net.NetworkCredential]::new("", $s).Password)'
    : '[Console]::Out.Write((ConvertFrom-SecureString (ConvertTo-SecureString ([Console]::In.ReadToEnd().Trim()) -AsPlainText -Force)))';
  const { PSModulePath: _, ...env } = process.env;
  const r = spawnSync(path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32\\WindowsPowerShell\\v1.0\\powershell.exe'), ['-NoProfile', '-NonInteractive', '-Command', command], { input: text, encoding: 'utf8', windowsHide: true, env });
  if (r.status !== 0 || !r.stdout) throw new Error('Windows could not lock or open the key. Enter it again.');
  return r.stdout;
}

/** Each expert has its own key, folders and programs: { slug, locked_key, folders, programs }. */
export function loadSettings() {
  let settings = { current: '', experts: [] };
  try { settings = { ...settings, ...JSON.parse(fs.readFileSync(FILE, 'utf8')) }; } catch { /* first start */ }
  return settings;
}
export const chosen = (settings) => settings.experts.find((e) => e.slug === settings.current) ?? null;
export const saveSettings = (settings) => { fs.writeFileSync(`${FILE}.new`, JSON.stringify(settings, null, 1), { mode: 0o600 }); fs.renameSync(`${FILE}.new`, FILE); };

/** Names what was done, never what was in a file. */
export const writeDown = (what, result) => { if (ADDON) console.log(`${what}: ${result}`); try { fs.appendFileSync(LIST, `${JSON.stringify({ time: new Date().toISOString(), what, result })}\n`); } catch { /* the task goes on */ } };

const now = () => `Now: ${new Date().toString().slice(0, 21)}.`;
export const sharedLine = (expert) => (isHome(expert.slug) ? `Shared devices: ${Object.keys(expert.home?.devices ?? {}).length || 'none yet'}. ${now()}` : `Shared folders: ${expert.folders.map((f) => f.name).join(', ') || 'none yet'}. Allowed programs: ${expert.programs.map((p) => `${p.name}${p.takes_file ? ' (takes a file)' : ''}`).join(', ') || 'none yet'}. ${now()}`);

/** Pictures and music come as links. Only files of our own server count. */
export function madeFile(title, url) {
  const type = url.startsWith(`${SERVER}/media/`) && /^[A-Za-z0-9_-]{32}(\.(?:jpg|png|webp|mp3|wav))$/.exec(url.slice(SERVER.length + 7))?.[1];
  return type ? { title, url, type } : null;
}

/** Windows' own messages hold full addresses, which the expert does not need. */
export const plainError = (e) => (e.code ? { EBUSY: 'The file is open in another program.', EPERM: 'Windows did not allow it.', EACCES: 'Windows did not allow it.', ENOSPC: 'The disk is full.' }[e.code] ?? `It did not work (${e.code}).` : e.message);

// ---- Home Assistant ----
/** Without https only inside the home: the access would travel openly. */
export function homeAddress(input) {
  let url;
  try { url = new URL(String(input ?? '').trim()); } catch { throw new Error('Give the address of Home Assistant, such as http://homeassistant.local:8123'); }
  const near = /^(localhost|homeassistant|[a-z0-9-]+\.local|127\.\d+\.\d+\.\d+|10\.\d+\.\d+\.\d+|192\.168\.\d+\.\d+|172\.(1[6-9]|2\d|3[01])\.\d+\.\d+)$/i.test(url.hostname);
  if (url.protocol !== 'https:' && !(url.protocol === 'http:' && near)) throw new Error('Outside your home the address has to start with https://');
  if (url.username || url.password) throw new Error('Leave the user name and password out of the address.');
  return url.origin;
}
export function homeApi(home) {
  const base = ADDON ? `${process.env.HOME_TEST_SERVER ?? 'http://supervisor/core'}/api` : `${home.url}/api`;
  return async (place, body, signal) => {
    const limit = AbortSignal.timeout(15_000);
    let res;
    try {
      res = await fetch(base + place, {
        method: body ? 'POST' : 'GET', headers: { authorization: `Bearer ${ADDON ? process.env.SUPERVISOR_TOKEN : home.token()}`, ...(body ? { 'content-type': 'application/json' } : {}) },
        body: body && JSON.stringify(body), redirect: 'error', signal: signal ? AbortSignal.any([signal, limit]) : limit,
      });
    } catch (e) { if (signal?.aborted) throw e; throw new Error('Home Assistant cannot be reached. Check that it runs and that the address is right.'); }
    if (!res.ok) throw new Error(homeProblem(res.status));
    const text = await res.text();
    try { return JSON.parse(text); } catch { return text; }
  };
}
const opened = new Map(); // locked text to open text, once per start
export const unlock = (locked) => { if (!opened.has(locked)) opened.set(locked, windowsLock(locked, true)); return opened.get(locked); };
export function apiOf(expert) {
  if (ADDON) return homeApi({});
  if (!expert.home?.url || !expert.home.locked_token) throw new Error('Home Assistant is not connected yet. The owner does that under Settings.');
  return homeApi({ url: expert.home.url, token: () => unlock(expert.home.locked_token) });
}
/** The actions for the home, for the expert that is chosen at the moment. */
export const homeCheck = (expert) => createHome({
  api: (...a) => apiOf(expert())(...a),
  settings: () => { const { devices = {}, pins = {} } = expert().home ?? {}; return { devices, pin: (id) => (pins[id] ? unlock(pins[id]) : undefined) }; },
});
