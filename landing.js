'use strict';
// AX 랜딩: 전체 분임조 합계. 웨이퍼 한 장의 칩을 분임조마다 업무 공수 비율대로 나누고, 자동화한 몫만큼 불을 켠다(수율 = 자동화율).
// 자동화율 숫자는 따로 쓰지 않고 웨이퍼 칩 위에 점 글자로 찍는다. 들어올 때 노광기가 샷 단위로 지그재그로 지나가며 칩을 깨운다.
// 공용 도구(h, s, api, fmtMin, pctText, effortOf, 테마 고르기)는 common.js에 있다.

const L_POLL_MS = 4000;
const SHOTS_MS = 1500;          // 노광 샷이 웨이퍼 전체를 도는 시간. 마지막 섬광까지 합쳐 2초 안쪽
const SHOT_FLASH_MS = 260;
const SHOT_SPAN = 3;            // 샷 하나 = 칩 3×3
const DIE_SLOTS = 400;          // 웨이퍼 칩 수. 업무 수와 무관하게 고정(칩은 공수 몫). "100%"가 칩 위에 들어갈 만큼
const FIND_FROM = 8;            // 분임조가 이만큼 넘으면 찾기 칸을 보인다
const STACK_MAX = 8;            // 웨이퍼 둘레 이름표·월별 색 나눔을 하는 최대 분임조 수
const lmotion = matchMedia('(prefers-reduced-motion: reduce)');

const L = {
  data: null,          // /api/groups 응답
  monthly: null,
  wafer: null,         // { sig, dies, byGroup, grid: Map("i,j" → die idx), n, pitch }
  introDone: false,
  introRunning: false,
  shown: undefined,    // 칩 위에 지금 찍혀 있는 글자
  target: null,
  lastId: 0,
  pings: 0,
  find: '',
};

/* ---------- 점 글자(5×7, 획 두 칸): 설비 LED 표시기 같은 굵은 숫자. 웨이퍼 숫자와 맺음 띠가 같이 쓴다 ---------- */
const GLYPH = {
  0: ['#####', '##.##', '##.##', '##.##', '##.##', '##.##', '#####'],
  1: ['..##.', '.###.', '..##.', '..##.', '..##.', '..##.', '.####'],
  2: ['#####', '...##', '...##', '#####', '##...', '##...', '#####'],
  3: ['#####', '...##', '...##', '.####', '...##', '...##', '#####'],
  4: ['##.##', '##.##', '##.##', '#####', '...##', '...##', '...##'],
  5: ['#####', '##...', '##...', '#####', '...##', '...##', '#####'],
  6: ['#####', '##...', '##...', '#####', '##.##', '##.##', '#####'],
  7: ['#####', '...##', '...##', '..##.', '..##.', '.##..', '.##..'],
  8: ['#####', '##.##', '##.##', '#####', '##.##', '##.##', '#####'],
  9: ['#####', '##.##', '##.##', '#####', '...##', '...##', '#####'],
  '%': ['##..#', '##.##', '...#.', '..#..', '.#...', '##.##', '#..##'],
  '<': ['...##', '..##.', '.##..', '##...', '.##..', '..##.', '...##'],
  '-': ['.....', '.....', '.....', '#####', '.....', '.....', '.....'],
  A: ['.###.', '#...#', '#...#', '#####', '#...#', '#...#', '#...#'],
  X: ['#...#', '#...#', '.#.#.', '..#..', '.#.#.', '#...#', '#...#'],
  E: ['#####', '#....', '#....', '####.', '#....', '#....', '#####'],
  T: ['#####', '..#..', '..#..', '..#..', '..#..', '..#..', '..#..'],
  C: ['.####', '#....', '#....', '#....', '#....', '#....', '.####'],
  H: ['#...#', '#...#', '#...#', '#####', '#...#', '#...#', '#...#'],
  ' ': ['.....', '.....', '.....', '.....', '.....', '.....', '.....'],
};
// 글자열 → 켜질 점 [열, 행] 목록과 전체 폭(글자 사이 한 칸)
function dots(text) {
  const out = [];
  [...text].forEach((ch, k) => (GLYPH[ch] || GLYPH['-']).forEach((row, r) => [...row].forEach((c, x) => { if (c === '#') out.push([k * 6 + x, r]); })));
  return { pts: out, w: text.length * 6 - 1 };
}
// 칩 위에 찍을 글자: pctText와 같은 규칙(1% 미만, 99%)을 점 글자로
function markText(p) {
  if (p == null) return '-';
  const v = Math.round(p * 100);
  if (v === 0 && p > 0) return '<1%';
  if (v === 100 && p < 1) return '99%';
  return `${v}%`;
}

