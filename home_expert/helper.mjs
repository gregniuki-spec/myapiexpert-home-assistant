// myAPIexpert PC helper: your expert works with files and programs on this PC, and you approve every change.
// The window is a page that only this PC can open. The expert never reaches the PC: it asks, and this program decides.
import { spawn } from 'node:child_process';
import crypto from 'node:crypto';
import fs from 'node:fs';
import http from 'node:http';
import path from 'node:path';
import { allDevices, canShare } from './home.mjs';
import { ADDON, apiOf, BACKUPS, chosen, HERE, homeAddress, homeApi, homeCheck, isHome, LIST, loadSettings, madeFile, plainError, saveSettings, SERVER, sharedLine, toolsFor, windowsLock, writeDown } from './settings.mjs';

// The add-on is for the home only, so it comes without the actions for files and programs.
const { checkFolder, checkProgram, createActions } = ADDON ? {} : await import('./actions.mjs');
const MAX_ROUNDS = 40;
const settings = loadSettings();
const NONE = { slug: '', folders: [], programs: [] };
const expert = () => chosen(settings) ?? NONE;
const keys = new Map(); // opened once per start
function keyOf(e) {
  if (!keys.has(e.slug)) keys.set(e.slug, windowsLock(e.locked_key, true));
  return keys.get(e.slug);
}
const save = () => saveSettings(settings);

const files = createActions?.(expert, { backups: BACKUPS, made: () => made }), home = homeCheck(expert);
const check = async (name, args) => (isHome(expert().slug) ? home(name, args) : files(name, args));

// ---- The talk with the expert ----
let messages = [], lines = [], cost = 0;
let made = null; // the newest picture or music: { title, url, type }
let task = null; // { stop: AbortController, waiting: { id, summary, details, answer } | null, doing }
const say = (who, text) => { lines.push({ who, text }); if (lines.length > 400) lines = lines.slice(-400); };
const note = (what, result) => { writeDown(what, result); say('did', `${what}: ${result}`); };

function readable(text) {
  return text.replace(/!?\[([^\]]*)\]\((\S+?)\)/g, (all, title, url) => {
    const file = madeFile(title, url);
    if (!file) return all;
    made = file;
    return `${file.type === '.mp3' || file.type === '.wav' ? 'Music' : 'Picture'}: ${title}\n${url}`;
  });
}

async function askExpert(signal) {
  const { slug } = expert(), key = keyOf(expert());
  for (let tries = 0; ; tries++) {
    const res = await fetch(`${SERVER}/v1/experts/${slug}/chat/completions`, {
      method: 'POST', headers: { authorization: `Bearer ${key}`, 'content-type': 'application/json' },
      body: JSON.stringify({ messages, tools: toolsFor(slug), stream: false }), redirect: 'error', signal: AbortSignal.any([signal, AbortSignal.timeout(180_000)]),
    });
    const body = await res.json().catch(() => null);
    if (res.ok && body?.choices?.[0]?.message) { cost += Number(body.x_expert?.billed_usd) || 0; return body.choices[0].message; }
    if ([429, 502, 503].includes(res.status) && tries < 2) { await new Promise((r) => setTimeout(r, 8_000)); signal.throwIfAborted(); continue; }
    throw new Error({ 401: 'The key is wrong or was revoked. Enter a new one under Settings.', 402: 'Your MyApiExpert credit, or the monthly limit of this key, is used up.', 404: 'This expert was not found. Check its name under Settings.' }[res.status] ?? `The server answered: ${String(body?.error?.message ?? res.status).slice(0, 200)}`);
  }
}

function approval(todo, signal) {
  return new Promise((resolve) => {
    const answer = (yes) => { if (!task?.waiting) return; task.waiting = null; signal.removeEventListener('abort', onStop); resolve(yes); };
    const onStop = () => answer(false);
    task.waiting = { id: crypto.randomUUID(), summary: todo.summary, details: todo.details ?? '', answer };
    signal.addEventListener('abort', onStop, { once: true });
  });
}

