import * as duckdb from 'https://cdn.jsdelivr.net/npm/@duckdb/duckdb-wasm@1.29.0/+esm';

const $ = (s, r = document) => r.querySelector(s);
const editor = $('#editor'), results = $('#results'), resbar = $('#resbar'), status = $('#status');
const MAXROWS = 1000;
let conn, lastRows = null, lastCols = null;

// per-team stats present as team1_X / team2_X in the raw file (after name normalisation)
const STATS = ['rating','acs','kills','deaths','assists','deltakd','kast','adr','hs','fk','fd','deltafkfd','pistols',
  'ecoswon','ecos','semibuys_won','semibuys','fullbuys_won','fullbuys','rounds','atk_rounds','def_rounds'];
const sideSql = (me, op) => `SELECT match_id, game_id, event_id, date, map, team${me}id AS team_id, team${me}_name AS team,
  team${op}id AS opp_id, team${op}_name AS opp, ${STATS.map(s => `team${me}_${s} AS ${s}`).join(', ')},
  team${op}_rounds AS opp_rounds, team${me}_rounds > team${op}_rounds AS won FROM games`;

const CHALLENGES = [
  ['Warm-up', 'Count the maps', 'How many rows (maps played) are in <code>games</code>?', 'SELECT COUNT(*) FROM games', 'COUNT(*) counts rows.'],
  ['Warm-up', 'Date range', 'Return the earliest and latest <code>date</code> in <code>games</code>.', 'SELECT MIN(date), MAX(date) FROM games', 'MIN and MAX work on dates.'],
  ['Warm-up', 'Sentinel high scores', 'List the 5 highest <code>team1_acs</code> values, with <code>team1_name</code> and <code>date</code>, highest first.', 'SELECT team1_name, date, team1_acs FROM games ORDER BY team1_acs DESC LIMIT 5', 'ORDER BY ... DESC LIMIT.'],
  ['Filtering', 'Sentinels at home', 'Count maps where <code>team1_name</code> is \'Sentinels\'.', "SELECT COUNT(*) FROM games WHERE team1_name = 'Sentinels'", 'Use WHERE with a string literal in single quotes.'],
  ['Filtering', 'Overtime maps', 'Count maps where the combined rounds (team1_rounds + team2_rounds) exceeded 26.', 'SELECT COUNT(*) FROM games WHERE team1_rounds + team2_rounds > 26', 'Regulation maxes out at 13+11=24 or 13+12 = 25, overtime goes beyond.'],
  ['Aggregation', 'Rounds by year', 'For each year (<code>year(date)</code>) return the year and number of maps, ordered by year.', 'SELECT year(date) AS yr, COUNT(*) AS maps FROM games GROUP BY yr ORDER BY yr', 'GROUP BY year(date).'],
  ['Aggregation', 'Busiest events', 'Top 5 <code>event_id</code>s by number of maps played, with the count.', 'SELECT event_id, COUNT(*) AS maps FROM games GROUP BY event_id ORDER BY maps DESC LIMIT 5', 'GROUP BY event_id, ORDER BY the count.'],
  ['Views', 'Most winning teams', 'Using <code>team_games</code>, return the 10 teams with the most map wins (<code>won</code> is a boolean), as <code>team, wins</code>. Ties: order by team.', 'SELECT team, SUM(won::INT) AS wins FROM team_games GROUP BY team ORDER BY wins DESC, team LIMIT 10', 'SUM(won::INT) counts true values.'],
  ['Views', 'Win rate (min 100 maps)', 'Teams with at least 100 maps played: <code>team, maps, win_pct</code> (win_pct = 100*wins/maps rounded to 1 decimal). Top 10 by win_pct, ties by team.', 'SELECT team, COUNT(*) AS maps, ROUND(100.0*AVG(won::INT),1) AS win_pct FROM team_games GROUP BY team HAVING COUNT(*) >= 100 ORDER BY win_pct DESC, team LIMIT 10', 'HAVING filters after aggregation. AVG of 0/1 is the rate.'],
  ['Views', 'Attack vs defense', 'For all of <code>team_games</code> return <code>sum(atk_rounds)</code> and <code>sum(def_rounds)</code> (columns named atk and def). Which side wins more?', 'SELECT SUM(atk_rounds) AS atk, SUM(def_rounds) AS def FROM team_games', 'atk_rounds are rounds won while attacking.'],
  ['Window functions', 'Best ACS per team', 'For each team, their single highest-ACS map: <code>team, acs</code>, for the 10 highest overall (ties by team). Use <code>team_games</code>.', 'SELECT team, MAX(acs) AS acs FROM team_games GROUP BY team ORDER BY acs DESC, team LIMIT 10', 'MAX + GROUP BY team.'],
  ['Window functions', 'Rolling form', 'For team \'Sentinels\' in <code>team_games</code>, show <code>date, won</code> and a <code>form</code> column: win rate of their last 5 maps including current (AVG(won::INT) OVER (ORDER BY date, game_id ROWS 4 PRECEDING)). Return the last 10 rows by date, game_id.', "SELECT * FROM (SELECT date, won, AVG(won::INT) OVER (ORDER BY date, game_id ROWS 4 PRECEDING) AS form, game_id FROM team_games WHERE team = 'Sentinels') ORDER BY date DESC, game_id DESC LIMIT 10", 'Compute the window in a subquery, then filter/limit outside it.'],
  ['Joins', 'Head to head', 'Maps between \'Sentinels\' and \'100 Thieves\' (either side): return <code>team, wins</code> for each, wins = maps won. Order by wins DESC, team.', "SELECT team, SUM(won::INT) AS wins FROM team_games WHERE team IN ('Sentinels','100 Thieves') AND opp IN ('Sentinels','100 Thieves') GROUP BY team ORDER BY wins DESC, team", 'Filter both team and opp.']
];

