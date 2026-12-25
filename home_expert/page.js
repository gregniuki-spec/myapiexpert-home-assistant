// Everything is shown as plain text: an answer can never add a picture, link or button of its own.
const $ = (id) => document.getElementById(id);
const inside = document.body.dataset.helper; // in Home Assistant the page brings it along
const secret = inside || location.hash.slice(1) || sessionStorage.getItem('helper') || '';
if (!inside) { sessionStorage.setItem('helper', secret); history.replaceState(null, '', '/'); }

let shown = '', asked = null, first = true;
const problem = (text) => { $('problem').textContent = text; $('problem').hidden = !text; };

async function call(name, body = {}) {
  let res;
  try { res = await fetch(name, { method: 'POST', headers: { 'content-type': 'application/json', 'x-helper': secret }, body: JSON.stringify(body) }); }
  catch { throw new Error(inside ? 'The add-on does not answer. Look at it under Settings, Apps.' : 'The helper is closed. Open "Start PC helper" again.'); }
  const json = await res.json();
  if (!res.ok) throw new Error(json.error);
  return json;
}
const act = async (name, body) => {
  try { await call(name, body); problem(''); await refresh(); return true; } catch (e) { problem(e.message); return false; }
};

function rows(id, items, text, remove) {
  $(id).replaceChildren(...items.map((item) => {
    const li = document.createElement('li'), span = document.createElement('span'), button = document.createElement('button');
    span.textContent = text(item);
    button.textContent = 'Remove';
    button.setAttribute('aria-label', `Remove ${item.name}`);
    button.onclick = () => act(remove, { name: item.name });
    li.append(span, button);
    return li;
  }));
}

// ---- The devices of the home ----
let homeOf = '', found = [], shared = {}, pins = [];
function tick(text, on, change) {
  const label = document.createElement('label'), box = document.createElement('input');
  label.className = 'tick'; box.type = 'checkbox'; box.checked = on; box.onchange = () => change(box.checked);
  label.append(box, text);
  return label;
}
function draw() {
  const words = $('find').value.toLowerCase().split(' ').filter(Boolean);
  const list = found.filter((d) => words.every((w) => `${d.name} ${d.room} ${d.kind}`.toLowerCase().includes(w)));
  $('share').hidden = !found.length;
  const out = [];
  let room = null;
  for (const d of list) {
    if (d.room !== room) { room = d.room; const h = document.createElement('h3'); h.textContent = room || 'Without a room'; out.push(h); }
    const row = document.createElement('div');
    row.className = 'device';
    row.append(tick(`${d.name} (${d.kind.replaceAll('_', ' ')}, ${d.state})`, d.id in shared, (on) => { if (on) shared[d.id] = { ask: false }; else delete shared[d.id]; draw(); }));
    if (d.id in shared && !d.look_only) row.append(tick('Only look, never change it', shared[d.id].look, (on) => { shared[d.id].look = on; draw(); }));
    if (d.id in shared && !d.look_only && !shared[d.id].look) row.append(tick(d.asks.length ? `Always ask me (it asks anyway for: ${d.asks.join(', ').replaceAll('_', ' ')})` : 'Always ask me', shared[d.id].ask, (on) => { shared[d.id].ask = on; }));
    if (d.id in shared && d.pin && !shared[d.id].look) {
      const label = document.createElement('label'), pin = document.createElement('input'), button = document.createElement('button');
      pin.type = 'password'; pin.autocomplete = 'off'; pin.placeholder = pins.includes(d.id) ? 'Saved. Empty removes it' : 'Its PIN';
      button.type = 'button'; button.textContent = 'Save PIN';
      button.onclick = async () => { if (await act('set_pin', { device: d.id, new_pin: pin.value })) draw(); };
      label.append(`PIN of ${d.name}: it stays here and never goes to the AI`, pin);
      row.append(label, button);
    }
    out.push(row);
  }
  $('devices').replaceChildren(...out);
}
$('load').onclick = async () => { try { found = (await call('home_devices')).devices; problem(''); draw(); } catch (e) { problem(e.message); } };
$('find').oninput = draw;
$('share').onclick = async () => { if (await act('share_devices', { devices: shared })) { found = []; draw(); $('load').textContent = `Saved ${Object.keys(shared).length}. Show devices`; } };
$('connect_home').onsubmit = async (e) => { e.preventDefault(); const f = e.target; if (await act('connect_home', { url: f.url.value, new_token: f.new_token.value })) { f.reset(); $('load').click(); } };