/* ---------- 불러오기 ---------- */
async function loadGroups(first) {
  try {
    L.data = await api('GET', '/api/groups');
    hideLBanner();
  } catch (e) {
    showLBanner(`분임조 목록을 불러오지 못했습니다. ${errText(e)}`, () => loadGroups(first));
    if (!first) return;
    L.data = { totals: {}, groups: [] };
  }
  renderHero(first);
  renderGroups();
  if (first) loadTrend(); // 월별은 처음과 이벤트 뒤에만
}
// 월별: 고른 해(L.year, 없으면 올해)의 12칸. 새로 고쳐도 고른 해를 그대로 쓴다
let trendSeq = 0;
async function loadTrend() {
  const seq = ++trendSeq;
  try {
    const r = await api('GET', `/api/monthly?year=${L.year || nowKst().y}`);
    if (seq !== trendSeq) return;
    L.monthly = r;
    renderTrend();
  } catch (e) {
    if (seq !== trendSeq) return;
    $('trend').replaceChildren(h('p', { class: 'empty-line' }, `월별 실적을 불러오지 못했습니다. ${errText(e)}`));
  }
}
function showLBanner(text, retry) {
  const b = $('banner');
  b.replaceChildren(h('span', null, text), h('button', { type: 'button', class: 'l-btn', onclick: retry }, '다시 불러오기'));
  b.hidden = false;
}
function hideLBanner() { $('banner').hidden = true; }

/* ---------- 첫 화면 ---------- */
function renderHero(first) {
  const t = L.data.totals || {};
  const groups = L.data.groups || [];
  const e = effortOf([t]);
  const [y, mo] = String(L.data.month || '').split('-');
  if (mo) $('hero-when').textContent = `${+mo}월`;
  $('hero-pct-sr').textContent = e.pct == null ? ': 계산 불가' : ` ${pctText(e.pct)}`;
  $('foot-note').textContent = y ? `${y}년 ${+mo}월 기준, 분임조 ${nf.format(groups.length)}곳` : '';
  renderReadout(t, e, groups);

  const changed = drawWafer(groups, t);
  L.target = e.pct;
  const play = first && !L.introDone && !lmotion.matches && !document.hidden && e.pct != null;
  if (play) intro();
  else if (!L.introRunning) { if (changed || first) exposeAll(); stamp(markText(e.pct)); }
}
function renderReadout(t, e, groups) {
  const row = (label, value, cls) => h('div', { class: cls || null }, h('dt', null, label), h('dd', null, value));
  if (e.pct == null) {
    $('readout').replaceChildren(row('자동화율', '계산 불가', null),
      row('', groups.length ? '소분류에 월 예상 건수와 건당 소요 시간을 넣으면 계산됩니다.' : '등록된 분임조 없음.', 'wide'));
    return;
  }
  $('readout').replaceChildren(
    row('자동화 공수, 월', fmtMin(e.auto)),
    row('수작업 공수, 월', fmtMin(e.manual)),
    row('이번 달 절감', fmtMin(t.month_saved_minutes)),
    row('운영 중 자동화 업무', `${nf.format(t.live_minors || 0)}개`),
    row('', `총 업무 공수 월 ${fmtMin(e.total)}, 분임조 ${nf.format(groups.length)}곳`, 'wide'));
}