async function carryOut(call, signal) {
  const name = call.function?.name;
  let args;
  try { args = JSON.parse(call.function.arguments || '{}'); } catch { return { error: 'The details were not valid JSON.' }; }
  let todo;
  try {
    if (!toolsFor(expert().slug).some((t) => t.function.name === name)) throw new Error('This expert does not have this action.');
    todo = await check(name, args);
  } catch (e) { note(`Refused ${String(name).slice(0, 60)}`, e.message); return { error: e.message }; }
  if (todo.ask) {
    const yes = await approval(todo, signal);
    if (signal.aborted) return { error: 'The owner stopped the task.' };
    if (!yes) { note(todo.summary, 'you said no'); return { error: 'The owner said no. Do not try it again. Ask what they want instead.' }; }
  }
  task.doing = todo.summary;
  try {
    const result = await todo.run(signal);
    note(todo.summary, result.stopped ? 'stopped' : 'done');
    return result;
  } catch (e) {
    const message = plainError(e);
    note(todo.summary, `failed. ${message}`);
    return { error: message };
  } finally { if (task) task.doing = ''; }
}

/** Old file texts are dropped first, so a long talk does not get slow and dear. */
function shorten() {
  let total = messages.reduce((n, m) => n + (m.content?.length ?? 0), 0);
  for (const m of messages.slice(0, -6)) {
    if (total < 160_000) break;
    if (m.role === 'tool' && m.content.length > 500) { total -= m.content.length; m.content = '{"note":"Left out to save room. Read it again if you need it."}'; }
  }
}

async function work(text) {
  const stop = new AbortController();
  task = { stop, waiting: null, doing: '' };
  say('you', text);
  messages.push({ role: 'user', content: `${text}\n\n(From the ${ADDON ? 'home add-on' : 'PC helper'}. ${sharedLine(expert())})` });
  try {
    for (let round = 0; ; round++) {
      if (round >= MAX_ROUNDS) { say('helper', 'This took too many steps, so I stopped it. Try a smaller task.'); break; }
      shorten();
      const m = await askExpert(stop.signal);
      const calls = m.tool_calls ?? [];
      messages.push({ role: 'assistant', content: m.content ?? '', ...(calls.length ? { tool_calls: calls } : {}) });
      if (m.content?.trim()) say('expert', readable(m.content.trim()));
      if (!calls.length) { if (!m.content?.trim()) say('helper', 'The expert gave no answer. Please ask again.'); break; }
      for (const c of calls) {
        const result = stop.signal.aborted ? { error: 'The owner stopped the task.' } : await carryOut(c, stop.signal);
        messages.push({ role: 'tool', tool_call_id: c.id, name: c.function?.name, content: JSON.stringify(result) });
      }
      stop.signal.throwIfAborted();
    }
  } catch (e) {
    say('helper', stop.signal.aborted ? 'Stopped. Nothing more will happen.' : e.name === 'TimeoutError' ? 'The expert took too long. Try again.' : e.cause ? 'The server cannot be reached. Check the internet connection.' : e.message);
    if (messages.at(-1)?.role === 'user') messages.pop();
  } finally { task = null; }
}