const EXAMPLES = [
  ['Peek at the data', 'SELECT * FROM games LIMIT 20'],
  ['Maps per year', 'SELECT year(date) AS yr, COUNT(*) AS maps\nFROM games\nGROUP BY yr\nORDER BY yr'],
  ['Top teams by win rate', "SELECT team, COUNT(*) AS maps, ROUND(100.0*AVG(won::INT),1) AS win_pct\nFROM team_games\nGROUP BY team\nHAVING COUNT(*) >= 100\nORDER BY win_pct DESC\nLIMIT 15"],
  ['Does winning pistols matter?', 'SELECT pistols, ROUND(100.0*AVG(won::INT),1) AS win_pct, COUNT(*) AS n\nFROM team_games\nGROUP BY pistols\nORDER BY pistols'],
  ['Best ACS seasons (team average)', "SELECT team, year(date) AS yr, ROUND(AVG(acs),1) AS avg_acs, COUNT(*) AS maps\nFROM team_games\nGROUP BY team, yr\nHAVING COUNT(*) >= 30\nORDER BY avg_acs DESC\nLIMIT 15"],
  ['First kills vs winning', 'SELECT fk - fd AS fk_diff, COUNT(*) AS n, ROUND(100.0*AVG(won::INT),1) AS win_pct\nFROM team_games\nGROUP BY fk_diff\nHAVING COUNT(*) > 100\nORDER BY fk_diff'],
  ['Map popularity by year', 'SELECT year(date) AS yr, map, COUNT(*) AS n\nFROM games\nGROUP BY ALL\nORDER BY yr, n DESC'],
  ['Rolling 10-map rating', "SELECT date, team, rating,\n  ROUND(AVG(rating) OVER (ORDER BY date, game_id ROWS 9 PRECEDING),3) AS rolling10\nFROM team_games\nWHERE team = 'Sentinels'\nORDER BY date DESC\nLIMIT 30"],
  ['Upsets (winner had worse rating)', 'SELECT COUNT(*) FILTER (WHERE team1_rounds > team2_rounds AND team1_rating < team2_rating)\n     + COUNT(*) FILTER (WHERE team2_rounds > team1_rounds AND team2_rating < team1_rating) AS upsets,\n  COUNT(*) AS maps\nFROM games'],
  ['Describe a table', 'DESCRIBE games']
];

// ---------- DuckDB ----------
async function boot() {
  const bundle = await duckdb.selectBundle(duckdb.getJsDelivrBundles());
  const url = URL.createObjectURL(new Blob([`importScripts("${bundle.mainWorker}");`], { type: 'text/javascript' }));
  const db = new duckdb.AsyncDuckDB(new duckdb.VoidLogger(), new Worker(url));
  await db.instantiate(bundle.mainModule, bundle.pthreadWorker);
  status.textContent = 'Downloading CSV…';
  const buf = new Uint8Array(await (await fetch('data/NewVLRDataRaw.csv')).arrayBuffer());
  await db.registerFileBuffer('vlr.csv', buf);
  conn = await db.connect();
  status.textContent = 'Building tables…';
  await conn.query(`CREATE TABLE games AS SELECT * FROM read_csv('vlr.csv', header=true, normalize_names=true, sample_size=-1)`);
  for (const c of ['match', 'game', 'event']) await conn.query(`ALTER TABLE games RENAME COLUMN ${c}id TO ${c}_id`);
  await conn.query(`ALTER TABLE games RENAME COLUMN _map TO map`);
  await conn.query(`CREATE VIEW team_games AS ${sideSql(1, 2)} UNION ALL ${sideSql(2, 1)}`);
  const n = await q('SELECT COUNT(*) AS n FROM games');
  status.textContent = `${Number(n[1][0][0]).toLocaleString()} maps loaded`;
  $('#btn-run').disabled = false;
  await renderSchema();
}