/* ---------- 웨이퍼 ---------- */
const WC = 300, WR = 284;
function waferCells(slots) {
  // 원 안에 온전히 들어가는 칩이 slots개 이상 나오는 가장 성긴 격자. i = 열, j = 행
  for (let n = 8; n < 120; n++) {
    const pitch = (2 * WR) / n, gap = Math.max(1.2, pitch * 0.12), cells = [];
    for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
      const x = WC - WR + i * pitch, y = WC - WR + j * pitch;
      const far = Math.max(Math.hypot(x - WC, y - WC), Math.hypot(x + pitch - WC, y - WC), Math.hypot(x - WC, y + pitch - WC), Math.hypot(x + pitch - WC, y + pitch - WC));
      if (far > WR - 4) continue;
      if (y + pitch > WC + WR - 22) continue; // 아래 노치 자리
      const cx = x + pitch / 2, cy = y + pitch / 2;
      cells.push({ i, j, x: x + gap / 2, y: y + gap / 2, w: pitch - gap, cx, cy, r: Math.hypot(cx - WC, cy - WC), a: (Math.atan2(cx - WC, -(cy - WC)) + 2 * Math.PI) % (2 * Math.PI) });
    }
    if (cells.length >= slots) return { cells, pitch, n };
  }
  return { cells: [], pitch: 0, n: 0 };
}
function drawWafer(groups, t) {
  // 칩을 분임조마다 업무 공수 비율대로 부채꼴로 나눠 주고, 그 부채꼴 안에서 자동화한 비율만큼 안쪽 칩부터 불을 켠다
  const real = groups.filter((g) => g.minors > 0);
  const useEffort = real.some((g) => g.effort_total_minutes > 0);
  const weight = (g) => (useEffort ? g.effort_total_minutes || 0 : g.minors);
  const lit = (g) => (useEffort ? (g.effort_total_minutes ? (g.effort_auto_minutes || 0) / g.effort_total_minutes : 0) : g.live_minors / g.minors);
  const parts = real.filter((g) => weight(g) > 0);
  const sumW = parts.reduce((a, g) => a + weight(g), 0);
  const sig = `${useEffort}|` + parts.map((g) => `${g.code}:${weight(g)}:${lit(g).toFixed(3)}`).join('|');
  if (L.wafer && L.wafer.sig === sig) return false;
  const { cells, pitch, n } = waferCells(DIE_SLOTS);
  const ring = cells.slice().sort((a, b) => a.a - b.a);
  const dies = [], byGroup = new Map(), labels = [], bounds = [];
  let k = 0, acc = 0;
  parts.forEach((g, gi) => {
    acc += weight(g);
    const end = gi === parts.length - 1 ? ring.length : Math.round((ring.length * acc) / sumW);
    const mine = ring.slice(k, end).sort((a, b) => a.r - b.r);
    if (end < ring.length && end > 0) bounds.push((ring[end - 1].a + ring[end].a) / 2);
    k = end;
    const on = Math.round(mine.length * Math.min(1, lit(g)));
    const idx = [];
    mine.forEach((c, i) => { idx.push(dies.length); dies.push({ ...c, state: i < on ? 'live' : 'idle', odd: gi % 2 === 1, group: g }); });
    byGroup.set(g.code, idx);
    if (mine.length) {
      const sx = mine.reduce((a, c) => a + Math.sin(c.a), 0), cy = mine.reduce((a, c) => a + Math.cos(c.a), 0);
      labels.push({ g, a: Math.atan2(sx, cy) });
    }
  });
  for (const c of ring.slice(k)) dies.push({ ...c, state: 'edge', group: null });
  const total = real.reduce((a, g) => a + g.minors, 0);
  const perDie = useEffort && dies.length ? (t.effort_total_minutes || sumW) / dies.length : 0;
  const svg = $('wafer');
  const showLabels = real.length > 1 && real.length <= STACK_MAX;
  const discD = `M ${WC - 26} ${WC + WR - 1.2} A ${WR} ${WR} 0 1 1 ${WC + 26} ${WC + WR - 1.2} L ${WC + 9} ${WC + WR - 14} L ${WC - 9} ${WC + WR - 14} Z`;
  const kids = [s('desc', { id: 'wafer-desc' }, $('wafer-desc').textContent)];
  kids.push(s('defs', null, s('clipPath', { id: 'disc-clip' }, s('path', { d: discD }))));
  kids.push(s('path', { class: 'disc', d: discD }));
  const g = s('g', { class: 'dies' });
  for (const d of dies) {
    d.el = s('rect', { x: d.x.toFixed(1), y: d.y.toFixed(1), width: d.w.toFixed(1), height: d.w.toFixed(1), class: `die ${d.state}${d.odd ? ' odd' : ''}` },
      d.group ? s('title', null, `${d.group.name}: ${d.state === 'live' ? '자동화 공수' : '수작업 공수'}`) : null);
    g.append(d.el);
  }
  kids.push(g);
  // 분임조 사이 경계: 스크라이브 선처럼 칩을 가른다. 분임조가 많을수록 가늘게, 숫자가 찍히는 가운데는 비운다
  const sw = Math.max(1.5, 5 - parts.length * 0.25).toFixed(1), r0 = WR * 0.6;
  if (parts.length > 1) for (const a of [0, ...bounds]) kids.push(s('line', { class: 'street', 'stroke-width': sw, x1: (WC + Math.sin(a) * r0).toFixed(1), y1: (WC - Math.cos(a) * r0).toFixed(1), x2: (WC + Math.sin(a) * WR).toFixed(1), y2: (WC - Math.cos(a) * WR).toFixed(1), 'clip-path': 'url(#disc-clip)' }));
  kids.push(s('g', { id: 'marks', 'aria-hidden': 'true' }));
  kids.push(s('g', { id: 'shots', 'clip-path': 'url(#disc-clip)' }));
  if (showLabels) for (const { g: gr, a } of labels) {
    const lx = WC + Math.sin(a) * (WR + 16), ly = WC - Math.cos(a) * (WR + 16);
    const anchor = Math.abs(Math.sin(a)) < 0.25 ? 'middle' : Math.sin(a) > 0 ? 'start' : 'end';
    kids.push(s('text', { class: 'w-label', x: lx.toFixed(1), y: (ly + (Math.cos(a) < -0.5 ? 14 : Math.cos(a) > 0.5 ? -4 : 6)).toFixed(1), 'text-anchor': anchor }, gr.name));
  }
  kids.push(s('g', { id: 'pings' }));
  svg.replaceChildren(...kids);
  const grid = new Map(dies.map((d, i) => [`${d.i},${d.j}`, i]));
  L.wafer = { sig, dies, byGroup, grid, n, pitch };
  L.shown = undefined;
  $('wafer-count').textContent = !total ? '정의된 업무 없음' : perDie ? '' : `업무 ${nf.format(total)}개 중 운영 ${nf.format(t.live_minors || 0)}개`;
  for (const d of dies) d.el.classList.add('unexp');
  return true;
}
function exposeAll() { if (L.wafer) for (const d of L.wafer.dies) d.el.classList.remove('unexp'); }