async function refresh() {
  const s = await call('state');
  $('status').textContent = s.waiting ? 'Waiting for your answer' : s.working ? s.doing || 'Thinking…' : 'Ready';
  $('stop').hidden = !s.working;
  $('fresh').disabled = $('choose').disabled = s.working;
  $('cost').textContent = s.cost ? `This talk has cost $${s.cost.toFixed(3)}.` : '';
  $('list').textContent = s.list;

  const now = JSON.stringify([s.lines, s.settings, s.home]);
  if (now !== shown) {
    shown = now;
    const atEnd = innerHeight + scrollY > document.body.scrollHeight - 200;
    $('hello').hidden = s.lines.length > 0;
    document.querySelectorAll('.line').forEach((p) => p.remove());
    $('talk').append(...s.lines.map((l) => {
      const p = document.createElement('p');
      p.className = `line ${l.who}${l.who === 'did' && !l.text.endsWith(': done') ? ' bad' : ''}`;
      p.textContent = l.text;
      return p;
    }));
    const { experts, expert, folders, programs, actions } = s.settings;
    $('choose').hidden = !experts.length;
    $('choose').replaceChildren(...experts.map((e) => new Option(e.name, e.name, false, e.name === expert)));
    rows('experts', experts, (e) => (/^(pc|ha)-home-/.test(e.name) ? e.name : `${e.name} (${e.folders === 1 ? '1 folder' : `${e.folders} folders`})`), 'remove_expert');
    rows('folders', folders, (f) => `${f.name}: ${f.path}`, 'remove_folder');
    rows('programs', programs, (p) => `${p.name}: ${p.path}${p.takes_file ? ' (may open a file)' : ''}${p.kind === 'task' ? ' (task)' : ''}`, 'remove_program');
    $('own').hidden = !expert || Boolean(s.home);
    $('home').hidden = !expert || !s.home;
    document.querySelectorAll('.pc').forEach((x) => { x.hidden = s.addon; });
    document.querySelectorAll('.addon').forEach((x) => { x.hidden = !s.addon; });
    document.querySelectorAll('.house').forEach((x) => { x.hidden = !s.home && !s.addon; });
    document.querySelectorAll('.files').forEach((x) => { x.hidden = Boolean(s.home || s.addon); });
    if (s.addon) document.title = document.querySelector('h1').textContent = 'Home expert';
    if (s.home) {
      $('connected').textContent = s.home.connected ? `Connected to ${s.home.url}.` : 'Not connected yet.';
      if (expert !== homeOf) { homeOf = expert; shared = structuredClone(s.home.devices); found = []; draw(); }
      pins = s.home.pins;
      $('load').disabled = !s.home.connected;
    }
    $('starts').hidden = !actions.includes('run_program');
    document.querySelectorAll('.who').forEach((w) => { w.textContent = expert; });
    if (atEnd) scrollTo(0, document.body.scrollHeight);
  }
  if (first) {
    first = false;
    if (s.home ? !Object.keys(s.home.devices).length : !s.settings.folders.length) $('toggle').click();
  }

  if (s.waiting?.id !== asked) {
    asked = s.waiting?.id ?? null;
    $('approval').hidden = !asked;
    if (asked) {
      $('summary').textContent = `${s.waiting.summary}?`;
      $('details').textContent = s.waiting.details;
      $('details').hidden = !s.waiting.details;
      $('yes').disabled = true; // so that a click meant for something else is not a yes
      setTimeout(() => { $('yes').disabled = false; }, 700);
      $('approval').scrollIntoView({ block: 'center' });
    }
  }
}

$('yes').onclick = () => act('answer', { id: asked, yes: true });
$('no').onclick = () => act('answer', { id: asked, yes: false });
$('stop').onclick = () => act('stop');
$('fresh').onclick = () => act('fresh');
$('choose').onchange = () => act('choose', { expert: $('choose').value });
$('toggle').onclick = () => { $('settings').hidden = !$('settings').hidden; $('toggle').setAttribute('aria-expanded', String(!$('settings').hidden)); };
$('text').onkeydown = (e) => { if (e.key === 'Enter' && !e.shiftKey && !e.isComposing) { e.preventDefault(); $('ask').requestSubmit(); } };
$('ask').onsubmit = async (e) => { e.preventDefault(); if (await act('ask', { text: $('text').value })) { $('text').value = ''; scrollTo(0, document.body.scrollHeight); } };
$('connect').onsubmit = async (e) => { e.preventDefault(); const f = e.target; if (await act('connect', { expert: f.expert.value, new_key: f.new_key.value })) f.reset(); };
$('folder').onsubmit = async (e) => { e.preventDefault(); if (await act('add_folder', { path: e.target.path.value })) e.target.reset(); };
$('program').onsubmit = async (e) => { e.preventDefault(); const f = e.target; if (await act('add_program', { name: f.elements.name.value, path: f.path.value, takes_file: f.takes_file.checked, kind: f.task.checked ? 'task' : 'open' })) f.reset(); };

(async function loop() {
  try { await refresh(); } catch (e) { problem(e.message); $('status').textContent = ''; }
  setTimeout(loop, 800);
})();