async function q(sql) {
  const r = await conn.query(sql);
  const cols = r.schema.fields.map(f => f.name);
  const types = r.schema.fields.map(f => String(f.type));
  const rows = r.toArray().map(row => cols.map(c => norm(row[c])));
  return [cols, rows, types];
}
function norm(v) {
  if (v === null || v === undefined) return null;
  if (typeof v === 'bigint') return Number(v);
  if (v instanceof Date) return v.toISOString().slice(0, 10);
  if (typeof v === 'number' || typeof v === 'boolean' || typeof v === 'string') return v;
  if (typeof v.toString === 'function' && v.constructor?.name === 'Decimal') return Number(v.toString());
  return typeof v === 'object' ? JSON.stringify(v, (k, x) => typeof x === 'bigint' ? Number(x) : x) : String(v);
}

// ---------- schema ----------
async function renderSchema() {
  const box = $('#schema-list'); box.innerHTML = '';
  for (const t of ['games', 'team_games']) {
    const [, rows] = await q(`DESCRIBE ${t}`);
    const d = document.createElement('div');
    d.innerHTML = `<div class="tbl">${t}<small>${t === 'games' ? 'one row per map' : 'one row per team per map'}</small></div>`;
    d.firstChild.onclick = () => insert(t);
    rows.forEach(([name, type]) => {
      const c = document.createElement('div'); c.className = 'col'; c.dataset.n = name;
      c.innerHTML = `<span>${name}</span><em>${String(type).replace('VARCHAR', 'text').toLowerCase()}</em>`;
      c.onclick = () => insert(name);
      d.appendChild(c);
    });
    box.appendChild(d);
  }
}
$('#col-search').oninput = e => {
  const v = e.target.value.toLowerCase();
  document.querySelectorAll('.col').forEach(c => c.style.display = c.dataset.n.includes(v) ? '' : 'none');
};
function insert(text) {
  const s = editor.selectionStart, e = editor.selectionEnd;
  editor.setRangeText(text, s, e, 'end'); editor.focus(); persist();
}