// 숫자를 칩 위에 찍는다: 글자 점이 걸린 칩마다 가운데에 작은 사각 점. 칩 상태와 대비되는 색으로
function stamp(text) {
  const w = L.wafer;
  if (!w || text === L.shown) return;
  L.shown = text;
  const { pts, w: tw } = dots(text);
  const c0 = Math.round((w.n - tw) / 2), r0 = Math.round((w.n - 7) / 2) - 1;
  const kids = [], on = new Set(pts.map(([x, y]) => `${x},${y}`));
  for (const [x, y] of pts) {
    const di = w.grid.get(`${c0 + x},${r0 + y}`);
    if (di == null) continue;
    const d = w.dies[di], g = w.pitch - d.w;
    // 이웃한 점과는 칩 사이 틈까지 메워 획이 이어지게 한다(멀리서도 숫자로 읽히게)
    const right = on.has(`${x + 1},${y}`) ? g : 0, down = on.has(`${x},${y + 1}`) ? g : 0;
    kids.push(s('rect', { class: `mk${d.state === 'live' ? ' on-live' : ''}`, x: d.x.toFixed(1), y: d.y.toFixed(1), width: (d.w + right).toFixed(1), height: (d.w + down).toFixed(1) }));
  }
  $('marks').replaceChildren(...kids);
}