// ---- What the window can ask for ----
const own = () => { if (expert() === NONE) throw new Error('Add your expert and its key first.'); if (task) throw new Error('Stop the task first.'); return expert(); };
const ownHome = () => { const e = own(); if (!isHome(e.slug)) throw new Error('This expert is not for the home.'); return e; };
const ownFiles = () => { const e = own(); if (ADDON || isHome(e.slug)) throw new Error('This expert has no folders or programs.'); return e; };
const fresh = () => { messages = []; lines = []; cost = 0; made = null; };
const freeName = (e, name) => { let n = name, i = 2; while (e.folders.some((f) => f.name.toLowerCase() === n.toLowerCase())) n = `${name} ${i++}`; return n; };
const calls = {
  state: () => ({
    addon: ADDON, home: isHome(expert().slug) ? { url: expert().home?.url ?? '', connected: ADDON || Boolean(expert().home?.locked_token), devices: expert().home?.devices ?? {}, pins: Object.keys(expert().home?.pins ?? {}) } : null,
    lines, cost, working: Boolean(task), doing: task?.doing ?? '', waiting: task?.waiting ? { id: task.waiting.id, summary: task.waiting.summary, details: task.waiting.details } : null,
    settings: { expert: expert().slug, experts: settings.experts.map((e) => ({ name: e.slug, folders: e.folders.length })), folders: expert().folders, programs: expert().programs, actions: toolsFor(expert().slug).map((t) => t.function.name) }, list: ADDON ? 'the log of this add-on, under Settings, Apps, Home expert.' : LIST,
  }),
  ask: ({ text }) => {
    if (task) throw new Error('A task is still running. Stop it first.');
    if (expert() === NONE) throw new Error('Enter your expert and its key under Settings first.');
    if (typeof text !== 'string' || !text.trim() || text.length > 20_000) throw new Error('Write what you want done.');
    void work(text.trim());
  },
  answer: ({ id, yes }) => { if (task?.waiting?.id !== id) throw new Error('This question is no longer open.'); task.waiting.answer(yes === true); },
  stop: () => task?.stop.abort(),
  fresh: () => { if (task) throw new Error('Stop the task first.'); fresh(); },
  connect: ({ expert: name, new_key }) => {
    if (task) throw new Error('Stop the task first.');
    const slug = String(name ?? '').trim(), key = String(new_key ?? '').trim();
    if (!/^[a-z0-9][a-z0-9-]{1,99}$/.test(slug)) throw new Error('Give the short name of the expert, such as pc-files-1a2b3c4d.');
    if (!/^[\x21-\x7e]{16,200}$/.test(key)) throw new Error(key ? 'That does not look like a key.' : 'Paste the key of this expert.');
    const locked_key = windowsLock(key), before = settings.experts.find((e) => e.slug === slug);
    if (before) before.locked_key = locked_key; else settings.experts.push({ slug, locked_key, folders: [], programs: [] });
    keys.set(slug, key);
    if (settings.current !== slug) { settings.current = slug; fresh(); }
    save();
  },
  choose: ({ expert: slug }) => {
    if (task) throw new Error('Stop the task first.');
    if (!settings.experts.some((e) => e.slug === slug)) throw new Error('This expert is not here.');
    if (settings.current !== slug) { settings.current = slug; fresh(); save(); }
  },
  remove_expert: ({ name }) => {
    if (task) throw new Error('Stop the task first.');
    settings.experts = settings.experts.filter((e) => e.slug !== name);
    keys.delete(name);
    if (settings.current === name) { settings.current = settings.experts[0]?.slug ?? ''; fresh(); }
    save();
  },
  connect_home: async ({ url, new_token }) => {
    const e = ownHome();
    if (ADDON) throw new Error('The add-on is connected already.');
    const address = homeAddress(url), token = String(new_token ?? '').trim();
    if (!/^[\x21-\x7e]{20,2000}$/.test(token)) throw new Error('Paste the long-lived access token of Home Assistant.');
    await homeApi({ url: address, token: () => token })('/config');
    if (e.home?.url !== address) e.home = { devices: {}, pins: {} };
    Object.assign(e.home, { url: address, locked_token: windowsLock(token) });
    save();
  },
  home_devices: async () => ({ devices: await allDevices(apiOf(ownHome())) }),
  share_devices: ({ devices }) => {
    const e = ownHome(), list = Object.entries(devices ?? {});
    if (list.length > 500 || list.some(([id]) => !canShare(id))) throw new Error('These devices cannot be shared.');
    e.home = { pins: {}, ...e.home, devices: Object.fromEntries(list.map(([id, d]) => [id, { ask: d?.ask === true, look: d?.look === true }])) };
    save();
  },
  set_pin: ({ device, new_pin }) => {
    const e = ownHome(), pin = String(new_pin ?? '').trim();
    if (!canShare(device) || !/^(lock|alarm_control_panel)\./.test(device)) throw new Error('This device has no PIN.');
    if (pin && !/^[\x21-\x7e]{1,32}$/.test(pin)) throw new Error('That does not look like a PIN.');
    e.home = { devices: {}, ...e.home, pins: { ...e.home?.pins } };
    if (pin) e.home.pins[device] = windowsLock(pin); else delete e.home.pins[device];
    save();
  },
  add_folder: ({ path: p }) => {
    const e = ownFiles(), real = checkFolder(p);
    if (e.folders.some((f) => f.path.toLowerCase() === real.toLowerCase())) throw new Error('This folder is shared already.');
    e.folders.push({ name: freeName(e, path.basename(real)), path: real });
    save();
  },
  remove_folder: ({ name }) => { const e = own(); e.folders = e.folders.filter((f) => f.name !== name); save(); },
  add_program: (p) => {
    const e = ownFiles(), ok = checkProgram(p);
    if (e.programs.some((x) => x.name.toLowerCase() === ok.name.toLowerCase())) throw new Error('There is a program with this name already.');
    e.programs.push(ok);
    save();
  },
  remove_program: ({ name }) => { const e = own(); e.programs = e.programs.filter((p) => p.name !== name); save(); },
};