// ---------- run ----------
function show(cols, rows, ms, extra = '') {
  lastCols = cols; lastRows = rows;
  $('#btn-csv').disabled = !rows.length;
  if (!cols.length) { results.innerHTML = '<div class="empty">Query ran. No result set.</div>'; }
  else {
    const shown = rows.slice(0, MAXROWS);
    const num = cols.map((_, i) => shown.some(r => typeof r[i] === 'number'));
    results.innerHTML = '<table><thead><tr>' + cols.map(c => `<th>${esc(c)}</th>`).join('') + '</tr></thead><tbody>' +
      shown.map(r => '<tr>' + r.map((v, i) => v === null ? '<td class="null">NULL</td>' :
        `<td class="${num[i] && typeof v === 'number' ? 'n' : ''}">${esc(typeof v === 'number' && !Number.isInteger(v) ? +v.toFixed(4) : v)}</td>`).join('') + '</tr>').join('') + '</tbody></table>';
  }
  resbar.className = 'ok';
  resbar.textContent = `${rows.length.toLocaleString()} row${rows.length === 1 ? '' : 's'}${rows.length > MAXROWS ? ` (showing first ${MAXROWS})` : ''} · ${ms.toFixed(0)} ms${extra}`;
}
const esc = s => String(s).replace(/[&<>"]/g, c => ({ '&': '&amp;', '<': '&lt;', '>': '&gt;', '"': '&quot;' }[c]));
async function run() {
  if (!conn) return;
  const sel = editor.value.slice(editor.selectionStart, editor.selectionEnd).trim();
  const sql = sel || editor.value.trim();
  if (!sql) return;
  const t = performance.now();
  try { const [c, r] = await q(sql); show(c, r, performance.now() - t); }
  catch (e) { results.innerHTML = `<div class="errbox">${esc(e.message)}</div>`; resbar.className = 'err'; resbar.textContent = 'Error'; lastRows = null; $('#btn-csv').disabled = true; }
  persist();
}
$('#btn-run').onclick = run;
$('#btn-clear').onclick = () => { editor.value = ''; persist(); editor.focus(); };
$('#btn-csv').onclick = () => {
  const cell = v => v === null ? '' : /[",\n]/.test(String(v)) ? `"${String(v).replace(/"/g, '""')}"` : v;
  const csv = [lastCols.map(cell).join(','), ...lastRows.map(r => r.map(cell).join(','))].join('\n');
  const a = document.createElement('a'); a.href = URL.createObjectURL(new Blob([csv], { type: 'text/csv' })); a.download = 'result.csv'; a.click();
};
editor.addEventListener('keydown', e => {
  if ((e.ctrlKey || e.metaKey) && e.key === 'Enter') { e.preventDefault(); run(); }
  else if (e.key === 'Tab') { e.preventDefault(); insert('  '); }
});
const persist = () => localStorage.setItem('valsql-editor', editor.value);

// ---------- side panel ----------
document.querySelectorAll('.tab').forEach(b => b.onclick = () => {
  document.querySelectorAll('.tab').forEach(x => x.classList.toggle('active', x === b));
  document.querySelectorAll('.tabbody').forEach(x => x.hidden = x.id !== 'tab-' + b.dataset.tab);
});
const solved = new Set(JSON.parse(localStorage.getItem('valsql-solved') || '[]'));
const key = rows => JSON.stringify(rows.map(r => r.map(v => typeof v === 'number' ? Math.round(v * 1000) / 1000 : v)));
async function check(i, box) {
  const [, , , sol, ] = CHALLENGES[i], m = $('.msg', box);
  const t = performance.now();
  try {
    const [uc, ur] = await q(editor.value.trim().replace(/;+\s*$/, '')); const [, sr] = await q(sol);
    show(uc, ur, performance.now() - t);
    const ordered = /order\s+by/i.test(sol);
    const a = ur.map(r => JSON.stringify(r)), b = sr.map(r => JSON.stringify(r));
    const same = ordered ? key(ur) === key(sr) : key(ur.slice().sort()) === key(sr.slice().sort());
    // compare values only (column names may differ)
    if (same) { solved.add(i); localStorage.setItem('valsql-solved', JSON.stringify([...solved])); m.className = 'msg good'; m.textContent = 'Correct!'; box.classList.add('done'); updScore(); }
    else { m.className = 'msg bad'; m.textContent = ur.length !== sr.length ? `Expected ${sr.length} row(s), got ${ur.length}.` : 'Row count matches but values differ.'; }
  } catch (e) { m.className = 'msg bad'; m.textContent = e.message.split('\n')[0]; }
}
const updScore = () => $('#score').textContent = `${solved.size}/${CHALLENGES.length}`;
function renderChallenges() {
  const box = $('#tab-challenges'); let sec = '';
  CHALLENGES.forEach(([lvl, title, desc, sol, hint], i) => {
    if (lvl !== sec) { sec = lvl; box.insertAdjacentHTML('beforeend', `<div class="sec">${lvl}</div>`); }
    const c = document.createElement('div'); c.className = 'card' + (solved.has(i) ? ' done' : '');
    c.innerHTML = `<h4>${title}</h4><p>${desc}</p><div class="row"><button data-a="check">Check my query</button><button data-a="hint">Hint</button><button data-a="sol">Solution</button></div><div class="msg"></div>`;
    c.onclick = e => {
      const a = e.target.dataset.a, m = $('.msg', c); if (!a) return;
      if (a === 'check') check(i, c);
      if (a === 'hint') { m.className = 'msg hint'; m.textContent = hint; }
      if (a === 'sol') { if ($('pre', c)) $('pre', c).remove(); else c.insertAdjacentHTML('beforeend', `<pre class="sol">${esc(sol)}</pre>`); }
    };
    box.appendChild(c);
  });
  updScore();
  $('#tab-examples').innerHTML = EXAMPLES.map(([t, s], i) => `<div class="card"><h4>${t}</h4><div class="row"><button data-i="${i}">Load into editor</button></div></div>`).join('') +
    '<div class="sec">Tips</div><div class="card"><p><code>games</code> has one row per map with <code>team1_*</code> / <code>team2_*</code> columns. <code>team_games</code> flips that into one row per team per map (with <code>team</code>, <code>opp</code>, <code>won</code>, <code>acs</code>, <code>rating</code>...), which is usually easier to aggregate.</p></div>';
  $('#tab-examples').onclick = e => { const i = e.target.dataset.i; if (i === undefined) return; editor.value = EXAMPLES[i][1]; persist(); run(); };
}

editor.value = localStorage.getItem('valsql-editor') || EXAMPLES[0][1];
renderChallenges();
boot().catch(e => { status.textContent = 'Failed: ' + e.message; console.error(e); });