// 등장 장면: 노광기가 칩 3×3 샷을 지그재그로 찍어 나간다. 샷마다 노란 섬광, 그 자리 칩에 불이 들어오고,
// 같은 진행도로 칩 위 숫자가 0부터 오른다. 그동안에도 아래 목록은 누를 수 있다
function intro() {
  const w = L.wafer;
  L.introRunning = true;
  const shots = [];
  const rows = Math.ceil(w.n / SHOT_SPAN);
  for (let sj = 0; sj < rows; sj++) {
    const cols = [...Array(rows).keys()];
    if (sj % 2) cols.reverse();
    for (const si of cols) {
      const members = [];
      for (let a = 0; a < SHOT_SPAN; a++) for (let b = 0; b < SHOT_SPAN; b++) {
        const di = w.grid.get(`${si * SHOT_SPAN + a},${sj * SHOT_SPAN + b}`);
        if (di != null) members.push(di);
      }
      if (members.length) shots.push({ si, sj, members });
    }
  }
  const step = SHOTS_MS / shots.length;
  const box = $('shots');
  const x0 = WC - WR, size = w.pitch * SHOT_SPAN;
  let next = 0;
  const t0 = performance.now();
  const finish = () => {
    exposeAll(); stamp(markText(L.target));
    L.introRunning = false; L.introDone = true;
    document.removeEventListener('visibilitychange', onHide);
  };
  const onHide = () => { if (document.hidden && L.introRunning) { box.replaceChildren(); next = shots.length; finish(); } };
  document.addEventListener('visibilitychange', onHide);
  const tick = (now) => {
    if (!L.introRunning) return;
    const el = now - t0;
    while (next < shots.length && next * step <= el) {
      const sh = shots[next++];
      for (const di of sh.members) w.dies[di].el.classList.remove('unexp');
      const r = s('rect', { class: 'shot', x: (x0 + sh.si * size).toFixed(1), y: (x0 + sh.sj * size).toFixed(1), width: size.toFixed(1), height: size.toFixed(1) });
      box.append(r);
      const a = r.animate([{ opacity: 0.95 }, { opacity: 0 }], { duration: SHOT_FLASH_MS, easing: 'ease-out' });
      a.onfinish = () => r.remove();
    }
    const k = Math.min(1, el / SHOTS_MS);
    const p = L.target ?? 0;
    stamp(k >= 1 ? markText(p) : `${Math.round(p * 100 * (1 - (1 - k) ** 2))}%`);
    if (next < shots.length || k < 1) requestAnimationFrame(tick);
    else finish();
  };
  requestAnimationFrame(tick);
}

// 이벤트가 오면 그 분임조 칩에서 고리가 한 번 퍼진다
function ping(code) {
  if (!L.wafer || lmotion.matches || document.hidden || L.pings >= 12) return;
  const idx = L.wafer.byGroup.get(code);
  if (!idx || !idx.length) return;
  const live = idx.filter((i) => L.wafer.dies[i].state === 'live');
  const pool = live.length ? live : idx;
  const d = L.wafer.dies[pool[Math.floor(Math.random() * pool.length)]];
  const r0 = d.w / 2;
  const c = s('circle', { class: 'ping', cx: d.cx.toFixed(1), cy: d.cy.toFixed(1), r: r0.toFixed(1) });
  $('pings').append(c);
  L.pings++;
  const a = c.animate([{ r: `${r0}px`, opacity: 1 }, { r: `${r0 * 4.5}px`, opacity: 0 }], { duration: 1100, easing: 'ease-out' });
  const done = () => { c.remove(); L.pings--; };
  a.onfinish = done; a.oncancel = done;
}