// ---- The window: only this PC, only with the secret from this start, never from another website ----
const secret = process.env.PC_HELPER_TEST_SECRET ?? crypto.randomBytes(24).toString('base64url');
// In Home Assistant the page is inside its window, and only its own gateway may ask.
const GATE = process.env.HOME_TEST_GATE ?? '172.30.32.2';
const same = (a) => { const [x, y] = [Buffer.from(String(a ?? '')), Buffer.from(secret)]; return x.length === y.length && crypto.timingSafeEqual(x, y); };
const page = fs.readFileSync(path.join(HERE, 'page.html'), 'utf8').replace('<body>', ADDON ? `<body data-helper="${secret}">` : '<body>');
let address = '';
const server = http.createServer((req, res) => {
  const send = (status, body, type = 'application/json') => res.writeHead(status, {
    'content-type': `${type}; charset=utf-8`, 'cache-control': 'no-store', 'x-content-type-options': 'nosniff', 'referrer-policy': 'no-referrer', 'cross-origin-resource-policy': 'same-origin',
    'content-security-policy': `default-src 'none'; script-src 'self'; style-src 'self'; connect-src 'self'; base-uri 'none'; form-action 'none'; frame-ancestors ${ADDON ? "'self'" : "'none'"}`,
  }).end(type === 'application/json' ? JSON.stringify(body) : body);
  if (ADDON ? req.socket.remoteAddress?.replace(/^::ffff:/, '') !== GATE : req.headers.host !== address) return send(403, { error: 'Not possible.' }); // another name that points at this PC
  if (req.method === 'GET') {
    if (req.url === '/') return send(200, page, 'text/html');
    if (req.url === '/page.js') return send(200, fs.readFileSync(path.join(HERE, 'page.js'), 'utf8'), 'text/javascript');
    if (req.url === '/page.css') return send(200, fs.readFileSync(path.join(HERE, 'page.css'), 'utf8'), 'text/css');
    return send(404, { error: 'Not found.' });
  }
  const name = req.url.slice(1);
  if (req.method !== 'POST' || !Object.hasOwn(calls, name)) return send(404, { error: 'Not found.' });
  if (!same(req.headers['x-helper']) || (!ADDON && req.headers.origin && req.headers.origin !== `http://${address}`)) return send(403, { error: 'Open the window again with "Start PC helper".' });
  let body = '';
  req.on('data', (d) => { body += d; if (body.length > 100_000) req.destroy(); });
  req.on('end', async () => {
    try { send(200, (await calls[name](JSON.parse(body || '{}'))) ?? { ok: true }); } catch (e) { send(400, { error: e.message }); }
  });
});
server.listen(Number(process.env.PC_HELPER_PORT) || (ADDON ? 8099 : 0), ADDON ? '0.0.0.0' : '127.0.0.1', () => {
  if (ADDON) return console.log('The home expert is running. Open it in the side menu of Home Assistant.');
  address = `127.0.0.1:${server.address().port}`;
  const url = `http://${address}/#${secret}`;
  console.log(`\n  The PC helper is running. Its window opens in your browser.\n  Close this black window to end it.\n`);
  if (process.env.PC_HELPER_NO_BROWSER) return;
  spawn(path.join(process.env.SystemRoot ?? 'C:\\Windows', 'System32\\rundll32.exe'), ['url.dll,FileProtocolHandler', url], { detached: true, stdio: 'ignore' }).unref();
});