/* ---------- 분임조 목록 ---------- */
// 머리표용 작은 웨이퍼: 칩 자리는 한 번만 계산해 둔다
const CHIP_CELLS = (() => {
  const out = [], n = 7, R = 27, pitch = (2 * R) / n;
  for (let i = 0; i < n; i++) for (let j = 0; j < n; j++) {
    const x = 30 - R + i * pitch, y = 30 - R + j * pitch;
    if ([[x, y], [x + pitch, y], [x, y + pitch], [x + pitch, y + pitch]].every(([px, py]) => Math.hypot(px - 30, py - 30) <= R + 1.5)) out.push({ x, y, w: pitch, r: Math.hypot(x + pitch / 2 - 30, y + pitch / 2 - 30) });
  }
  return out.sort((a, b) => a.r - b.r);
})();
function chip(p) {
  const on = p == null ? 0 : Math.round(CHIP_CELLS.length * p);
  return s('svg', { class: 'g-chip', viewBox: '0 0 60 60', 'aria-hidden': 'true' },
    s('circle', { class: 'disc', cx: 30, cy: 30, r: 30 }),
    ...CHIP_CELLS.map((c, i) => s('rect', { class: i < on ? 'live' : null, x: (c.x + 0.7).toFixed(2), y: (c.y + 0.7).toFixed(2), width: (c.w - 1.4).toFixed(2), height: (c.w - 1.4).toFixed(2) })));
}
function renderGroups() {
  const groups = L.data.groups || [];
  const list = $('g-list');
  $('finder').hidden = groups.length < FIND_FROM;
  $('groups-count').textContent = groups.length ? `${nf.format(groups.length)}곳` : '';
  if (!groups.length) {
    list.replaceChildren(h('li', { class: 'g-none' }, '등록된 분임조 없음. 분임조는 관리 API ', h('code', null, 'POST /api/groups'), '(code, name)로 등록합니다. 형식은 README에 있습니다.'));
    return;
  }
  const q = L.find.trim().toLowerCase();
  const shown = q ? groups.filter((g) => `${g.name} ${g.code}`.toLowerCase().includes(q)) : groups;
  $('find-count').textContent = q ? `${nf.format(groups.length)}곳 중 ${nf.format(shown.length)}곳` : '';
  if (!shown.length) { list.replaceChildren(h('li', { class: 'g-none' }, `"${L.find.trim()}"와 맞는 분임조 없음`)); return; }
  swapKeepFocus(list, shown.map(groupRow));
}
function groupRow(g) {
  const href = `C:/Program Files/Git/ax-dashboard-demo/g/${encodeURIComponent(g.code)}`;
  if (!g.minors) {
    return h('li', null, h('a', { class: 'g-row is-empty', href, dataset: { focusKey: `g-${g.code}` } },
      chip(null), h('span', { class: 'g-name' }, g.name), h('span', { class: 'g-pct' }, '업무 미정의'),
      h('span', { class: 'g-desc' }, '업무 지도를 열어 대분류부터 추가')));
  }
  const e = effortOf([g]);
  const heard = g.last_event_at ? `마지막 수신 ${fmtRel(g.last_event_at)}` : '수신 기록 없음';
  return h('li', null, h('a', { class: 'g-row', href, dataset: { focusKey: `g-${g.code}` }, 'aria-label': `${g.name}, 자동화 ${pctText(e.pct)}` },
    chip(e.pct),
    h('span', { class: 'g-name' }, g.name),
    h('span', { class: 'g-pct' }, pctText(e.pct)),
    h('span', { class: 'g-desc' },
      e.pct == null ? '공수 미입력' : ['월 ', h('b', null, fmtMin(e.total)), ' 중 ', h('b', null, fmtMin(e.manual)), ' 수작업, 이번 달 ', h('b', null, fmtMin(g.month_saved_minutes)), ' 절감'],
      h('br'), `자동화 업무 ${nf.format(g.live_minors)}/${nf.format(g.minors)}개 운영, ${heard}`)));
}

/* ---------- 월별 절감 시간: 그 해 1~12월, 칩을 쌓은 막대. 칩 1개 = 일정한 시간 ---------- */
function niceUnit(raw) {
  const p = 10 ** Math.floor(Math.log10(Math.max(raw, 1e-9)));
  const f = raw / p;
  return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * p;
}
function renderTrend() {
  const box = $('trend');
  const months = (L.monthly && L.monthly.months) || [];
  if (L.monthly) swapYearNav($('trend-yr'), yearNav(L.monthly, (y) => { L.year = y; loadTrend(); }, 'trend-yr'));
  if (!months.length) { box.replaceChildren(h('p', { class: 'empty-line' }, '월별 실적 없음')); $('trend-legend').replaceChildren(); return; }
  const nowMonth = nowKst().ym;
  const order = [];
  for (const m of months) for (const g of m.majors || []) if (!order.some((x) => x.id === g.id)) order.push({ id: g.id, name: g.name });
  const stack = order.length > 1 && order.length <= STACK_MAX;
  const W = Math.max(320, Math.round(box.clientWidth || 900)), H = 320, padB = 36, padT = 34;
  const slot = W / months.length;
  const maxH = Math.max(0, ...months.map((m) => (m.saved_minutes || 0) / 60));
  const across = Math.max(1, Math.min(3, Math.floor((slot * 0.7) / 22)));  // 한 달 막대의 칩 폭(개)
  const unit = maxH > 0 ? niceUnit(maxH / (across * 9)) : 1;            // 칩 1개 = unit시간
  const rows = Math.max(1, Math.ceil(Math.ceil(maxH / unit) / across));
  // 칩 크기는 칸 폭으로 정한다(기록이 한두 달뿐이어도 칩이 바닥에 깨알처럼 붙지 않게, 행 수로 키우지 않음)
  const d = Math.min((H - padT - padB) / Math.max(rows, 6), (slot * 0.7) / across);
  const gap = Math.max(2, d * 0.14);
  const kids = [];
  months.forEach((m, mi) => {
    const start = kids.length;
    const hrs = (m.saved_minutes || 0) / 60;
    const count = hrs > 0 ? Math.max(1, Math.round(hrs / unit)) : 0;
    const cx = slot * (mi + 0.5), x0 = cx - (across * d) / 2, base = H - padB;
    // 분임조별 누적 경계(시간)
    const bands = [];
    if (stack) { let a = 0; for (const [gi, gr] of order.entries()) { const v = (((m.majors || []).find((z) => z.id === gr.id) || {}).saved_minutes || 0) / 60; if (v) bands.push({ to: a + v, gi, gr }); a += v; } }
    for (let k = 0; k < count; k++) {
      const col = k % across, row = Math.floor(k / across);
      const mid = (k + 0.5) * unit * (hrs / (count * unit));
      const band = bands.find((b) => mid <= b.to) || bands[bands.length - 1];
      kids.push(s('rect', { class: 't-die', x: (x0 + col * d + gap / 2).toFixed(1), y: (base - (row + 1) * d + gap / 2).toFixed(1), width: (d - gap).toFixed(1), height: (d - gap).toFixed(1),
        style: band ? `fill:var(--s${(band.gi % 8) + 1})` : null }, s('title', null, `${+String(m.month).split('-')[1]}월 ${fmtMin(m.saved_minutes)}${band ? `, ${band.gr.name}` : ''}`)));
    }
    const topY = base - Math.ceil(count / across) * d;
    const mo = +String(m.month).split('-')[1];
    const future = m.month > nowMonth;
    // 바닥 자리: 아직 오지 않은 달은 점선 칩, 지난 0인 달은 꺼진 칩 하나(빈 달도 자리가 보이게)
    if (!count) kids.push(s('rect', { class: future ? 't-fut' : 't-off', x: (cx - d / 2 + gap / 2).toFixed(1), y: (base - d + gap / 2).toFixed(1), width: (d - gap).toFixed(1), height: (d - gap).toFixed(1) },
      s('title', null, future ? `${mo}월: 아직 오지 않은 달` : `${mo}월: 0분`)));
    if (count && slot >= 64) kids.push(s('text', { class: 't-val', x: cx.toFixed(1), y: (topY - 10).toFixed(1), 'text-anchor': 'middle' }, fmtMin(m.saved_minutes)));
    // 칩 사이 틈에서도 그 달 값이 뜨게 칩 뒤에 투명한 칸을 깐다
    if (count) kids.splice(start, 0, s('rect', { class: 't-hit', x: (cx - slot / 2).toFixed(1), y: padT, width: slot.toFixed(1), height: base - padT }, s('title', null, `${mo}월 ${fmtMin(m.saved_minutes)}`)));
    kids.push(s('text', { class: `t-mo${future ? ' fut' : m.month === nowMonth ? ' now' : ''}`, x: cx.toFixed(1), y: H - 10, 'text-anchor': 'middle' }, monthText(mo, slot)));
  });
  box.replaceChildren(s('svg', { viewBox: `0 0 ${W} ${H}`, width: W, height: H, role: 'img', 'aria-label': `${L.monthly.year}년 월별 절감 시간: ${months.filter((m) => m.month <= nowMonth).map((m) => `${+String(m.month).split('-')[1]}월 ${fmtMin(m.saved_minutes)}`).join(', ') || '아직 없음'}` }, ...kids));
  $('trend-legend').replaceChildren(...(stack ? order.map((gr, gi) => h('li', null, h('i', { style: `background:var(--s${(gi % 8) + 1})`, 'aria-hidden': 'true' }), gr.name)) : []));
}

/* ---------- 맺음 띠: 서비스 이름(APP_NAME)을 칩으로 찍은 한 줄 ---------- */
function drawFootMark() {
  const COLS = 48, P = 10, D = 8.4;
  // 점 글자가 없는 글자가 있거나 띠보다 길면 "AX"만 찍는다
  const name = APP_NAME.toUpperCase();
  const text = [...name].every((c) => GLYPH[c]) && dots(name).w <= COLS ? name : 'AX';
  const on = new Set(dots(text).pts.map(([x, y]) => `${x},${y}`));
  $('foot-mark').setAttribute('aria-label', text);
  const kids = [];
  for (let x = 0; x < COLS; x++) for (let y = 0; y < 7; y++) kids.push(s('rect', { class: on.has(`${x},${y}`) ? 'on' : null, x: x * P, y: y * P, width: D, height: D }));
  const svg = $('foot-mark');
  svg.setAttribute('viewBox', `0 0 ${COLS * P - (P - D)} ${7 * P - (P - D)}`);
  svg.replaceChildren(...kids);
}

/* ---------- 실시간 수신 ---------- */
function showTicker(ev) {
  $('ticker-text').replaceChildren(h('time', { datetime: ev.created_at }, fmtClock(ev.created_at)),
    h('b', null, ev.group_name || ''), ' ', ev.minor_name || ev.task || '', h('span', { class: 'n' }, `+${nf.format(ev.count || 1)}건`));
  const lamp = document.querySelector('.ticker .lamp');
  lamp.classList.remove('off');
  if (!lmotion.matches) lamp.animate([{ transform: 'scale(1.9)', opacity: 0.5 }, { transform: 'scale(1)', opacity: 1 }], { duration: 700, easing: 'ease-out' });
}
let refreshTimer = 0;
async function lpoll() {
  try {
    const r = await api('GET', `/api/events?after=${L.lastId}&limit=50`);
    if (Number.isInteger(r.last_id) && r.last_id < L.lastId) { L.lastId = r.last_id; return; } // 서버 DB가 초기화됨
    const all = (r.events || []).filter((e) => e.id > L.lastId);
    L.lastId = Math.max(L.lastId, r.last_id || 0, ...all.map((e) => e.id));
    const fresh = all.filter((e) => !e.test); // 시험 전송은 첫 화면에 내보내지 않는다
    if (fresh.length) {
      showTicker(fresh[fresh.length - 1]);
      fresh.slice(-12).forEach((ev, i) => setTimeout(() => ping(ev.group_code), i * 160));
      clearTimeout(refreshTimer);
      refreshTimer = setTimeout(() => { loadGroups(false); loadTrend(); }, 1200);
    }
  } catch { /* 다음 차례에 다시 */ } finally {
    setTimeout(lpoll, L_POLL_MS);
  }
}
async function startLEvents() {
  try {
    const r = await api('GET', '/api/events');
    const all = (r.events || []).slice().sort((a, b) => a.id - b.id);
    L.lastId = Math.max(r.last_id || 0, ...all.map((e) => e.id), 0);
    const evs = all.filter((e) => !e.test);
    if (evs.length) showTicker(evs[evs.length - 1]);
    else { $('ticker-text').textContent = '수신 기록 없음'; document.querySelector('.ticker .lamp').classList.add('off'); }
  } catch {
    setTimeout(startLEvents, L_POLL_MS);
    return;
  }
  setTimeout(lpoll, L_POLL_MS);
}

/* ---------- 시작 ---------- */
setupThemePicker();
$('app-name').textContent = APP_NAME;
document.title = `${APP_NAME} 자동화 현황`;
drawFootMark();
$('find').addEventListener('input', (e) => { L.find = e.target.value; renderGroups(); });
let trendW = 0;
new ResizeObserver(([en]) => { const w = Math.round(en.contentRect.width); if (w !== trendW) { trendW = w; if (L.monthly) renderTrend(); } }).observe($('trend'));
setInterval(() => { if (!document.hidden) loadGroups(false); }, 60000); // 마지막 수신 "n분 전"과 합계를 가끔 맞춘다
loadGroups(true);
startLEvents();
