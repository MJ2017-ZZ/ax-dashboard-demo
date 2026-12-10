'use strict';
// AX 업무 지도. 외부 주소를 부르지 않는다. 서버 문자열은 textContent로만 넣는다.

const POLL_MS = 4000;
const TREE_REFRESH_MS = 60000;
const reduceMotion = matchMedia('(prefers-reduced-motion: reduce)');
const wideMQ = matchMedia('(min-width: 2560px)'); // 이 폭부터 보고서가 지도와 레일 사이 빈자리에 붙어 있다(style.css와 같은 값)
// 주소 /g/<분임조 코드>의 코드. 모든 조회에 group=<코드>를 붙인다
const GROUP = (() => { try { return decodeURIComponent((/^\/g\/([^/]+)\/?$/.exec(location.pathname.slice(38)) || [])[1] || ''); } catch { return ''; } })();
const GQ = `group=${encodeURIComponent(GROUP)}`;
const COLLAPSED_KEY = `ax-collapsed:${GROUP}`; // 접힘 상태는 분임조마다 따로
function readCollapsed() {
  try { const v = JSON.parse(store.get(COLLAPSED_KEY) || '[]'); return new Set(Array.isArray(v) ? v.filter(Number.isInteger) : []); } catch { return new Set(); }
}

const state = {
  tree: null,
  monthly: null,
  events: [],          // 오래된 → 최신
  lastId: 0,
  idx: { majors: new Map(), mids: new Map(), minors: new Map() },
  collapsed: readCollapsed(),
  panel: null,         // 오른쪽 관리 패널(추가·수정·삭제·API 키) { view, ... }
  report: null,        // 보고서 대상 { level, id }. null이면 넓은 화면은 전체 보고서, 좁은 화면은 닫힘
  reportData: null,
  pollFails: 0,
  missing: false,     // 없는 분임조 코드면 true
  lastTreeAt: 0,
};

// 상자 안의 자동화 비율: 글자 한 줄(막대 없이). 총 공수가 없으면 쓰지 않는다
function ratioMini(e) {
  if (e.pct == null) return null;
  return h('span', { class: 'ratio', title: `공수 기준 자동화 ${pctText(e.pct)} (월 ${fmtMin(e.auto)} / ${fmtMin(e.total)})` }, `자동화 ${pctText(e.pct)}`);
}
// 계산 기준 그림: 자동(채움) + 수작업(빈 칸) = 전체, 끝에 = %. 숫자는 머리와 같은 effortOf 값·pctText 반올림
function basisFig(e, withPct) {
  const p = e.pct == null ? 0 : e.pct * 100;
  return h('div', { class: 'bf', role: 'img', 'aria-label': `자동 ${fmtMin(e.auto)}, 수작업 ${fmtMin(e.manual)}, 자동 나누기 전체 = ${pctText(e.pct)}. 시간은 건수 곱하기 건당 소요 시간` },
    h('div', { class: 'bf-row' },
      h('div', { class: 'split' }, h('i', { class: 'auto', style: `width:${p.toFixed(2)}%` }), h('i', { class: 'manual', style: `width:${(100 - p).toFixed(2)}%` })),
      withPct ? h('b', { class: 'bf-pct' }, `= ${pctText(e.pct)}`) : null),
    h('div', { class: 'bf-labels' },
      h('span', { class: 'a' }, '자동 ', h('b', null, fmtMin(e.auto))),
      h('span', null, '수작업 ', h('b', null, fmtMin(e.manual)))),
    h('p', { class: 'bf-note' }, '시간 = 건수 × 건당 소요 시간'));
}
function effortBlock(e) {
  return [
    h('div', { class: 'eff-row' },
      h('p', { class: 'eff-big' }, h('span', null, pctText(e.pct)), h('small', null, '자동화')),
      h('p', { class: 'eff-manual' }, h('small', null, '수작업'), h('span', null, pctText(1 - e.pct)))),
    basisFig(e, false),
  ];
}
const EFFORT_EMPTY = '소분류에 건당 소요와 월 예상 건수를 넣으면 계산됩니다';

/* ---------- 데이터 ---------- */
function indexTree(tree) {
  const idx = { majors: new Map(), mids: new Map(), minors: new Map() };
  for (const ma of tree.majors || []) {
    idx.majors.set(ma.id, ma);
    for (const mi of ma.middles || []) {
      idx.mids.set(mi.id, { ...mi, major: ma });
      for (const mn of mi.minors || []) idx.minors.set(mn.id, { ...mn, mid: mi, major: ma });
    }
  }
  state.idx = idx;
}
let treeSeq = 0, treeApplied = 0;
async function loadTree() {
  const seq = ++treeSeq;
  const tree = await api('GET', `/api/tree?${GQ}`);
  if (seq < treeApplied) return; // 나중에 보낸 조회가 먼저 반영됐으면 이 옛 응답은 버린다
  treeApplied = seq;
  state.tree = tree;
  state.lastTreeAt = Date.now();
  showGroup(tree.group);
  indexTree(tree);
  hideBanner('tree');
  renderSummary();
  renderCandidates();
  renderMap();
  refreshPanel();
}
// 레일 월별: 고른 해(state.year, 없으면 올해)의 12칸. 폴링이 불러도 고른 해를 그대로 쓴다
let monthlySeq = 0;
async function loadMonthly() {
  const seq = ++monthlySeq;
  try {
    const r = await api('GET', `/api/monthly?year=${state.year || nowKst().y}&${GQ}`);
    if (seq !== monthlySeq) return; // 그사이 다른 해를 골랐다
    state.monthly = r;
    renderChart();
  } catch (e) {
    if (seq !== monthlySeq) return;
    $('chart').replaceChildren(h('p', { class: 'chart-empty' }, `월별 실적을 불러오지 못했습니다. ${errText(e)}`));
  }
}
async function loadAll() {
  try {
    await loadTree();
  } catch (e) {
    if (e.status === 404 || e.status === 422) { showMissing(); return; }
    showBanner('tree', '업무 목록을 불러오지 못했습니다.', errText(e), loadAll);
  }
  loadMonthly();
  syncReport(true);
}

/* ---------- 분임조 ---------- */
function showGroup(g) {
  if (!g || !g.name) return;
  $('group-name').textContent = g.name;
  document.title = `${g.name} 업무 지도 - ${APP_NAME}`;
}
// 없는 분임조 코드: 지도 대신 안내와 랜딩으로 가는 길만 남긴다
function showMissing() {
  if (state.missing) return;
  state.missing = true;
  document.title = `없는 분임조 - ${APP_NAME}`;
  document.body.className = 'is-missing';
  document.body.replaceChildren(h('main', { class: 'missing' },
    h('h1', null, '없는 분임조 코드'),
    h('p', null, GROUP ? `"${GROUP}"는 없는 코드입니다. 전체 분임조에서 고르세요.` : '주소에 분임조 코드가 없습니다. 전체 분임조에서 고르세요.'),
    h('a', { class: 'missing-home', href: 'C:/Program Files/Git/ax-dashboard-demo/' }, '전체 분임조 보기')));
}

/* ---------- 상단 요약: 머리 숫자는 공수 기준 자동화 비율 ---------- */
function renderSummary() {
  const t = state.tree.totals || {};
  const [y, mo] = String(state.tree.month || '').split('-');
  $('month-label').textContent = y ? `${y}년 ${+mo}월` : '';
  const e = effortOf([t]);
  // 머리 숫자: 공수 기준 자동화 %. 옆에 같은 크기 계열의 값들을 설비 상태판처럼 늘어놓는다(막대 없이)
  $('effort').replaceChildren(
    h('p', { class: 'eff-big' }, h('span', null, pctText(e.pct)), h('small', null, '자동화')),
    e.pct == null ? h('p', { class: 'eff-line' }, EFFORT_EMPTY)
      : h('details', { class: 'basis' }, h('summary', null, '계산 기준'), h('div', { class: 'basis-pop' }, basisFig(e, true))));
  const fig = (value, label, cls) => h('li', { class: cls || null }, h('b', null, value), h('span', null, label));
  $('facts').replaceChildren(...[
    e.pct == null ? null : fig(fmtMin(e.manual), `수작업, 월 ${fmtMin(e.total)} 중`),
    fig(fmtMin(t.month_saved_minutes), '이번 달 절감', 'gain'),
    fig(`${nf.format(t.live_minors || 0)}/${nf.format(t.minors || 0)}`, '운영 중 소분류'),
    t.potential_minutes ? fig(fmtMin(t.potential_minutes), '남은 후보, 월', 'cand') : null,
  ].filter(Boolean));
  renderWafer();
}

// 웨이퍼 맵: 소분류 하나가 다이 하나. 녹=운영중, 황=개발중, 빈 점선=미자동화.
function renderWafer() {
  const svg = $('wafer');
  const minors = [...state.idx.minors.values()];
  const n = minors.length;
  const R = 66, C = 70;
  let g = 2, cells = [];
  for (; g < 40; g++) {
    const sz = (2 * R) / g;
    cells = [];
    for (let i = 0; i < g; i++) for (let j = 0; j < g; j++) {
      const x = C - R + j * sz, y = C - R + i * sz;
      const inside = [[x, y], [x + sz, y], [x, y + sz], [x + sz, y + sz]].every(([px, py]) => (px - C) ** 2 + (py - C) ** 2 <= (R - 3) ** 2);
      if (inside) cells.push({ x, y, sz });
    }
    if (cells.length >= Math.max(n, 4)) break;
  }
  const kids = [s('desc', { id: 'wafer-desc' }, `소분류 ${n}개 중 운영중 ${minors.filter((m) => m.status === 'live').length}개, 개발중 ${minors.filter((m) => m.status === 'dev').length}개`)];
  // 노치가 있는 웨이퍼 외곽
  kids.push(s('path', { class: 'disc', d: `M${C - 5} ${C + R - 0.2} A${R} ${R} 0 1 1 ${C + 5} ${C + R - 0.2} L${C} ${C + R - 6} Z` }));
  cells.forEach((c, i) => {
    const m = minors[i];
    const r = s('rect', { class: `die ${m ? m.status : 'blank'}`, x: (c.x + 1).toFixed(2), y: (c.y + 1).toFixed(2), width: (c.sz - 2).toFixed(2), height: (c.sz - 2).toFixed(2), rx: 1 });
    if (m) r.append(s('title', null, `${m.name} (${STATUS_LABEL[m.status] || m.status})`));
    kids.push(r);
  });
  svg.replaceChildren(...kids);
}

// 자동화 후보: 아직 운영중이 아닌 소분류를 월 절감 가능 시간 순으로
function renderCandidates() {
  const list = [...state.idx.minors.values()].filter((m) => m.status !== 'live' && m.potential_minutes > 0)
    .sort((a, b) => b.potential_minutes - a.potential_minutes).slice(0, 6);
  const max = list.length ? list[0].potential_minutes : 1;
  $('cand-list').replaceChildren(...(list.length ? list.map((m) => h('li', null,
    h('button', { type: 'button', class: 'cand-row', dataset: { focusKey: `cand-${m.id}` }, onclick: () => openReport({ level: 'minor', id: m.id }) },
      h('span', { class: 'cand-name' }, m.name, h('span', null, `  ${m.mid.name}`)),
      h('b', null, fmtMin(m.potential_minutes)),
      h('span', { class: `cand-bar ${m.status}`, style: `--w:${((m.potential_minutes / max) * 100).toFixed(1)}%`, 'aria-hidden': 'true' })))) :
    [h('li', { class: 'feed-empty' }, '남은 후보 없음')]));
}

/* ---------- 업무 지도 ---------- */
const STATUS_LABEL = { live: '운영중', dev: '개발중', none: '미자동화' };
const LEVEL_LABEL = { all: '전체', major: '대분류', middle: '중분류', minor: '소분류' };

function serverState(mid) {
  if (mid.stale) return 'stale';
  if (mid.last_event_at) return 'ok';
  if (mid.server_name) return 'quiet';
  return 'none';
}
function serverText(mid) {
  const st = serverState(mid);
  if (st === 'stale') return mid.last_event_at ? `${fmtRel(mid.last_event_at)} 수신 후 조용함` : '기대 주기 안에 수신 없음';
  if (st === 'ok') return `${fmtRel(mid.last_event_at)} 수신`;
  if (st === 'quiet') return '아직 수신 없음';
  return '서버 없음';
}

function majorNode(ma) {
  const open = !state.collapsed.has(ma.id);
  const mids = ma.middles || [];
  const mins = mids.flatMap((m) => m.minors || []);
  const saved = mins.reduce((b, n) => b + (n.month_saved_minutes || 0), 0);
  const e = effortOf(mins);
  // 대분류 = 구역 명판: 짙은 판에 이름과 그 구역의 자동화 %를 크게
  return h('div', { class: 'major-wrap' },
    h('button', {
      type: 'button', class: 'node major', 'aria-haspopup': 'dialog',
      dataset: { focusKey: `major-${ma.id}`, major: ma.id },
      onclick: () => openReport({ level: 'major', id: ma.id }),
    },
      h('span', { class: 'name' }, ma.name),
      e.pct == null ? null : h('span', { class: 'big' }, pctText(e.pct), h('small', null, '자동화')),
      h('span', { class: 'sub' }, `중분류 ${mids.length}, 소분류 ${mins.length}`),
      saved ? h('span', { class: 'sub' }, `이번 달 ${fmtMin(saved)} 절감`) : null,
    ),
    h('button', {
      type: 'button', class: 'major-toggle', 'aria-expanded': String(open), 'aria-label': `${ma.name} ${open ? '접기' : '펼치기'}`,
      dataset: { focusKey: `toggle-${ma.id}` }, onclick: () => toggleMajor(ma.id),
    }, ICON.chev()),
    grip('major', ma.id, ma.name),
    h('button', {
      type: 'button', class: 'major-edit', 'aria-label': `${ma.name} 대분류 수정`,
      dataset: { focusKey: `majoredit-${ma.id}` }, onclick: () => openPanel({ view: 'major-form', id: ma.id }),
    }, ICON.pencil()),
  );
}
// 중분류 = 서버 한 대(설비): 신호등 타워가 달린 몸체. 연동은 소분류마다 한다
function midNode(mi) {
  const st = serverState(mi);
  return h('div', { class: 'node mid', dataset: { mid: mi.id, server: st } },
    h('span', { class: 'tower', 'aria-hidden': 'true' }, h('i', { class: 'y' }), h('i', { class: 'g' })),
    h('button', { type: 'button', class: 'mid-open', 'aria-haspopup': 'dialog', dataset: { focusKey: `mid-${mi.id}` }, onclick: () => openReport({ level: 'middle', id: mi.id }) },
      h('span', { class: 'name' }, mi.name),
      mi.server_name ? h('span', { class: 'server' }, mi.server_name) : null,
      h('span', { class: 'sig' }, serverText(mi)),
      ratioMini(effortOf(mi.minors || [])),
    ),
    grip('middle', mi.id, mi.name),
  );
}
// 소분류 = 그 서버가 처리하는 일 하나. 캐리어 한 판(.minors) 안의 슬롯 줄. 왼쪽 네모 램프가 상태
function minorNode(mn) {
  const live = mn.status === 'live';
  const meta = [h('span', { class: 'st' }, STATUS_LABEL[mn.status] || mn.status)];
  if (live || mn.month_count) meta.push('이번 달 ', h('span', { class: 'mc' }, nf.format(shownCount(mn.id))), '건');
  else if (mn.monthly_estimate) meta.push(`월 ${nf.format(mn.monthly_estimate)}건 예상`);
  meta.push(ratioMini(effortOf([mn])));
  let val, cap;
  if (live) { val = fmtMin(mn.month_saved_minutes); cap = '이번 달 절감'; }
  else if (mn.potential_minutes) { val = fmtMin(mn.potential_minutes); cap = '자동화 시 월 절감'; }
  else { val = '–'; cap = '예상치 없음'; }
  return h('button', {
    type: 'button', class: 'node minor', dataset: { focusKey: `minor-${mn.id}`, minor: mn.id, status: mn.status },
    'aria-haspopup': 'dialog', onclick: () => openReport({ level: 'minor', id: mn.id }),
  },
    h('span', { class: 'lamp', 'aria-hidden': 'true' }),
    h('span', { class: 'body' }, h('span', { class: 'name' }, mn.name), h('span', { class: 'meta' }, meta)),
    h('span', { class: 'val' }, h('b', null, val), h('small', null, cap)),
  );
}
// 소분류 줄 오른쪽 끝(트레이 위)의 연동하기. 아직 운영 전인 업무에서는 글자가 있는 눈에 띄는 버튼, 운영중이면 아이콘만
function connectBtn(mn) {
  const todo = mn.status !== 'live';
  return h('button', {
    type: 'button', class: `connect${todo ? ' todo' : ''}`, 'aria-label': `${mn.name} 연동하기`, title: todo ? null : '연동하기',
    dataset: { focusKey: `connect-${mn.id}` }, onclick: () => openPanel({ view: 'connect', id: mn.id }),
  }, ICON.plug(), todo ? h('span', null, '연동하기') : null);
}
function addBtn(label, key, onclick, cls = '') {
  return h('button', { type: 'button', class: `add ${cls}`, dataset: { focusKey: key }, onclick }, ICON.plus(), label);
}

function renderMap() {
  if (drag.on) { drag.dirty = true; return; } // 끄는 동안에는 다시 그리지 않고, 놓은 뒤 한 번 그린다
  const box = $('groups');
  const focusKey = document.activeElement && box.contains(document.activeElement) ? document.activeElement.dataset.focusKey : null;
  const majors = state.tree.majors || [];
  if (!majors.length) {
    box.replaceChildren(emptyState());
  } else {
    box.replaceChildren(
      ...majors.map((ma) => {
        const open = !state.collapsed.has(ma.id);
        const g = h('section', { class: `group${open ? '' : ' collapsed'}`, 'aria-label': ma.name, dataset: { group: ma.id, orderId: ma.id } }, majorNode(ma));
        if (!open) {
          const mins = (ma.middles || []).flatMap((m) => m.minors || []);
          const c = (st) => mins.filter((m) => m.status === st).length;
          g.append(h('p', { class: 'collapsed-note' }, `접힘: 운영중 ${c('live')}, 개발중 ${c('dev')}, 미자동화 ${c('none')}`));
          return g;
        }
        g.append(h('div', { class: 'mids' },
          (ma.middles || []).map((mi) => h('div', { class: 'mid-row', dataset: { orderId: mi.id } },
            midNode(mi),
            h('div', { class: 'minors' },
              (mi.minors || []).map((mn) => h('div', { class: 'slot', dataset: { orderId: mn.id } }, grip('minor', mn.id, mn.name), minorNode(mn), connectBtn(mn))),
              addBtn('소분류 추가', `addminor-${mi.id}`, () => openPanel({ view: 'minor-form', mid: mi.id }), (mi.minors || []).length ? '' : 'next'),
            ),
          )),
          addBtn('중분류 추가', `addmid-${ma.id}`, () => openPanel({ view: 'mid-form', major: ma.id })),
        ));
        return g;
      }),
      h('div', { class: 'group' }, addBtn('대분류 추가', 'addmajor', () => openPanel({ view: 'major-form' }), 'add-major')),
    );
  }
  markSelected();
  if (focusKey) {
    const el = box.querySelector(`[data-focus-key="${CSS.escape(focusKey)}"]`);
    if (el) el.focus({ preventScroll: true });
  }
  drawWires(); // rAF는 숨은 탭에서 멈추므로 바로 그린다(레이아웃은 getBoundingClientRect가 강제)
}

function emptyState() {
  const input = h('input', { id: 'first-major', required: true, maxlength: 100, placeholder: '예: Shift', autocomplete: 'off' });
  const err = h('p', { class: 'form-err', role: 'alert' });
  const form = h('form', {
    class: 'edit-only',
    onsubmit: async (ev) => {
      ev.preventDefault();
      const name = input.value.trim();
      if (!name) { err.textContent = '대분류 이름을 넣으세요.'; input.focus(); return; }
      try { await api('POST', '/api/majors', { group_id: state.tree.group.id, name }); } catch (e) { err.textContent = errText(e); return; }
      await refreshAfterChange('대분류 추가 완료.');
      syncReport(true);
      const btn = document.querySelector('[data-focus-key^="addmid-"]');
      if (btn) btn.focus();
    },
  },
    h('label', { for: 'first-major' }, '대분류 이름 (예: Shift, PM)'), input, err,
    h('button', { type: 'submit', class: 'btn primary' }, '대분류 추가'),
  );
  // 업무가 하나도 없는 분임조: 할 일 세 가지를 순서대로 한 줄에 보인다. 첫 단계만 지금 할 수 있다
  return h('ol', { class: 'empty', 'aria-label': '업무 지도 시작 순서' },
    h('li', { class: 'empty-step now' }, h('h2', null, h('span', { class: 'n', 'aria-hidden': 'true' }, '1'), '대분류 추가'),
      h('button', { type: 'button', class: 'btn primary view-only', onclick: () => requestEditing(() => $('first-major').focus()) }, '대분류 추가'), form),
    h('li', { class: 'empty-step' }, h('h2', null, h('span', { class: 'n', 'aria-hidden': 'true' }, '2'), '중분류 추가'),
      h('p', null, '서버 한 대 = 중분류 하나')),
    h('li', { class: 'empty-step' }, h('h2', null, h('span', { class: 'n', 'aria-hidden': 'true' }, '3'), '소분류 추가'),
      h('p', null, '업무 하나 = 소분류 하나')));
}

function toggleMajor(id) {
  if (state.collapsed.has(id)) state.collapsed.delete(id); else state.collapsed.add(id);
  store.set(COLLAPSED_KEY, JSON.stringify([...state.collapsed]));
  renderMap();
}

/* ---------- 순서 바꾸기: 손잡이를 끌거나 위·아래 화살표로, 같은 부모 안에서만. 규격은 README의 PUT /api/order ---------- */
const ORDER_ITEM = { major: '.group[data-group]', middle: '.mid-row', minor: '.slot' };
const drag = { on: false, dirty: false };
function grip(level, id, name) {
  return h('button', {
    type: 'button', class: `grip grip-${level}`, 'aria-label': `${name} 순서 옮기기`, 'aria-keyshortcuts': 'ArrowUp ArrowDown',
    dataset: { focusKey: `grip-${level}-${id}` },
    onpointerdown: (e) => dragStart(e, level, id, name),
    onkeydown: (e) => {
      const d = e.key === 'ArrowUp' ? -1 : e.key === 'ArrowDown' ? 1 : 0;
      if (!d) return;
      e.preventDefault();
      const ids = (orderList(level, id) || []).map((x) => x.id), i = ids.indexOf(id);
      if (i < 0 || i + d < 0 || i + d >= ids.length) return;
      ids.splice(i, 1); ids.splice(i + d, 0, id);
      saveOrder(level, id, name, ids);
    },
  }, ICON.grip());
}
// 그 항목이 들어 있는 형제 배열(트리 안의 실제 배열)
function orderList(level, id) {
  const majors = state.tree.majors || [];
  if (level === 'major') return majors;
  for (const ma of majors) {
    if (level === 'middle' && (ma.middles || []).some((m) => m.id === id)) return ma.middles;
    if (level === 'minor') for (const mi of ma.middles || []) if ((mi.minors || []).some((m) => m.id === id)) return mi.minors;
  }
  return null;
}
function orderMsg(text, bad) {
  const el = $('order-msg');
  clearTimeout(orderMsg.t);
  el.textContent = text;
  el.classList.toggle('sr', !bad);
  el.classList.toggle('order-err', !!bad);
  if (bad) orderMsg.t = setTimeout(() => { el.classList.add('sr'); el.classList.remove('order-err'); }, 8000);
}
// 화면 순서를 먼저 바꾸고 서버에 보낸다. 실패하면 되돌리고 서버 문장을 보인다
async function saveOrder(level, id, name, ids) {
  const arr = orderList(level, id);
  if (!arr || ids.every((x, k) => arr[k] && arr[k].id === x)) { renderMap(); return; }
  const before = arr.slice();
  arr.sort((a, b) => ids.indexOf(a.id) - ids.indexOf(b.id));
  renderMap();
  orderMsg(`${name}: ${ids.indexOf(id) + 1}번째로 옮김`);
  try {
    await api('PUT', '/api/order', { level, ids });
  } catch (e) {
    arr.splice(0, arr.length, ...before);
    renderMap();
    orderMsg(`순서를 바꾸지 못했습니다. ${errText(e)}`, true);
    return;
  }
  loadTree().catch(() => { /* 다음 조회 때 다시 */ });
}
// pointer 이벤트로 직접 끈다(HTML5 끌어 놓기는 터치에서 안 된다). 5px 안쪽 움직임은 끌기가 아니다
function dragStart(e, level, id, name) {
  if (e.button !== 0 || drag.on) return;
  const g = e.currentTarget, item = g.closest(ORDER_ITEM[level]), box = item && item.parentElement;
  if (!box) return;
  e.preventDefault();
  g.focus({ preventScroll: true });
  g.setPointerCapture(e.pointerId);
  const map = $('map'), mark = h('div', { class: 'drop-mark', 'aria-hidden': 'true' });
  const sibs = () => [...box.children].filter((c) => c !== item && c.matches(ORDER_ITEM[level]));
  const gap = parseFloat(getComputedStyle(box).rowGap) || 0;
  const y0 = e.clientY, ac = new AbortController();
  let started = false, at = -1, out = false;
  const move = (ev) => {
    const dy = ev.clientY - y0;
    if (!started) {
      if (Math.abs(dy) < 5) return;
      started = true; drag.on = true;
      item.classList.add('is-dragging'); box.classList.add('drop-zone'); map.classList.add('dragging'); map.append(mark);
    }
    item.style.transform = `translateY(${dy}px)`;
    const zr = box.getBoundingClientRect();
    out = ev.clientX < zr.left - 60 || ev.clientX > zr.right + 60 || ev.clientY < zr.top - 40 || ev.clientY > zr.bottom + 40;
    item.classList.toggle('no-drop', out);
    mark.hidden = out;
    if (out) return;
    const list = sibs();
    at = list.findIndex((c) => { const r = c.getBoundingClientRect(); return ev.clientY < r.top + r.height / 2; });
    if (at < 0) at = list.length;
    const mr = map.getBoundingClientRect(), ref = list[at], last = list[list.length - 1];
    const y = ref ? ref.getBoundingClientRect().top - gap / 2 : last ? last.getBoundingClientRect().bottom + gap / 2 : zr.top;
    mark.style.cssText = `top:${(y - mr.top - 2).toFixed(1)}px;left:${(zr.left - mr.left).toFixed(1)}px;width:${zr.width.toFixed(1)}px`;
  };
  const end = (cancel) => {
    ac.abort();
    item.style.transform = '';
    item.classList.remove('is-dragging', 'no-drop'); box.classList.remove('drop-zone'); map.classList.remove('dragging'); mark.remove();
    drag.on = false; drag.dirty = false;
    if (!started) return;
    if (cancel || out || at < 0) { renderMap(); return; }
    const ids = sibs().map((c) => +c.dataset.orderId);
    ids.splice(at, 0, id);
    saveOrder(level, id, name, ids);
  };
  g.addEventListener('pointermove', move, { signal: ac.signal });
  g.addEventListener('pointerup', () => end(false), { signal: ac.signal });
  g.addEventListener('pointercancel', () => end(true), { signal: ac.signal });
  window.addEventListener('keydown', (ev) => { if (ev.key === 'Escape') { ev.preventDefault(); ev.stopPropagation(); end(true); } }, { signal: ac.signal, capture: true });
}

/* ---------- 곡선 ---------- */
function anchors(el, map) {
  const r = el.getBoundingClientRect();
  return { l: r.left - map.left, r: r.right - map.left, t: r.top - map.top, y: r.top - map.top + r.height / 2 };
}
function curve(x1, y1, x2, y2) {
  const k = (x2 - x1) / 2;
  return `M${x1.toFixed(1)} ${y1.toFixed(1)} C${(x1 + k).toFixed(1)} ${y1.toFixed(1)} ${(x2 - k).toFixed(1)} ${y2.toFixed(1)} ${x2.toFixed(1)} ${y2.toFixed(1)}`;
}
function wiresVisible() { return getComputedStyle($('wires')).display !== 'none'; }
function drawWires() {
  const svg = $('wires');
  if (!state.tree || !wiresVisible()) { svg.replaceChildren(); return; }
  const map = $('map').getBoundingClientRect();
  const maxCount = Math.max(1, ...[...state.idx.minors.values()].map((m) => m.month_count || 0));
  const paths = [];
  for (const g of document.querySelectorAll('#groups .group[data-group]:not(.collapsed)')) {
    const a = anchors(g.querySelector('.major'), map);
    for (const row of g.querySelectorAll('.mid-row')) {
      const midEl = row.querySelector('.mid');
      const b = anchors(midEl, map);
      paths.push(s('path', { class: 'trunk', d: curve(a.r, a.y, b.l, b.y) }));
      for (const mnEl of row.querySelectorAll('.minor')) {
        const mn = state.idx.minors.get(+mnEl.dataset.minor);
        const c = anchors(mnEl, map);
        const cnt = mn ? mn.month_count || 0 : 0;
        // 굵기: 이번 달 건수의 제곱근 비례, 하한 1.5 상한 11
        const w = cnt > 0 ? Math.min(11, 2 + 9 * Math.sqrt(cnt / maxCount)) : 1.5;
        paths.push(s('path', { class: `w-${mn ? mn.status : 'none'}`, 'stroke-width': w.toFixed(2), d: curve(b.r, b.y, c.l, c.y) }));
      }
    }
  }
  svg.replaceChildren(...paths);
}

/* ---------- 수신 효과: 건수만큼 차례로 반짝인다 ---------- */
// 서버는 10분에 한 번 몇백 건을 묶어 보낸다. 그 사이 화면이 쉬지 않게 1건 = 반짝임 1번으로 나눠 재생한다.
const BLINK_HZ = 4;          // 소분류당 기본 박자(초당 반짝임). 300건이면 75초
const BLINK_DRAIN_SEC = 120; // 대기열이 길면 박자를 올려 이 시간 안에 다 빠지게 한다
const BLINK_MAX_HZ = 15;     // 박자 상한(이보다 빠르면 반짝임이 한 덩어리로 보인다)
const BEAM_MAX = 5;          // 한 소분류에서 동시에 떠 있는 빛 줄기 수 상한(넘으면 상자만 반짝인다)
const BEAM_SEG_MS = 480;     // 빛 한 줄기가 한 구간(소→중, 중→대)을 지나는 시간
const queues = new Map();    // minor_id → { pending(실제), test(시험), rate, nextAt, beams, tag }
let blinkLoop = 0;

// 시험 전송(message "Test")은 반짝이기만 하고 숫자에 안 들어가니 pending과 따로 센다
const pendingOf = (id) => (queues.get(id) || {}).pending || 0;
const leftOf = (q) => (q.pending || 0) + (q.test || 0);
// 이벤트 묶음 → minor_id별 [실제 건수, 시험 건수]
function countByMinor(evs) {
  const added = new Map();
  for (const ev of evs) {
    const a = added.get(ev.minor_id) || [0, 0];
    a[ev.test ? 1 : 0] += ev.count || 1;
    added.set(ev.minor_id, a);
  }
  return added;
}
// 상자의 "이번 달 N건" = 서버 값 − 아직 재생 안 한 실제 건수(트리를 다시 불러와도 숫자가 튀지 않는다)
function shownCount(id) { const mn = state.idx.minors.get(id); return Math.max(0, (mn ? mn.month_count || 0 : 0) - pendingOf(id)); }
function syncCount(id) {
  const span = document.querySelector(`.minor[data-minor="${+id}"] .mc`);
  if (span) span.textContent = nf.format(shownCount(id));
}
// 소분류가 접혀 안 보이면 가장 가까운 보이는 상위 상자를 쓴다
function boxesFor(id) {
  const mn = state.idx.minors.get(id);
  if (!mn) return {};
  const g = $('groups');
  return { minorEl: g.querySelector(`.minor[data-minor="${+id}"]`), midEl: g.querySelector(`.mid[data-mid="${+mn.mid.id}"]`), majorEl: g.querySelector(`.major[data-major="${+mn.major.id}"]`) };
}
// 남은 건수 표시(재생 중 상자 오른쪽 위). 다 빠지면 지운다
function placeTag(id, q) {
  const { minorEl, midEl, majorEl } = boxesFor(id);
  const el = minorEl || midEl || majorEl;
  if (!el || !leftOf(q)) { if (q.tag) { q.tag.remove(); q.tag = null; } return; }
  if (!q.tag) { q.tag = h('span', { class: 'badge', 'aria-hidden': 'true' }); $('map').append(q.tag); }
  const map = $('map').getBoundingClientRect(), r = el.getBoundingClientRect();
  q.tag.style.left = `${Math.round(r.right - map.left - 10)}px`;
  q.tag.style.top = `${Math.round(r.top - map.top)}px`;
  q.tag.classList.toggle('test', !q.pending);
  q.tag.textContent = [q.pending ? `+${nf.format(q.pending)}건` : '', q.test ? `시험 +${nf.format(q.test)}` : ''].filter(Boolean).join(' · ');
}
// 새 이벤트를 대기열에 넣는다. 화면 재생을 안 할 때(숨은 탭, 움직임 줄이기)는 넣지 않는다
function enqueue(evs) {
  const added = countByMinor(evs);
  for (const [id, [n, t]] of added) {
    const q = queues.get(id) || { pending: 0, test: 0, rate: BLINK_HZ, nextAt: 0, beams: 0, tag: null };
    q.pending += n; q.test += t;
    q.rate = Math.min(BLINK_MAX_HZ, Math.max(q.rate, BLINK_HZ, leftOf(q) / BLINK_DRAIN_SEC));
    queues.set(id, q);
  }
  return added;
}
function unqueue(added) {
  for (const [id, [n, t]] of added) {
    const q = queues.get(id);
    if (!q) continue;
    q.pending = Math.max(0, q.pending - n); q.test = Math.max(0, q.test - t);
    if (!leftOf(q)) dropQueue(id, q);
  }
}
function dropQueue(id, q) { if (q.tag) q.tag.remove(); queues.delete(id); syncCount(id); }
function clearQueues() { for (const [id, q] of [...queues]) { q.pending = 0; q.test = 0; dropQueue(id, q); } }
function startBlinks() { if (!blinkLoop && queues.size) blinkLoop = requestAnimationFrame(blinkTick); }
function blinkTick(now) {
  blinkLoop = 0;
  for (const [id, q] of [...queues]) {
    if (!q.nextAt) q.nextAt = now;
    // 창이 가려져 프레임이 1초에 1번으로 줄어도 박자를 지키되, 그보다 오래 멈췄던 몫은 몰아 터뜨리지 않는다
    if (now - q.nextAt > 1000) q.nextAt = now - 1000;
    while (leftOf(q) && now >= q.nextAt) {
      if (q.pending) q.pending--; else q.test--; // 실제 건수부터 재생한다(숫자가 먼저 맞춰진다)
      q.nextAt += 1000 / q.rate;
      blink(id, q);
    }
    if (!leftOf(q)) dropQueue(id, q); else placeTag(id, q);
  }
  startBlinks();
}
function blink(id, q) {
  syncCount(id);
  const { minorEl, midEl, majorEl } = boxesFor(id);
  const full = minorEl && midEl && majorEl && wiresVisible();
  flash(minorEl || midEl || majorEl);
  if (!full || q.beams >= BEAM_MAX) return;
  // 소분류→중분류, 중분류→대분류 두 번 건너뛴다(상자 밑을 지나는 시간을 없앤다)
  const map = $('map').getBoundingClientRect();
  const a = anchors(minorEl, map), b = anchors(midEl, map), c = anchors(majorEl, map);
  q.beams++;
  runSeg(curve(a.l, a.y, b.r, b.y), () => {
    flash(midEl);
    runSeg(curve(b.l, b.y, c.r, c.y), () => { flash(majorEl); q.beams--; });
  });
}
// 상자 강조 한 번. WAAPI라 끝나면 스스로 사라진다(클래스·타이머가 쌓이지 않음)
function flash(el) {
  if (el) el.animate([{ boxShadow: '0 0 0 3px var(--live-lamp), 0 0 14px var(--live-glow)' }, { boxShadow: '0 0 0 0 transparent' }], { duration: 420, easing: 'ease-out' });
}
function runSeg(d, done) {
  const p = s('path', { d });
  $('pulses').append(p);
  const L = p.getTotalLength();
  const glow = Math.min(70, L * 0.5);
  p.setAttribute('stroke-dasharray', `${glow} ${L + glow}`);
  const anim = p.animate([{ strokeDashoffset: glow }, { strokeDashoffset: -L }], { duration: BEAM_SEG_MS, easing: 'linear' });
  anim.onfinish = () => { p.remove(); done(); };
  anim.oncancel = () => { p.remove(); done(); };
}
// 움직임 줄이기: 반짝임 없이 "+N건"만 잠깐 보인다
function stillTags(evs) {
  for (const [id, [n, t]] of countByMinor(evs)) { const q = { pending: n, test: t, tag: null }; placeTag(id, q); setTimeout(() => q.tag && q.tag.remove(), 2500); }
}
document.addEventListener('visibilitychange', () => { if (document.hidden) clearQueues(); });

/* ---------- 최근 수신 ---------- */
function renderFeed() {
  const list = $('feed-list');
  const recent = state.events.slice(-7).reverse();
  if (!recent.length) {
    list.replaceChildren(h('li', { class: 'feed-empty', style: 'display:block' }, '수신 기록 없음'));
    return;
  }
  list.replaceChildren(...recent.map((ev) => h('li', { class: ev.test ? 'is-test' : null, title: ev.message || null },
      h('time', { datetime: ev.created_at }, fmtClock(ev.created_at)),
      h('i', { class: 'dot', 'aria-hidden': 'true' }),
      h('span', { class: 'what' }, ev.minor_name || ev.task,
        ev.middle_name && !(ev.minor_name || '').startsWith(ev.middle_name) ? h('span', null, `  ${ev.middle_name}`) : null),
      // 시험 전송은 실적이 아니니 건수 대신 "시험"만 쓴다
      ev.test ? h('span', { class: 'n test' }, '시험') : h('span', { class: 'n' }, `+${nf.format(ev.count || 1)}건`),
  )));
}

/* ---------- 폴링 ---------- */
function setPollState(text, bad) {
  const el = $('poll-state');
  el.textContent = text;
  el.classList.toggle('bad', !!bad);
}
async function poll() {
  try {
    const after = state.lastId;
    const r = await api('GET', `/api/events?after=${after}&limit=50&${GQ}`);
    if (Number.isInteger(r.last_id) && r.last_id < after) { state.lastId = r.last_id; return; } // 서버 DB가 초기화됨
    const fresh = (r.events || []).filter((e) => e.id > state.lastId);
    state.lastId = Math.max(state.lastId, r.last_id || 0, ...fresh.map((e) => e.id));
    if (state.pollFails) setPollState('', false);
    state.pollFails = 0;
    if (fresh.length) {
      state.events.push(...fresh);
      state.events = state.events.slice(-300);
      renderFeed();
      connectSawEvents(fresh); // 연동하기 3단계: 그 소분류의 첫 이벤트(이 조회를 그대로 쓴다)
      // 대기열을 먼저 채우고 트리를 불러온다: 상자 숫자는 서버 값 − 남은 건수라 그 자리에서 1씩 오른다
      const play = !reduceMotion.matches && !document.hidden;
      const added = play ? enqueue(fresh) : null;
      try { await loadTree(); } catch { if (added) unqueue(added); /* 지도는 직전 상태로 둔다 */ }
      loadMonthly();
      syncReport(false); // 보고서는 이벤트가 왔을 때만 다시 조회한다
      if (play) startBlinks(); else if (!document.hidden) stillTags(fresh);
    } else if (Date.now() - state.lastTreeAt > TREE_REFRESH_MS) {
      try { await loadTree(); } catch { /* 다음 차례에 다시 */ }
      // 이 서버는 빈 결과에 after를 그대로 돌려줘서 위 검사로는 DB 초기화를 못 알아챈다. 가끔 최신 id를 직접 확인한다
      const latest = await api('GET', `/api/events?${GQ}`);
      const maxId = Math.max(0, latest.last_id || 0, ...(latest.events || []).map((e) => e.id));
      if (maxId < state.lastId) { state.lastId = maxId; state.events = (latest.events || []).slice(); renderFeed(); }
    }
  } catch (e) {
    if (e.status === 404) { showMissing(); return; } // 보는 사이 분임조가 지워졌다
    state.pollFails++;
    setPollState(state.pollFails > 1 ? '수신 조회 끊김. 다시 시도하는 중' : '', state.pollFails > 1);
  } finally {
    if (!state.missing) setTimeout(poll, POLL_MS);
  }
}
// 기준 id를 알기 전에는 폴링을 시작하지 않는다(after=0이면 전체 이력을 처음부터 다시 재생한다)
async function startEvents() {
  try {
    const r = await api('GET', `/api/events?${GQ}`);
    state.events = (r.events || []).slice().sort((a, b) => a.id - b.id);
    state.lastId = Math.max(r.last_id || 0, ...state.events.map((e) => e.id), 0);
  } catch (e) {
    if (state.missing || e.status === 404 || e.status === 422) return; // 없는 분임조: 안내 화면이 대신한다
    setPollState('최근 수신 목록을 불러오지 못함. 다시 시도하는 중', true);
    setTimeout(startEvents, POLL_MS);
    return;
  }
  setPollState('', false);
  renderFeed();
  setTimeout(poll, POLL_MS);
}

/* ---------- 막대 그래프 공통 ---------- */
// 대분류 색은 테마의 --s1..--s8을 돌려 쓴다(테마를 바꾸면 다시 그리지 않아도 따라 바뀐다)
function majorColor(order, id) {
  const i = order.indexOf(id);
  return `var(--s${((i < 0 ? order.length : i) % 8) + 1})`;
}
function niceStep(raw) {
  const p = 10 ** Math.floor(Math.log10(Math.max(raw, 1e-9)));
  const f = raw / p;
  return (f <= 1 ? 1 : f <= 2 ? 2 : f <= 5 ? 5 : 10) * p;
}
function axis(max, ticks) {
  const step = niceStep(max / ticks);
  return { step, top: Math.max(step, Math.ceil(max / step) * step) };
}

/* 레일의 월별 막대(대분류별로 쌓음) */
function renderChart() {
  const box = $('chart');
  const months = (state.monthly && state.monthly.months) || [];
  if (state.monthly) swapYearNav($('chart-yr'), yearNav(state.monthly, (y) => { state.year = y; loadMonthly(); }, 'chart-yr'));
  if (!months.length) { box.replaceChildren(h('p', { class: 'chart-empty' }, '집계된 달 없음')); $('legend').replaceChildren(); return; }
  const order = (state.tree ? state.tree.majors : []).map((m) => m.id);
  const names = new Map();
  for (const m of months) for (const ma of m.majors || []) if (ma.saved_minutes > 0) names.set(ma.id, ma.name);
  for (const id of names.keys()) if (!order.includes(id)) order.push(id);
  $('legend').replaceChildren(...[...names].map(([id, name]) => h('li', null, h('i', { style: `background:${majorColor(order, id)}` }), name)));

  const W = Math.max(280, box.clientWidth), H = 230;
  const pad = { l: 52, r: 8, t: 22, b: 30 };
  const { step, top } = axis(Math.max(1, ...months.map((m) => (m.saved_minutes || 0) / 60)), 4);
  const y = (hrs) => pad.t + (H - pad.t - pad.b) * (1 - hrs / top);
  const slot = (W - pad.l - pad.r) / months.length;
  const bw = Math.min(64, slot * 0.6);
  const nowMonth = nowKst().ym;
  const kids = [];
  for (let v = 0; v <= top + 1e-9; v += step) {
    kids.push(s('line', { class: v ? 'grid' : 'base', x1: pad.l, x2: W - pad.r, y1: y(v), y2: y(v) }));
    kids.push(s('text', { x: pad.l - 10, y: y(v) + 4, 'text-anchor': 'end' }, `${nf.format(v)}시간`));
  }
  months.forEach((m, i) => {
    const x = pad.l + slot * i + (slot - bw) / 2;
    let acc = 0;
    for (const ma of (m.majors || []).slice().sort((a, b) => order.indexOf(a.id) - order.indexOf(b.id))) {
      const hrs = (ma.saved_minutes || 0) / 60;
      if (hrs <= 0) continue;
      const r = s('rect', { x, width: bw, y: y(acc + hrs), height: Math.max(1, y(acc) - y(acc + hrs)), style: `fill:${majorColor(order, ma.id)}` });
      r.append(s('title', null, `${m.month} ${ma.name}: ${fmtMin(ma.saved_minutes)} (${nf.format(ma.count || 0)}건)`));
      kids.push(r);
      acc += hrs;
    }
    // 값 글자는 칸이 넓을 때만(좁으면 막대에 마우스를 올려 본다)
    if (m.saved_minutes > 0 && slot >= 60) kids.push(s('text', { class: 'total', x: x + bw / 2, y: y(acc) - 8, 'text-anchor': 'middle' }, fmtMin(m.saved_minutes)));
    monthSlot(kids, m, x, bw, y(0), H - 10, slot, nowMonth);
  });
  box.replaceChildren(s('svg', { viewBox: `0 0 ${W} ${H}`, width: W, height: H, role: 'img', 'aria-label': monthsLabel(state.monthly.year, months, nowMonth) }, ...kids));
}

function monthsLabel(year, months, nowMonth) {
  const past = months.filter((m) => m.month <= nowMonth);
  return `${year}년 월별 절감 시간: ${past.length ? past.map((m) => `${+m.month.split('-')[1]}월 ${fmtMin(m.saved_minutes)}`).join(', ') : '아직 없음'}`;
}
// 달 한 칸의 바닥: 아직 오지 않은 달은 점선 자리표시와 흐린 글자, 지난 0인 달은 얇은 바닥 눈금
function monthSlot(kids, m, x, bw, baseY, textY, slot, nowMonth) {
  const mo = +String(m.month).split('-')[1];
  const future = m.month > nowMonth;
  if (future) kids.push(s('rect', { class: 'fut', x, width: bw, y: baseY - 14, height: 14 }, s('title', null, `${mo}월: 아직 오지 않은 달`)));
  else if (!(m.saved_minutes > 0)) kids.push(s('rect', { class: 'zero', x, width: bw, y: baseY - 3, height: 3 }, s('title', null, `${mo}월: 0분`)));
  kids.push(s('text', { class: future ? 'fut' : m.month === nowMonth ? 'now' : null, x: x + bw / 2, y: textY, 'text-anchor': 'middle' }, monthText(mo, slot)));
}

/* ---------- 상세 보고서 ---------- */
// 넓은 화면: 지도와 레일 사이 자리에 늘 떠 있다(대상이 없으면 전체 보고서).
// 좁은 화면: 대상이 있을 때만 지도 위를 덮고, 닫으면 눌렀던 상자로 포커스가 돌아간다.
let reportReturn = null, reportSeq = 0;
function reportVisible() { return wideMQ.matches || !!state.report; }
function openReport(target) {
  const a = document.activeElement;
  if (a && a.dataset && a.dataset.focusKey && !$('report').contains(a)) reportReturn = a.dataset.focusKey;
  state.report = target.level === 'all' && wideMQ.matches ? null : target;
  if (state.panel && !state.panel.view.endsWith('-form')) closePanel(true);
  syncReport(true, true);
}
function closeReport() {
  state.report = null;
  syncReport(true, wideMQ.matches);
  if (!wideMQ.matches && reportReturn) {
    const el = document.querySelector(`[data-focus-key="${CSS.escape(reportReturn)}"]`);
    if (el) el.focus();
  }
}
// 보고서 자리를 열고 닫고, 보여 줄 때는 다시 조회한다
async function syncReport(reset, focusTitle) {
  const box = $('report');
  const show = reportVisible() && !!state.tree;
  const overlay = show && !wideMQ.matches;
  box.hidden = !show;
  document.documentElement.classList.toggle('report-open', overlay);
  // 덮개로 열렸을 때는 뒤쪽 지도·레일을 키보드에서 뺀다(관리 패널은 그대로 쓸 수 있다)
  for (const el of [document.querySelector('.top'), document.querySelector('.map-wrap'), document.querySelector('.rail')]) el.inert = overlay;
  markSelected();
  if (!show) return;
  const target = state.report || { level: 'all', id: 0 };
  const seq = ++reportSeq;
  const same = state.reportData && state.reportData.level === target.level && state.reportData.id === target.id;
  if (reset && !same) box.replaceChildren(h('article', { class: 'rp' }, reportHead({ level: target.level, name: '불러오는 중', path: [] }, true)));
  if (focusTitle) $('report-title')?.focus({ preventScroll: true });
  const year = state.rpYear || nowKst().y;
  let data;
  try {
    [data] = await Promise.all([
      target.level === 'all' ? overviewData(year) : api('GET', `/api/report?level=${target.level}&id=${target.id}&days=30&year=${year}`),
      histSync(target, year, reset),
    ]);
  } catch (e) {
    if (seq !== reportSeq) return;
    if (e.status === 404 && state.report) { state.report = null; syncReport(true); return; } // 지워진 항목이면 전체로
    swapKeepFocus(box, [h('article', { class: 'rp' }, reportHead({ level: target.level, name: '보고서를 불러오지 못함', path: [] }, true),
      h('p', { class: 'form-err', role: 'alert' }, errText(e)),
      h('button', { type: 'button', class: 'btn', onclick: () => syncReport(true) }, '다시 불러오기'))]);
    return;
  }
  if (seq !== reportSeq) return; // 그사이 다른 보고서를 열었다
  state.reportData = data;
  swapKeepFocus(box, [renderReport(data)]);
  drawReportCharts();
  if (focusTitle && box.contains(document.activeElement) === false) $('report-title')?.focus({ preventScroll: true });
}
// 전체 보고서: 전용 조회가 없어 tree 합계 + 월별 + 대분류별 보고서를 모은다
async function overviewData(year) {
  const majors = state.tree.majors || [];
  const [reps, mon] = await Promise.all([
    Promise.all(majors.map((m) => api('GET', `/api/report?level=major&id=${m.id}&days=30`))),
    api('GET', `/api/monthly?year=${year}&${GQ}`),
  ]);
  const t = state.tree.totals || {};
  const sumDays = new Map();
  for (const r of reps) for (const d of r.daily) {
    const x = sumDays.get(d.date) || { date: d.date, count: 0, saved_minutes: 0 };
    x.count += d.count; x.saved_minutes += d.saved_minutes;
    sumDays.set(d.date, x);
  }
  const firsts = reps.map((r) => r.summary.first_event_at).filter(Boolean).sort();
  const lasts = reps.map((r) => r.summary.last_event_at).filter(Boolean).sort();
  const sum = (k) => reps.reduce((a, r) => a + (r.summary[k] || 0), 0);
  return {
    level: 'all', id: 0, name: '전체 업무', path: [], info: {},
    summary: {
      minors: t.minors, live_minors: t.live_minors, month_count: t.month_count,
      month_saved_minutes: t.month_saved_minutes, potential_minutes: t.potential_minutes,
      effort_auto_minutes: t.effort_auto_minutes, effort_total_minutes: t.effort_total_minutes, effort_manual_minutes: t.effort_manual_minutes,
      total_count: sum('total_count'), total_saved_minutes: sum('total_saved_minutes'),
      first_event_at: firsts[0] || null, last_event_at: lasts[lasts.length - 1] || null,
    },
    daily: [...sumDays.values()].sort((a, b) => (a.date < b.date ? -1 : 1)),
    monthly: (mon.months || []).map((m) => ({ month: m.month, count: m.count, saved_minutes: m.saved_minutes })),
    year: mon.year, years: mon.years, year_total: mon.total,
    children: reps.map((r) => ({ level: 'major', id: r.id, name: r.name, ...r.summary })),
  };
}
function reportStatus(d) {
  if (d.level === 'minor') return { cls: d.info.status, text: STATUS_LABEL[d.info.status] || d.info.status };
  if (d.level === 'middle') {
    const mi = state.idx.mids.get(d.id);
    if (mi) return { cls: serverState(mi), text: serverText(mi) };
    return d.info.stale ? { cls: 'stale', text: '기대 주기보다 오래 조용함' } : null;
  }
  return null;
}
function reportHead(d, loading) {
  const lv = d.level;
  const acts = [];
  if (!loading) {
    const formView = { major: 'major-form', middle: 'mid-form', minor: 'minor-form' }[lv];
    if (lv === 'all') acts.push(h('button', { type: 'button', class: 'btn edit-only', onclick: () => openPanel({ view: 'major-form' }) }, '대분류 추가'));
    if (lv === 'major') acts.push(h('button', { type: 'button', class: 'btn edit-only', onclick: () => openPanel({ view: 'mid-form', major: d.id }) }, '중분류 추가'));
    if (lv === 'middle') acts.push(h('button', { type: 'button', class: 'btn edit-only', onclick: () => openPanel({ view: 'minor-form', mid: d.id }) }, '소분류 추가'));
    if (lv === 'minor') acts.push(h('button', { type: 'button', class: 'btn', onclick: () => openPanel({ view: 'connect', id: d.id }) }, '연동하기'));
    if (formView) {
      acts.push(h('button', { type: 'button', class: 'btn edit-only', onclick: () => openPanel({ view: formView, id: d.id }) }, '수정'));
      acts.push(h('button', { type: 'button', class: 'btn danger edit-only', onclick: () => openPanel({ view: 'delete', level: lv, id: d.id, name: d.name }) }, '삭제'));
    }
  }
  const closable = !wideMQ.matches || !!state.report;
  const st = loading ? null : reportStatus(d);
  const crumbs = (d.path || []).slice(0, -1);
  return h('header', { class: 'rp-head' },
    h('div', { class: 'rp-title' },
      h('p', { class: 'rp-kind' }, `${LEVEL_LABEL[lv] || ''} 보고서`, crumbs.length ? h('span', null, crumbs.join(' / ')) : null),
      h('h2', { id: 'report-title', tabindex: '-1' }, d.name),
      st ? h('p', { class: `rp-state ${st.cls}` }, h('i', { 'aria-hidden': 'true' }), st.text) : null),
    h('div', { class: 'rp-acts' }, acts,
      closable ? h('button', { type: 'button', class: 'icon-btn rp-close', 'aria-label': wideMQ.matches ? '전체 보고서로 돌아가기' : '보고서 닫기', onclick: closeReport }, ICON.close()) : null));
}
function figure(label, value, cls) { return h('div', { class: cls || null }, h('b', null, value), h('span', null, label)); }
function renderReport(d) {
  const sm = d.summary || {};
  const e = effortOf([sm]);
  const info = [];
  if (d.level === 'middle') {
    const i = d.info;
    info.push(['서버', i.server_name || '없음'], ['담당자', i.owner || '없음'],
      ['링크', i.link && /^https?:\/\//i.test(i.link) ? h('a', { href: i.link, target: '_blank', rel: 'noopener noreferrer' }, i.link) : (i.link || '없음')],
      ['기대 주기', i.expected_interval_hours ? `${i.expected_interval_hours}시간마다` : '정하지 않음'],
      ['수신 상태', i.stale ? '기대 주기보다 오래 조용함' : '정상']);
  } else if (d.level === 'minor') {
    const i = d.info;
    info.push(['키', h('span', { class: 'code' }, i.key)], ['건당 소요', `${nf.format(i.minutes_per_case || 0)}분`], ['월 예상 건수', `${nf.format(i.monthly_estimate || 0)}건`]);
  }
  info.push(['소분류', `${nf.format(sm.minors || 0)}개 중 ${nf.format(sm.live_minors || 0)}개 운영중`]);
  if (d.level === 'minor') info.pop();
  return h('article', { class: 'rp' },
    reportHead(d),
    h('dl', { class: 'rp-info' }, info.map(([k, v]) => h('div', null, h('dt', null, k), h('dd', null, v)))),
    h('div', { class: 'rp-hero' },
      h('section', { class: 'rp-effort', 'aria-label': '공수 기준 자동화 비율' },
        h('h3', null, '공수 기준 자동화 비율'),
        e.pct == null ? h('p', { class: 'rp-eff-empty' }, EFFORT_EMPTY)
          : effortBlock(e)),
      h('div', { class: 'rp-figs' },
        figure('이번 달 절감', fmtMin(sm.month_saved_minutes)),
        figure('누적 처리', `${nf.format(sm.total_count || 0)}건`),
        figure('누적 절감', fmtMin(sm.total_saved_minutes)),
        ...(sm.potential_minutes ? [figure('남은 자동화 후보', `월 ${fmtMin(sm.potential_minutes)}`, 'cand')] : []))),
    h('section', { class: 'rp-sec' }, h('h3', null, '최근 30일 일별 처리'),
      h('div', { id: 'rp-daily', class: 'rp-chart' }),
      h('p', { class: 'rp-legend' }, h('i', { class: 'ok' }), '처리 건수', h('i', { class: 'zero' }), '처리 없는 날')),
    h('div', { class: 'rp-cols' },
      d.children && d.children.length ? h('section', { class: 'rp-sec' }, h('h3', null, `${LEVEL_LABEL[d.children[0].level]}별 비교`), childrenTable(d.children)) : null,
      h('section', { class: 'rp-sec' }, h('div', { class: 'rp-sec-head' }, h('h3', null, '월별 절감 시간'), h('div', { id: 'rp-yr' }, rpYearNav(d))),
        h('div', { id: 'rp-monthly', class: 'rp-chart' }))),
    h('section', { class: 'rp-sec', id: 'rp-hist' }, histView(d.level)),
  );
}
function rpYearNav(d) {
  return yearNav({ year: d.year || nowKst().y, years: d.years, total: d.year_total }, pickReportYear, 'rp-yr');
}
// 보고서에서 해를 넘기면 월별 막대와 지난 기록만 바꾼다(보고서 전체는 다시 그리지 않음)
let rpYearSeq = 0;
async function pickReportYear(y) {
  const d = state.reportData;
  if (!d) return;
  state.rpYear = y;
  const seq = ++rpYearSeq;
  try {
    const [r] = await Promise.all([
      d.level === 'all' ? api('GET', `/api/monthly?year=${y}&${GQ}`).then((m) => ({ monthly: m.months, year: m.year, years: m.years, year_total: m.total }))
        : api('GET', `/api/report?level=${d.level}&id=${d.id}&days=30&year=${y}`),
      histSync(d, y, true),
    ]);
    if (seq !== rpYearSeq || state.reportData !== d) return;
    Object.assign(d, { monthly: r.monthly, year: r.year, years: r.years, year_total: r.year_total });
  } catch (e) {
    if (seq !== rpYearSeq) return;
    $('rp-monthly')?.replaceChildren(h('p', { class: 'form-err', role: 'alert' }, `월별 실적을 불러오지 못했습니다. ${errText(e)}`));
    return;
  }
  const nav = $('rp-yr');
  if (nav) swapYearNav(nav, rpYearNav(d));
  const hs = $('rp-hist');
  if (hs) swapKeepFocus(hs, histView(d.level));
  drawReportCharts();
}

/* ---------- 지난 기록: /api/history를 쪽마다 받아 새것부터 ---------- */
// 전체 보고서는 대분류마다 받아 id 순으로 합친다. 출처마다 남은 것(buf)과 다음 쪽 자리(before)를 들고 있다
const HIST_PAGE = 20;
function histSources(target) {
  return target.level === 'all' ? (state.tree.majors || []).map((m) => ({ level: 'major', id: m.id })) : [{ level: target.level, id: target.id }];
}
function newHist(target, year) {
  return { key: `${target.level}:${target.id}:${year}`, year, items: [], err: null, busy: false,
    src: histSources(target).map((x) => ({ ...x, buf: [], before: null, done: false })) };
}
async function histPage(H, n) {
  const out = [];
  while (out.length < n) {
    // 남은 것이 없는 출처는 다음 쪽을 받아 둔 뒤에 고른다(그래야 합친 순서가 맞다)
    await Promise.all(H.src.filter((x) => !x.buf.length && !x.done).map(async (x) => {
      const r = await api('GET', `/api/history?level=${x.level}&id=${x.id}&year=${H.year}&limit=${n}${x.before != null ? `&before=${x.before}` : ''}`);
      x.buf.push(...(r.events || []));
      x.before = r.next_before;
      x.done = r.next_before == null;
    }));
    const live = H.src.filter((x) => x.buf.length);
    if (!live.length) break;
    out.push(live.reduce((a, b) => (b.buf[0].id > a.buf[0].id ? b : a)).buf.shift());
  }
  return out;
}
function histMore(H) { return H.src.some((x) => x.buf.length || !x.done); }
// 보고서를 열거나 해를 바꾸면 첫 쪽부터, 같은 보고서를 새로 고칠 때는 올해만 첫 쪽을 다시 받아 위에 붙인다
async function histSync(target, year, reset) {
  const key = `${target.level}:${target.id}:${year}`;
  const old = state.hist;
  if (old && old.key === key && !reset && year !== nowKst().y) return;
  const H = newHist(target, year);
  try {
    H.items = await histPage(H, HIST_PAGE);
  } catch (e) {
    H.err = errText(e);
  }
  // 더 보기로 늘려 둔 목록은 새 첫 쪽과 겹치면 이어 붙여 그대로 둔다(겹치지 않으면 새로 시작)
  if (old && old.key === key && !reset && !H.err && old.items.length > H.items.length
    && H.items.some((e) => e.id === (old.items[0] || {}).id)) {
    const seen = new Set(H.items.map((e) => e.id));
    old.items = [...H.items, ...old.items.filter((e) => !seen.has(e.id))];
    return;
  }
  state.hist = H;
}
async function histLoadMore() {
  const H = state.hist;
  if (!H || H.busy) return;
  H.busy = true; H.err = null;
  const hs = $('rp-hist');
  try {
    H.items.push(...await histPage(H, HIST_PAGE));
  } catch (e) {
    H.err = errText(e);
  }
  H.busy = false;
  if (state.hist !== H || !hs) return;
  const had = hs.contains(document.activeElement);
  swapKeepFocus(hs, histView(state.reportData.level));
  if (had && !histMore(H)) hs.querySelector('h3')?.focus({ preventScroll: true }); // 버튼이 사라지면 제목으로
}
function histView(level) {
  const H = state.hist;
  const year = H ? H.year : nowKst().y;
  return [
    h('h3', { tabindex: '-1' }, `${year}년 수신 기록`),
    !H ? h('p', { class: 'note' }, '불러오는 중')
      : H.items.length ? eventList(H.items, level)
        : H.err ? null : h('p', { class: 'note' }, '이 해에는 기록이 없습니다'),
    H && H.err ? h('p', { class: 'form-err', role: 'alert' }, `기록을 불러오지 못했습니다. ${H.err}`) : null,
    H && (histMore(H) || H.err) ? h('button', { type: 'button', class: 'btn hist-more', dataset: { focusKey: 'hist-more' }, disabled: H.busy, onclick: histLoadMore }, H.busy ? '불러오는 중' : '더 보기') : null,
  ];
}
// 하위 비교: 막대 길이 = 월 공수 크기, 막대 안 채운 부분 = 자동화된 몫
function childrenTable(list) {
  const max = Math.max(1, ...list.map((c) => c.effort_total_minutes || 0));
  const lvl = list[0].level;
  return h('div', { class: 'cmp' },
    h('div', { class: 'cmp-row cmp-head', 'aria-hidden': 'true' }, h('span', null, '이름'), h('span', null, '월 공수 (채운 부분이 자동화)'), h('span', null, '자동화'), h('span', null, '이번 달 절감')),
    list.map((c) => {
      const e = effortOf([c]);
      return h('div', { class: 'cmp-row' },
        h('button', { type: 'button', class: 'cmp-name', dataset: { focusKey: `cmp-${lvl}-${c.id}` }, onclick: () => openReport({ level: lvl, id: c.id }) },
          c.status ? h('i', { class: `st-dot ${c.status}`, 'aria-hidden': 'true' }) : null, c.name,
          c.status ? h('span', { class: 'sr' }, ` (${STATUS_LABEL[c.status]})`) : null),
        e.pct == null ? h('span', { class: 'cmp-none' }, '공수 미입력')
          : h('span', { class: 'cmp-bar', style: `--w:${((e.total / max) * 100).toFixed(1)}%`, role: 'img', 'aria-label': `월 공수 ${fmtMin(e.total)} 중 자동화 ${fmtMin(e.auto)}` },
            h('i', { style: `width:${(e.pct * 100).toFixed(1)}%` })),
        h('b', { class: 'cmp-pct' }, pctText(e.pct)),
        h('span', { class: 'cmp-saved' }, fmtMin(c.month_saved_minutes)));
    }));
}
// 최근 이벤트: 넓은 보고서에서는 두세 단으로 흘려 20건을 한눈에 본다
function eventList(list, level) {
  if (!list || !list.length) return h('p', { class: 'note' }, '수신 기록 없음');
  return h('ol', { class: 'events rp-events' }, list.map((e) => h('li', null,
    h('time', { datetime: e.created_at }, fmtFull(e.created_at)),
    h('span', { class: 'ev-what' }, level !== 'minor' ? h('b', null, e.minor_name || e.task) : null, e.message ? h('span', null, e.message) : null),
    h('span', null, `${nf.format(e.count || 1)}건`))));
}
// 보고서 그래프는 칸 폭에 맞춰 따로 그린다(창 폭이 바뀌면 이것만 다시)
function drawReportCharts() {
  const d = state.reportData;
  const daily = $('rp-daily'), monthly = $('rp-monthly');
  if (!d || !daily) return;
  // 일별: 처리 건수 막대. 처리 없는 날도 바닥 눈금으로 자리를 남긴다
  {
    const W = Math.max(280, daily.clientWidth), H = 180, pad = { l: 44, r: 8, t: 12, b: 26 };
    const days = d.daily || [];
    const { step, top } = axis(Math.max(1, ...days.map((x) => x.count)), 3);
    const y = (v) => pad.t + (H - pad.t - pad.b) * (1 - v / top);
    const slot = (W - pad.l - pad.r) / Math.max(1, days.length);
    const bw = Math.max(2, slot * 0.7);
    const kids = [];
    for (let v = 0; v <= top + 1e-9; v += step) {
      kids.push(s('line', { class: v ? 'grid' : 'base', x1: pad.l, x2: W - pad.r, y1: y(v), y2: y(v) }));
      kids.push(s('text', { x: pad.l - 8, y: y(v) + 4, 'text-anchor': 'end' }, nf.format(v)));
    }
    days.forEach((x, i) => {
      const bx = pad.l + slot * i + (slot - bw) / 2;
      const g = s('g', null, s('title', null, `${x.date}: ${x.count}건, 절감 ${fmtMin(x.saved_minutes)}`));
      if (!x.count) g.append(s('rect', { class: 'zero', x: bx, width: bw, y: y(0) - 3, height: 3 }));
      if (x.count) g.append(s('rect', { class: 'ok', x: bx, width: bw, y: y(x.count), height: Math.max(1, y(0) - y(x.count)) }));
      kids.push(g);
      const last = i === days.length - 1;
      if ((i % 7 === 0 && i < days.length - 3) || last) {
        const [, mo, dd] = x.date.split('-');
        kids.push(s('text', { class: last ? 'now' : null, x: bx + bw / 2, y: H - 8, 'text-anchor': last ? 'end' : 'middle' }, last ? '오늘' : `${+mo}/${+dd}`));
      }
    });
    const total = days.reduce((a, x) => a + x.count, 0), active = days.filter((x) => x.count).length;
    daily.replaceChildren(s('svg', { viewBox: `0 0 ${W} ${H}`, width: W, height: H, role: 'img', 'aria-label': `최근 ${days.length}일 중 ${active}일 처리, 합계 ${total}건` }, ...kids));
  }
  // 월별: 절감 시간 막대 + 건수
  if (monthly) {
    const W = Math.max(260, monthly.clientWidth), H = 190, pad = { l: 52, r: 12, t: 24, b: 40 };
    const ms = d.monthly || [];
    const { step, top } = axis(Math.max(1, ...ms.map((m) => (m.saved_minutes || 0) / 60)), 3);
    const y = (v) => pad.t + (H - pad.t - pad.b) * (1 - v / top);
    const slot = (W - pad.l - pad.r) / Math.max(1, ms.length);
    const bw = Math.min(56, slot * 0.6);
    const nowMonth = nowKst().ym;
    const kids = [];
    for (let v = 0; v <= top + 1e-9; v += step) {
      kids.push(s('line', { class: v ? 'grid' : 'base', x1: pad.l, x2: W - pad.r, y1: y(v), y2: y(v) }));
      kids.push(s('text', { x: pad.l - 8, y: y(v) + 4, 'text-anchor': 'end' }, `${nf.format(v)}시간`));
    }
    ms.forEach((m, i) => {
      const x = pad.l + slot * i + (slot - bw) / 2;
      const hrs = (m.saved_minutes || 0) / 60;
      if (hrs > 0) {
        kids.push(s('rect', { class: 'mbar', x, width: bw, y: y(hrs), height: Math.max(1, y(0) - y(hrs)) }, s('title', null, `${m.month}: ${fmtMin(m.saved_minutes)}, ${m.count}건`)));
        if (slot >= 60) kids.push(s('text', { class: 'total', x: x + bw / 2, y: y(hrs) - 6, 'text-anchor': 'middle' }, fmtMin(m.saved_minutes)));
      }
      monthSlot(kids, m, x, bw, y(0), H - 22, slot, nowMonth);
      // 건수 줄은 칸이 넓을 때만
      if (slot >= 60 && m.month <= nowMonth) kids.push(s('text', { class: 'sub', x: x + bw / 2, y: H - 6, 'text-anchor': 'middle' }, `${nf.format(m.count || 0)}건`));
    });
    monthly.replaceChildren(s('svg', { viewBox: `0 0 ${W} ${H}`, width: W, height: H, role: 'img', 'aria-label': monthsLabel(d.year || nowKst().y, ms, nowMonth) }, ...kids));
  }
}

/* ---------- 오류 띠 ---------- */
let bannerOwner = null;
function showBanner(owner, title, how, retry) {
  bannerOwner = owner;
  const b = $('banner');
  b.replaceChildren(
    h('p', null, h('b', null, title), how),
    retry ? h('button', { type: 'button', class: 'btn', onclick: retry }, '다시 불러오기') : null,
  );
  b.hidden = false;
}
function hideBanner(owner) { if (bannerOwner === owner) { $('banner').hidden = true; bannerOwner = null; } }

/* ---------- 관리 패널(추가·수정·삭제·API 키). 보고서 버튼이나 지도의 +·연필로 연다 ---------- */
let returnFocus = null;
function openPanel(p) {
  const a = document.activeElement;
  if (!$('panel').contains(a)) returnFocus = { el: a, key: a && a.dataset ? a.dataset.focusKey : null };
  stopConnect();
  state.panel = p;
  $('panel').hidden = false;
  $('panel').classList.toggle('wide', p.view === 'connect');
  if (p.view === 'connect') startConnect(p);
  renderPanel();
  $('panel-title')?.focus({ preventScroll: true });
}
function closePanel(silent) {
  stopConnect(); // 패널을 닫으면 연결 확인 조회도 멈춘다
  state.panel = null;
  $('panel').hidden = true;
  if (silent || !returnFocus) return;
  const el = (returnFocus.el && returnFocus.el.isConnected && returnFocus.el)
    || (returnFocus.key && document.querySelector(`[data-focus-key="${CSS.escape(returnFocus.key)}"]`))
    || $('report-title');
  if (el) el.focus();
}
function markSelected() {
  for (const el of document.querySelectorAll('.node.is-selected')) el.classList.remove('is-selected');
  const r = state.report;
  if (!r || !reportVisible()) return;
  const sel = { major: `.major[data-major="${+r.id}"]`, middle: `.mid[data-mid="${+r.id}"]`, minor: `.minor[data-minor="${+r.id}"]` }[r.level];
  const el = sel && document.querySelector(sel);
  if (el) el.classList.add('is-selected');
}
// 데이터가 새로 오면 키 화면만 다시 그린다(폼 편집·삭제 확인은 그대로 둔다)
function refreshPanel() {
  const p = state.panel;
  if (!p || p.view !== 'connect') return;
  const a = document.activeElement;
  if (a && $('panel').contains(a) && a.matches('input, textarea, select')) return;
  renderPanel();
}
function renderPanel() {
  const p = state.panel;
  if (!p) return;
  const kinds = { connect: '연동하기', delete: '삭제', 'major-form': '대분류', 'mid-form': '중분류', 'minor-form': '소분류' };
  $('panel-kind').textContent = kinds[p.view] || '';
  let content;
  if (p.view === 'connect') content = viewConnect(p);
  else if (p.view === 'delete') content = viewDelete(p);
  else if (p.view === 'major-form') content = formMajor(p);
  else if (p.view === 'mid-form') content = formMid(p);
  else if (p.view === 'minor-form') content = formMinor(p);
  if (!content) { closePanel(); return; }
  swapKeepFocus($('panel-body'), [content]);
}
const title = (text) => h('h2', { id: 'panel-title', tabindex: '-1' }, text);

function viewDelete(p) {
  const label = `‘${p.name}’`;
  const forced = p.confirm === 'force';
  const path = { major: 'majors', middle: 'middles', minor: 'minors' }[p.level];
  const msg = forced
    ? `${label} 아래에 하위 항목이나 수신 기록이 있습니다. 모두 같이 지웁니까? 되돌릴 수 없습니다.`
    : `${label}을(를) 삭제합니까? 되돌릴 수 없습니다.`;
  const err = h('p', { class: 'form-err', role: 'alert' });
  const go = h('button', {
    type: 'button', class: 'btn danger solid', dataset: { focusKey: 'del-go' },
    onclick: async () => {
      go.disabled = true;
      try {
        await api('DELETE', `/api/${path}/${p.id}${forced ? '?force=true' : ''}`);
      } catch (e) {
        go.disabled = false;
        if (e.status === 409 && !forced) { p.confirm = 'force'; renderPanel(); $('panel-confirm').focus(); return; }
        err.textContent = errText(e);
        return;
      }
      closePanel(true);
      if (state.report && state.report.level === p.level && state.report.id === p.id) state.report = null;
      await refreshAfterChange('삭제 완료.');
      await syncReport(true);
      const back = reportVisible() ? $('report-title') : $('groups').querySelector('button');
      if (back) back.focus();
    },
  }, forced ? '모두 삭제' : '삭제');
  return [title(`${LEVEL_LABEL[p.level]} 삭제`),
    h('div', { class: 'confirm', id: 'panel-confirm', tabindex: '-1', role: 'alertdialog', 'aria-label': '삭제 확인' },
      h('p', null, msg), err,
      h('div', { class: 'actions' }, go, h('button', { type: 'button', class: 'btn', onclick: () => closePanel() }, '취소')))];
}

/* ---------- 연동하기: 파일 받기 → 연결 확인 → 첫 이벤트 ---------- */
// 규격은 README의 "저장하지 않고 연결만 확인하기", "ax_report.py 한 파일", "직접 호출하기"
const CHECK_POLL_MS = 3000;
const CHECK_SLOW_MS = 30000;
let connectTimers = [];
function stopConnect() { for (const t of connectTimers) { clearInterval(t); clearTimeout(t); } connectTimers = []; guideStop(); }
// 연동하기는 소분류 단위(p.id = 소분류 id). 키와 연결 확인 시각은 부모 중분류 것을 쓴다.
// 패널을 연 순간의 last_check_at을 기준으로 삼고, 그 값이 바뀌면 서버에서 연결 확인이 온 것이다(PC 시계 차이와 무관)
function startConnect(p) {
  stopConnect();
  const mn = state.idx.minors.get(p.id);
  if (!mn) return;
  const midUrl = `/api/middles/${mn.mid.id}`;
  api('GET', midUrl).then((r) => {
    if (state.panel !== p) return;
    p.apiKey = r.api_key; p.base = r.last_check_at || null;
    renderPanel();
  }).catch((e) => { if (state.panel === p) { p.keyErr = errText(e); renderPanel(); } });
  connectTimers.push(setInterval(async () => {
    if (state.panel !== p || p.checkedAt || p.base === undefined) return;
    try {
      const r = await api('GET', midUrl);
      if (state.panel !== p) return;
      if (r.last_check_at && r.last_check_at !== p.base) { p.checkedAt = r.last_check_at; renderPanel(); }
    } catch { /* 다음 차례에 다시 */ }
  }, CHECK_POLL_MS));
  // 한 번도 받은 적 없는 소분류에서 30초 동안 확인도 이벤트도 없으면 "잘 안 될 때"를 펼친다
  connectTimers.push(setTimeout(() => {
    const cur = state.idx.minors.get(p.id);
    if (state.panel === p && !p.checkedAt && !p.firstEvent && !(cur && cur.last_event_at) && p.helpOpen === undefined) { p.helpOpen = true; renderPanel(); }
  }, CHECK_SLOW_MS));
}
function connectSawEvents(evs) {
  const p = state.panel;
  if (!p || p.view !== 'connect') return;
  const mine = evs.filter((e) => e.minor_id === p.id);
  // 실제 전송을 이미 받았으면 뒤이은 시험 전송으로 되돌리지 않는다
  const ev = mine.filter((e) => !e.test).pop() || (p.firstEvent && !p.firstEvent.test ? null : mine.pop());
  if (ev) { p.firstEvent = ev; renderPanel(); }
}
// 소분류 키 → 받는 파일·모듈 이름. 하이픈은 파이썬 import가 안 되니 밑줄로
const axModule = (key) => `ax_${String(key).replace(/-/g, '_')}`;
// ax_report.py 틀을 받아 맨 위 네 줄(주소·키·업무·이름)만 채워 ax_<키>.py로 내려받게 한다
async function downloadReport(p) {
  const mn = state.idx.minors.get(p.id);
  if (!mn) return;
  p.dlErr = ''; p.dlDone = false;
  let text;
  try {
    const r = await fetch('C:/Program Files/Git/ax-dashboard-demo/ax_report.py', { cache: 'no-store' });
    if (!r.ok) throw new Error(String(r.status));
    text = await r.text();
  } catch {
    p.dlErr = '서버에서 틀 파일(ax_report.py)을 받지 못했습니다. 대시보드 서버가 최신 판인지 확인하세요.';
    renderPanel(); return;
  }
  // JSON 문자열은 파이썬 문자열로도 그대로 읽힌다(따옴표·역슬래시 이스케이프, 한글은 그대로)
  const fill = [
    ['AX_URL', location.origin],
    ['AX_KEY', p.apiKey],
    ['AX_TASK', mn.key],
    ['AX_NAME', `${mn.major.name} > ${mn.mid.name} > ${mn.name}`],
  ];
  if (!fill.every(([k]) => new RegExp(`^${k} = .*$`, 'm').test(text))) { p.dlErr = '틀 파일 형식이 바뀌었습니다. 관리자에게 알려 주세요.'; renderPanel(); return; }
  // 바꿀 문자열에 $가 있어도 그대로 들어가게 함수로 넘긴다
  for (const [k, v] of fill) text = text.replace(new RegExp(`^${k} = .*$`, 'm'), () => `${k} = ${JSON.stringify(String(v))}`);
  const url = URL.createObjectURL(new Blob([text], { type: 'text/x-python;charset=utf-8' }));
  const a = h('a', { href: url, download: `${axModule(mn.key)}.py`, hidden: true });
  document.body.append(a); a.click(); a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 2000);
  p.dlDone = true; renderPanel();
}
function connectCode(kind, key, task) {
  const url = `${location.origin}/api/events`;
  if (kind === 'ps') return [
    `$body = @{ task = "${task}"; count = 1; message = "처리 내용 한 줄" } | ConvertTo-Json`,
    `Invoke-RestMethod -Method Post -Uri "${url}" -Headers @{ "X-API-Key" = "${key}" } -ContentType "application/json; charset=utf-8" -Body ([Text.Encoding]::UTF8.GetBytes($body))`,
  ].join('\n');
  if (kind === 'curl') return [
    '# 1. 아래 한 줄을 body.json으로 저장(UTF-8)',
    `{"task": "${task}", "count": 1, "message": "처리 내용 한 줄"}`,
    '# 2. 보내기',
    `curl -X POST ${url} -H "X-API-Key: ${key}" -H "Content-Type: application/json" --data-binary @body.json`,
  ].join('\n');
  return [
    'import requests',
    '',
    'requests.post(',
    `    "${url}",`,
    `    headers={"X-API-Key": "${key}"},`,
    `    json={"task": "${task}", "count": 1, "message": "처리 내용 한 줄"},`,
    '    timeout=5,',
    ')',
  ].join('\n');
}
// 복사할 코드 한 덩이: 보이는 글(키를 가린 판)과 복사되는 글(진짜 키)을 따로 받는다
function codeBox(shown, real, key, cls = '') {
  return h('div', { class: `sample-wrap ${cls}` }, h('pre', { class: 'sample' }, shown),
    h('button', { type: 'button', class: 'btn copy', dataset: { focusKey: key }, onclick: (e) => copyText(real, e.currentTarget) }, '복사'));
}
// 값에 꼬리표를 단 코드. parts는 글자 또는 { v, tag }이고, 꼬리표는 마지막 줄 값에만 단다.
// 꼬리표는 그림일 뿐이라 복사·마우스 긁기에 안 섞이고(aria-hidden, user-select:none) 뜻은 sr 글로 읽힌다
// 파일 탐색기 모양: 폴더 줄 아래 들여 쓴 파일 두 줄. 받은 파일 줄만 강조한다(1단계 정지 그림과 따라 하기 1번 장면이 같이 쓴다)
const ICON_DIR = () => s('svg', { class: 'ft-ic', viewBox: '0 0 16 16', 'aria-hidden': 'true' }, s('path', { d: 'M1.5 3.5h4.6l1.5 1.6h6.9v8.4h-13z' }));
const ICON_DOC = () => s('svg', { class: 'ft-ic', viewBox: '0 0 16 16', 'aria-hidden': 'true' }, s('path', { d: 'M3.5 1.5h6l3 3v10h-9zM9.5 1.5v3h3' }));
function folderTree(file, anim) {
  return h('div', { class: 'ftree', role: 'img', 'aria-label': `같은 폴더: my_job.py(내 스크립트 예시)와 ${file}(받은 파일)` },
    h('div', { class: 'ft-dir' }, s('svg', { class: 'ft-caret', viewBox: '0 0 10 10', 'aria-hidden': 'true' }, s('path', { d: 'M1.5 3l3.5 4 3.5-4' })), ICON_DIR(), '내 스크립트가 있는 폴더'),
    h('div', { class: 'ft-file mine' }, ICON_DOC(), h('span', { class: 'ft-fn' }, 'my_job.py'), h('span', { class: 'ft-tag' }, '내 스크립트 (예시)')),
    h('div', { class: `ft-file got${anim ? ' g-new' : ''}` }, ICON_DOC(), h('span', { class: 'ft-fn' }, file), h('span', { class: 'ft-tag strong' }, '받은 파일 · 여기에 넣기')));
}
function annoBox(lines, copy, key, sr, cls = '', head = null) {
  const tags = [];
  const kids = [];
  lines.forEach((parts, li) => {
    let col = 0;
    for (const part of parts) {
      if (typeof part === 'string') { kids.push(part); col += part.length; continue; }
      if (li === lines.length - 1) tags.push({ col, tag: part.tag });
      kids.push(h('span', { class: 'v' }, part.v));
      col += part.v.length; // 값 앞 글자는 영문·숫자뿐이라 고정폭 한 칸 = 한 글자
    }
    if (li < lines.length - 1) kids.push('\n');
  });
  // 오른쪽 값의 꼬리표가 위 줄, 왼쪽으로 갈수록 아래 줄(세로선이 서로 겹치지 않게)
  const rows = [...tags].sort((a, b) => b.col - a.col);
  return h('div', { class: `anno ${cls}${head ? ' has-head' : ''}` },
    head ? h('div', { class: 'anno-head', 'aria-hidden': 'true' }, ICON_DOC(), h('b', null, head[0]), h('span', null, head[1])) : null,
    h('div', { class: 'anno-scroll' },
      h('pre', { class: 'anno-code' }, kids),
      h('div', { class: 'anno-tags', 'aria-hidden': 'true', style: `--rows:${rows.length}` },
        rows.map((t, i) => h('span', { class: 'anno-tag', style: `--c:${t.col};--r:${i + 1}` }, h('span', null, t.tag))))),
    h('span', { class: 'sr' }, sr),
    h('button', { type: 'button', class: 'btn copy', dataset: { focusKey: key }, onclick: (e) => copyText(copy, e.currentTarget) }, '복사'));
}

/* ---------- 따라 하기 그림(파이썬 방식): 폴더 → 넣기 → 실행 → 확인을 돌린다 ---------- */
// 패널은 데이터가 올 때마다 다시 그려지므로, 장면과 지난 시간을 p.guide에 두고 다시 그릴 때 음수 지연(--off)으로 이어 붙인다
const GUIDE_MS = 3200;
const GUIDE_SCENES = [
  ['폴더', '받은 파일을 내 스크립트와 같은 폴더에'],
  ['넣기', '두 줄은 내 스크립트에'],
  ['실행', '평소처럼 내 스크립트 실행'],
  ['확인', '그 업무 줄이 반짝이면 끝'],
];
let guideTimer = 0;
let guideIO = null;
function guideStop() { clearTimeout(guideTimer); guideTimer = 0; if (guideIO) { guideIO.disconnect(); guideIO = null; } }
function guideRunning(p) {
  const g = p.guide;
  return state.panel === p && !!p.guideOpen && g.playing && g.visible && !document.hidden;
}
// 돌아야 하는지 다시 따져 타이머와 멈춤 표시를 맞춘다(탭 숨김, 화면 밖, 접힘, 멈춤 버튼)
function guideSync(p) {
  const g = p && p.guide;
  if (!g) return;
  const run = guideRunning(p);
  const now = performance.now();
  if (run && g.since == null) {
    g.since = now;
    clearTimeout(guideTimer);
    guideTimer = setTimeout(() => guideGo(p, (g.scene + 1) % GUIDE_SCENES.length), Math.max(0, GUIDE_MS - g.elapsed));
  } else if (!run && g.since != null) {
    g.elapsed += now - g.since; g.since = null;
    clearTimeout(guideTimer); guideTimer = 0;
  }
  $('cn-guide')?.classList.toggle('paused', !run);
}
function guideRebuild(p) {
  const old = $('cn-guide');
  const mn = state.idx.minors.get(p.id);
  if (!old || !mn) return;
  const f = old.contains(document.activeElement) ? document.activeElement.dataset.focusKey : null;
  const fresh = guideFig(p, mn);
  old.replaceWith(fresh);
  if (f) fresh.querySelector(`[data-focus-key="${f}"]`)?.focus();
}
function guideGo(p, i) {
  const g = p.guide;
  clearTimeout(guideTimer); guideTimer = 0;
  g.scene = i; g.elapsed = 0; g.since = null;
  guideRebuild(p);
  guideSync(p);
}
function guideFig(p, mn) {
  const g = p.guide;
  const off = g.since != null ? g.elapsed + (performance.now() - g.since) : g.elapsed;
  const mod = axModule(mn.key);
  const file = `${mod}.py`;
  const l1 = `import ${mod}`, l2 = `${mod}.send(1, "Test")`;
  const type = (text, d, t) => h('span', { class: 'g-type', style: `--n:${text.length};--d:${d}ms;--t:${t}ms` }, text);
  const win = (cls, bar, ...body) => h('div', { class: `g-win ${cls}` }, h('div', { class: 'g-bar' }, bar), ...body);
  const stage = h('div', { class: 'g-stage', dataset: { scene: g.scene }, 'aria-hidden': 'true' },
    h('div', { class: 'g-scene g-s0' },
      folderTree(file, true)),
    h('div', { class: 'g-scene g-s1' },
      win('g-editor', [h('span', { class: 'g-tab on' }, 'my_job.py'), h('span', { class: 'g-tab off' }, file, h('small', null, '열 필요 없음'))],
        h('pre', { class: 'g-code' },
          h('span', { class: 'dim' }, 'rows = read_rows()\nfor row in rows:\n    make_report(row)\n'),
          type(l1, 250, 900), '\n', type(l2, 1300, 1300)))),
    h('div', { class: 'g-scene g-s2' },
      win('g-term', '터미널', h('pre', { class: 'g-code' }, h('span', { class: 'dim' }, '> '), type('python my_job.py', 200, 900))),
      h('div', { class: 'g-wire' }, h('i')),
      h('div', { class: 'g-dash' }, h('i'), '대시보드')),
    h('div', { class: 'g-scene g-s3' },
      h('div', { class: 'g-row', dataset: { status: mn.status } }, h('i', { class: 'lamp' }), h('b', null, mn.name), h('small', null, STATUS_LABEL[mn.status] || '')),
      h('p', { class: 'cn-state ok g-got' }, h('i'), '시험 전송 받았습니다')));
  const fig = h('figure', { id: 'cn-guide', class: `g-root${g.since == null ? ' paused' : ''}`, style: `--off:-${Math.round(off)}ms` },
    h('figcaption', { class: 'sr' },
      `따라 하기 그림. 1. 받은 파일 ${file}을 내 스크립트(예: my_job.py)와 같은 폴더에 둡니다. `
      + `2. 받은 파일은 열 필요 없이, 내 스크립트에서 일을 끝낸 자리에 ${l1}, ${l2} 두 줄을 넣습니다. `
      + `3. 내 스크립트를 평소처럼 실행합니다. 4. 대시보드의 ${mn.name} 줄이 반짝이고 시험 전송 받았습니다가 뜹니다.`),
    stage,
    h('p', { class: 'g-cap', 'aria-hidden': 'true' }, h('b', null, `${g.scene + 1}`), GUIDE_SCENES[g.scene][1]),
    h('div', { class: 'g-ctl' },
      h('div', { class: 'g-dots', role: 'group', 'aria-label': '그림 장면' },
        GUIDE_SCENES.map(([name], i) => h('button', {
          type: 'button', class: 'g-dot', 'aria-current': i === g.scene ? 'step' : null, dataset: { focusKey: `g-sc-${i}` },
          'aria-label': `${i + 1}. ${GUIDE_SCENES[i][1]}`, onclick: () => guideGo(p, i),
        }, h('span', { 'aria-hidden': 'true' }, `${i + 1} ${name}`), i === g.scene ? h('i', { class: 'g-bar-fill', 'aria-hidden': 'true' }) : null))),
      h('button', {
        type: 'button', class: 'btn g-play', dataset: { focusKey: 'g-play' }, 'aria-pressed': String(!g.playing),
        'aria-label': g.playing ? '그림 멈춤' : '그림 재생', onclick: () => { g.playing = !g.playing; guideSync(p); guideRebuild(p); },
      }, g.playing ? '멈춤' : '재생')));
  // 화면 밖으로 스크롤되거나 접히면 멈춘다
  if (guideIO) guideIO.disconnect();
  guideIO = new IntersectionObserver((ents) => { const e = ents[ents.length - 1]; g.visible = e.isIntersecting; guideSync(p); });
  guideIO.observe(stage);
  return fig;
}
document.addEventListener('visibilitychange', () => guideSync(state.panel));

// 웹 확장용 함수(README와 같은 모양). 값은 JSON.stringify로 넣어 따옴표가 들어가도 깨지지 않는다
function axSendCode(key, task) {
  return [
    'async function axSend(count = 1, message = "") {',
    '  try {',
    `    const res = await fetch(${JSON.stringify(`${location.origin}/api/events`)}, {`,
    '      method: "POST",',
    `      headers: { "Content-Type": "application/json", "X-API-Key": ${JSON.stringify(key)} },`,
    `      body: JSON.stringify({ task: ${JSON.stringify(task)}, count, message }),`,
    '    });',
    '    if (!res.ok) console.warn("[AX] 보내지 못했습니다:", (await res.json()).detail);',
    '    return res.ok;',
    '  } catch (e) {',
    '    console.warn("[AX] 대시보드에 연결할 수 없습니다:", e);',
    '    return false;',
    '  }',
    '}',
  ].join('\n');
}
// "그 밖의 방법" 탭: JavaScript(웹 확장)를 맨 앞에
const CODE_TABS = [['js', 'JavaScript (웹 확장)'], ['ps', 'PowerShell'], ['curl', 'curl'], ['py', '파이썬 직접 호출']];
// 시험 전송 한 줄 + 실제로 쓸 때 두 줄. 뜻은 값에 단 꼬리표로만 보인다
// JSON 문자열은 파이썬·JS 문자열로도 그대로 읽힌다(이름 속 따옴표·역슬래시 이스케이프)
function sendLines(fn, end, pre, name, keyPrefix, head = null) {
  const msg = JSON.stringify(`${name} 3건`);
  const main = [...pre, [`${fn}(`, { v: '1', tag: '건수' }, ', ', { v: '"Test"', tag: '시험 (실적 제외)' }, end]];
  const copy = main.map((l) => l.map((x) => (typeof x === 'string' ? x : x.v)).join('')).join('\n');
  return [
    annoBox(main, copy, `${keyPrefix}-send`, (head ? `${head[0]}에 넣을 코드. ` : '') + '1은 건수, "Test"는 시험 전송이라 실적에 들어가지 않습니다.', '', head),
    h('div', { class: 'cn-real' },
      h('p', { class: 'cn-sub' }, '실제로 쓸 때'),
      annoBox([[`${fn}(`, { v: '3', tag: '3건 처리' }, end]], `${fn}(3${end}`, `${keyPrefix}-real`, '3은 이번에 처리한 건수입니다.', 'sub'),
      annoBox([[`${fn}(3, `, { v: msg, tag: '메모 (선택)' }, end]], `${fn}(3, ${msg}${end}`, `${keyPrefix}-msg`, '끝의 글은 최근 수신에 보이는 메모이고, 빼도 됩니다.', 'sub')),
  ];
}
function viewConnect(p) {
  const mn = state.idx.minors.get(p.id);
  if (!mn) return null;
  const mod = axModule(mn.key);
  if (!p.tab) p.tab = 'js';
  const ready = !!p.apiKey;
  const shownKey = p.showKey && ready ? p.apiKey : '•'.repeat(12);
  const state1 = (ok, text) => h('p', { class: `cn-state ${ok ? 'ok' : 'wait'}`, role: 'status' }, h('i', { 'aria-hidden': 'true' }), text);
  const evText = (ev) => `${fmtClock(ev.created_at)} +${nf.format(ev.count || 1)}건`;

  // 3. 확인(이 소분류 것만, 어느 방법으로 보내든): 새로 받은 것 > 예전 마지막 실제 수신 > 기다림
  const last = [...state.events].reverse().find((e) => e.minor_id === p.id && !e.test);
  const fe = p.firstEvent;
  const got = fe ? state1(true, fe.test ? `시험 전송 받았습니다: ${fmtClock(fe.created_at)} (실적에는 들어가지 않음)` : `받았습니다: ${evText(fe)}`)
    : last ? state1(true, `마지막 수신: ${evText(last)}`)
      : mn.last_event_at ? state1(true, `마지막 수신: ${fmtRel(mn.last_event_at)}`)
        : state1(false, '아직 받은 게 없습니다. 스크립트를 한 번 돌려 보세요.');
  const checked = p.checkedAt ? h('p', { class: 'cn-check' }, `연결 확인됨 ${fmtClock(p.checkedAt)}`) : null;

  const tabs = h('div', { class: 'tabs', role: 'tablist', 'aria-label': '보내는 방법' },
    CODE_TABS.map(([id, label]) => h('button', {
      type: 'button', role: 'tab', id: `cn-tab-${id}`, 'aria-selected': String(p.tab === id), 'aria-controls': 'cn-tabpanel', tabindex: p.tab === id ? '0' : '-1',
      onclick: () => { p.tab = id; renderPanel(); $(`cn-tab-${id}`)?.focus(); },
      onkeydown: (e) => {
        const i = CODE_TABS.findIndex(([t]) => t === p.tab);
        const j = e.key === 'ArrowRight' ? (i + 1) % CODE_TABS.length : e.key === 'ArrowLeft' ? (i + CODE_TABS.length - 1) % CODE_TABS.length : -1;
        if (j < 0) return;
        e.preventDefault(); p.tab = CODE_TABS[j][0]; renderPanel(); $(`cn-tab-${p.tab}`)?.focus();
      },
    }, label)));
  const step = (n, done, head, ...body) => h('li', { class: `step${done ? ' done' : ''}` },
    h('h3', null, h('span', { class: 'n', 'aria-hidden': 'true' }, n), head), ...body);

  // 그림: 아직 실제 수신이 없으면 펼친 채, 받고 있으면 접힌 채로 시작
  if (p.guideOpen === undefined) p.guideOpen = !(mn.last_event_at || last);
  if (!p.guide) p.guide = { scene: 0, elapsed: 0, since: null, playing: !reduceMotion.matches, visible: false };

  // 그 밖의 방법 → JavaScript(웹 확장): 함수 → manifest 한 줄 → 부르기 → 콘솔 점검
  const hostLine = `"host_permissions": [${JSON.stringify(`${location.origin}/*`)}]`;
  const jsBlock = () => [
    h('p', { class: 'cn-sub' }, '확장의 background 스크립트에 붙여 넣기'),
    codeBox(axSendCode(shownKey, mn.key), axSendCode(p.apiKey || '', mn.key), 'cn-copy-fn', 'fn'),
    h('p', { class: 'cn-sub' }, 'manifest.json'),
    codeBox(hostLine, hostLine, 'cn-copy-host', 'sub'),
    h('p', { class: 'cn-sub' }, '일을 끝낸 자리에서'),
    ...sendLines('axSend', ');', [], mn.name, 'cn-js'),
    h('ul', { class: 'cn-notes' },
      h('li', null, 'background에서 보내기 (content script는 막힘)'),
      h('li', null, '키는 설치한 사람이 볼 수 있음'),
      h('li', null, 'background 콘솔에서 ', h('code', null, 'await axSend(1, "Test")'), ' → true면 연결됨')),
  ];

  return [
    p.created ? h('p', { class: 'note ok', role: 'status' }, '소분류 추가 완료.') : null,
    title(mn.name),
    h('p', { class: 'crumb' }, `${mn.major.name} > ${mn.mid.name}`),
    p.keyErr ? h('p', { class: 'form-err' }, `키를 불러오지 못했습니다. ${p.keyErr}`) : null,
    h('details', { class: 'guide', open: p.guideOpen || null, ontoggle: (e) => { p.guideOpen = e.currentTarget.open; guideSync(p); } },
      h('summary', null, '그림으로 보기'), guideFig(p, mn)),
    h('ol', { class: 'steps' },
      step('1', p.dlDone, '파일 받기',
        h('button', { type: 'button', class: 'btn primary big', disabled: !ready, dataset: { focusKey: 'cn-dl' }, onclick: () => downloadReport(p) }, `${mod}.py 받기`),
        folderTree(`${mod}.py`, false),
        p.dlErr ? h('p', { class: 'form-err', role: 'alert' }, p.dlErr) : null),
      step('2', false, '내 스크립트에 두 줄 넣기', ...sendLines(`${mod}.send`, ')', [[`import ${mod}`]], mn.name, 'cn-copy', ['my_job.py', '내 스크립트'])),
      step('3', !!(p.firstEvent || last || mn.last_event_at), '확인', got, checked)),
    h('details', { class: 'other', open: p.helpOpen || null, ontoggle: (e) => { p.helpOpen = e.currentTarget.open; } },
      h('summary', null, '잘 안 될 때'),
      h('p', { class: 'hint' }, '받은 파일이 있는 폴더에서 실행'),
      codeBox(`python ${mod}.py --check`, `python ${mod}.py --check`, 'cn-copy-check'),
      p.checkedAt ? state1(true, `연결 확인됨 ${fmtClock(p.checkedAt)}`) : state1(false, '연결 확인 결과가 여기 뜹니다.'),
      h('ul', { class: 'cn-list' },
        h('li', null, `서버 PC에서 이 주소가 열리는지: ${location.origin}`),
        h('li', null, '방화벽·프록시가 막고 있지 않은지'),
        h('li', null, '파일을 이 업무의 연동하기에서 받았는지'))),
    h('details', { class: 'other', open: p.rawOpen || null, ontoggle: (e) => { p.rawOpen = e.currentTarget.open; } },
      h('summary', null, '그 밖의 방법'),
      h('div', { class: 'keyrow' },
        h('span', { class: 'keyrow-label', id: 'cn-key-label' }, `키(${mn.mid.name} 공용)`),
        h('div', { class: 'keybox' },
          h('output', { 'aria-labelledby': 'cn-key-label' }, ready ? shownKey : '불러오는 중'),
          h('button', { type: 'button', class: 'btn', disabled: !ready, dataset: { focusKey: 'key-toggle' }, 'aria-pressed': String(!!p.showKey), onclick: () => { p.showKey = !p.showKey; renderPanel(); } }, p.showKey ? '가리기' : '보기'),
          h('button', { type: 'button', class: 'btn', disabled: !ready, dataset: { focusKey: 'key-copy' }, onclick: (e) => copyText(p.apiKey, e.currentTarget) }, '복사'))),
      tabs,
      h('div', { role: 'tabpanel', id: 'cn-tabpanel', class: 'cn-tabpanel', 'aria-labelledby': `cn-tab-${p.tab}` },
        p.tab === 'js' ? jsBlock()
          : codeBox(connectCode(p.tab, shownKey, mn.key), connectCode(p.tab, p.apiKey || '', mn.key), `cn-copy-${p.tab}`))),
  ];
}
async function copyText(text, btn) {
  let ok = false;
  try {
    if (navigator.clipboard && window.isSecureContext) { await navigator.clipboard.writeText(text); ok = true; }
  } catch { /* 아래 방식으로 */ }
  if (!ok) {
    // 사내 http 주소에서는 clipboard API가 막혀 있어 옛 방식으로 복사한다
    const ta = h('textarea', { style: 'position:fixed;opacity:0', 'aria-hidden': 'true' });
    ta.value = text;
    document.body.append(ta); ta.select();
    try { ok = document.execCommand('copy'); } catch { ok = false; }
    ta.remove();
  }
  const prev = btn.textContent;
  btn.textContent = ok ? '복사됨' : '복사 실패. 직접 선택해 복사하세요';
  setTimeout(() => { btn.textContent = prev; }, 1800);
}

/* 폼 */
function field(id, label, input, hint) {
  input.id = id;
  return h('div', { class: 'field' }, h('label', { for: id }, label), input, hint ? h('p', { class: 'hint', id: `${id}-hint` }, hint) : null);
}
function inp(name, value, attrs = {}) { return h('input', { name, value: value ?? '', autocomplete: 'off', ...attrs }); }
function formShell(p, heading, fields, submitLabel, onsubmit) {
  const err = h('p', { class: 'form-err', role: 'alert' });
  const submit = h('button', { type: 'submit', class: 'btn primary' }, submitLabel);
  const form = h('form', {
    class: 'edit', novalidate: true,
    onsubmit: async (ev) => {
      ev.preventDefault();
      err.textContent = '';
      for (const el of form.querySelectorAll('[aria-invalid]')) el.removeAttribute('aria-invalid');
      const bad = [...form.querySelectorAll('input')].find((el) => !el.checkValidity());
      if (bad) { bad.setAttribute('aria-invalid', 'true'); err.textContent = `${form.querySelector(`label[for="${bad.id}"]`)?.textContent || '입력'} 칸을 확인하세요.`; bad.focus(); return; }
      submit.disabled = true;
      try { await onsubmit(new FormData(form)); } catch (e) {
        err.textContent = e.status === 409 ? `${errText(e).replace(/[.!]?$/, '.')} 다른 이름이나 키를 쓰세요.` : errText(e);
        if (Array.isArray(e.detail)) for (const d of e.detail) { const f = form.elements[(d.loc || []).slice(-1)[0]]; if (f && f.setAttribute) f.setAttribute('aria-invalid', 'true'); }
      } finally { submit.disabled = false; }
    },
  }, fields, err, h('div', { class: 'actions' }, submit,
    h('button', { type: 'button', class: 'btn', onclick: () => closePanel() }, '취소')));
  return [title(heading), form];
}
const numOrNull = (v) => (String(v).trim() === '' ? null : Number(v));
// 바꾼 뒤 다시 불러오기. 실패해도 바꾼 일 자체는 성공이니 화면 위 띠로만 알린다
async function refreshAfterChange(done, patch) {
  try { await loadTree(); } catch (e) {
    if (patch) patch();
    showBanner('tree', `${done} 화면은 새로 불러오지 못했습니다.`, `${errText(e)} 다시 불러오기를 누르면 지도가 맞춰집니다.`, loadAll);
  }
  loadMonthly();
}
// 저장 뒤: 그 항목의 보고서를 열고, 새 소분류면 연동하기를 옆에 띄운다
async function afterSave(target, patch, keyPanel) {
  await refreshAfterChange('저장 완료.', patch);
  state.report = target;
  if (keyPanel) { openPanel(keyPanel); syncReport(true); } else { closePanel(true); syncReport(true, true); }
}

function formMajor(p) {
  const ma = p.id ? state.idx.majors.get(p.id) : null;
  if (p.id && !ma) return null;
  return formShell(p, ma ? `${ma.name} 수정` : '대분류 추가', [
    field('f-name', '이름', inp('name', ma && ma.name, { required: true, maxlength: 100, placeholder: '예: Shift' })),
    ma ? field('f-sort', '정렬 순서', inp('sort', ma.sort, { type: 'number', step: 1 }), '작을수록 위.') : null,
  ], ma ? '저장' : '대분류 만들기', async (fd) => {
    const body = { name: fd.get('name').trim() };
    if (ma && fd.get('sort') !== '') body.sort = Number(fd.get('sort'));
    const r = ma ? await api('PUT', `/api/majors/${ma.id}`, body) : await api('POST', '/api/majors', { group_id: state.tree.group.id, ...body });
    await afterSave({ level: 'major', id: r.id }, () => state.idx.majors.set(r.id, { middles: [], ...state.idx.majors.get(r.id), ...r }));
  });
}
function formMid(p) {
  const mi = p.id ? state.idx.mids.get(p.id) : null;
  const major = mi ? mi.major : state.idx.majors.get(p.major);
  if (!major) return null;
  return [
    h('p', { class: 'crumb' }, major.name),
    ...formShell(p, mi ? `${mi.name} 수정` : '중분류 추가', [
      field('f-name', '이름', inp('name', mi && mi.name, { required: true, maxlength: 100, placeholder: '예: Backup' })),
      field('f-server', '서버 이름', inp('server_name', mi && mi.server_name, { maxlength: 100, placeholder: '예: backup-ax' }), '없으면 비워 둡니다'),
      h('div', { class: 'row2' },
        field('f-owner', '담당자', inp('owner', mi && mi.owner, { maxlength: 100 })),
        field('f-interval', '기대 주기(시간)', inp('expected_interval_hours', mi && mi.expected_interval_hours, { type: 'number', min: 1, step: 1, inputmode: 'numeric', placeholder: '예: 24' }))),
      field('f-link', '링크', inp('link', mi && mi.link, { maxlength: 500, placeholder: 'http://' }), '서버 코드나 운영 문서 주소'),
    ], mi ? '저장' : '중분류 만들기', async (fd) => {
      const body = {
        name: fd.get('name').trim(), server_name: fd.get('server_name').trim(), owner: fd.get('owner').trim(),
        link: fd.get('link').trim(), expected_interval_hours: numOrNull(fd.get('expected_interval_hours')),
      };
      const r = mi ? await api('PUT', `/api/middles/${mi.id}`, body) : await api('POST', '/api/middles', { major_id: major.id, ...body });
      state.collapsed.delete(major.id);
      const patch = () => state.idx.mids.set(r.id, { minors: [], last_event_at: null, stale: false, ...state.idx.mids.get(r.id), ...r, major });
      await afterSave({ level: 'middle', id: r.id }, patch);
    }),
  ];
}
function formMinor(p) {
  const mn = p.id ? state.idx.minors.get(p.id) : null;
  const mid = mn ? mn.mid : state.idx.mids.get(p.mid);
  if (!mid) return null;
  const major = mn ? mn.major : mid.major;
  const status = (mn && mn.status) || 'none';
  const seg = h('fieldset', { class: 'field' }, h('legend', null, '상태'),
    h('div', { class: 'seg' }, ['none', 'dev', 'live'].map((v) => h('label', null,
      h('input', { type: 'radio', name: 'status', value: v, checked: v === status }),
      h('span', null, STATUS_LABEL[v])))));
  return [
    h('p', { class: 'crumb' }, `${major.name} / ${mid.name}`),
    ...formShell(p, mn ? `${mn.name} 수정` : '소분류 추가', [
      field('f-name', '이름', inp('name', mn && mn.name, { required: true, maxlength: 100, placeholder: '예: KLA Inform 작성' })),
      field('f-key', '키', inp('key', mn && mn.key, { pattern: '[a-z0-9\\-]{1,64}', maxlength: 64, placeholder: mn ? '' : '비우면 자동 생성', class: 'code', spellcheck: 'false' }),
        '영문 소문자, 숫자, -만'),
      h('div', { class: 'row2' },
        field('f-mpc', '건당 소요(분)', inp('minutes_per_case', mn ? mn.minutes_per_case : '', { type: 'number', min: 0, step: 1, inputmode: 'numeric', placeholder: '예: 5' })),
        field('f-est', '월 예상 건수', inp('monthly_estimate', mn ? mn.monthly_estimate : '', { type: 'number', min: 0, step: 1, inputmode: 'numeric', placeholder: '예: 300' }))),
      seg,
    ], mn ? '저장' : '소분류 만들기', async (fd) => {
      const body = {
        name: fd.get('name').trim(), status: fd.get('status'),
        minutes_per_case: Number(fd.get('minutes_per_case') || 0), monthly_estimate: Number(fd.get('monthly_estimate') || 0),
      };
      const key = fd.get('key').trim();
      if (key) body.key = key;
      const r = mn ? await api('PUT', `/api/minors/${mn.id}`, body) : await api('POST', '/api/minors', { middle_id: mid.id, ...body });
      state.collapsed.delete(major.id);
      await afterSave({ level: 'minor', id: r.id }, () => state.idx.minors.set(r.id, {
        month_count: 0, month_saved_minutes: 0, last_event_at: null, ...state.idx.minors.get(r.id), ...r,
        potential_minutes: r.status === 'live' ? 0 : r.monthly_estimate * r.minutes_per_case, mid, major,
      }), mn ? null : { view: 'connect', id: r.id, created: true });
    }),
  ];
}

/* ---------- 수정 모드: 기본은 꺼짐(사무실 모니터에 띄우는 화면). 추가·순서·수정 버튼은 그려 두고 CSS로 숨긴다 ---------- */
// SSO가 붙으면 권한 없는 사람에게는 setupEditToggle을 부르지 않으면 된다(버튼을 그리고 켜는 곳은 여기 둘뿐)
function setEditing(on) {
  state.editing = on;
  document.documentElement.classList.toggle('editing', on);
  const b = $('edit-btn');
  if (b) { b.setAttribute('aria-pressed', String(on)); b.textContent = on ? '수정 끝내기' : '수정'; }
  // 끌 때 열려 있는 추가·수정·삭제 패널은 닫는다(연동하기는 그대로). 포커스는 누른 토글에 남긴다
  if (!on && state.panel && state.panel.view !== 'connect') closePanel(true);
  if (state.tree) drawWires();
}
// 켜기 전에 서버에 묻는다: 비밀번호가 없거나 들고 있는 것이 맞으면 바로 켜고, 아니면 입력 상자를 띄운다
async function requestEditing(after) {
  try {
    await api('POST', '/api/unlock');
  } catch (e) {
    if (e.status === 401) auth.editPassword = null;
    openPwBox(after, e.status === 401 ? '' : errText(e));
    return;
  }
  setEditing(true);
  if (after) after();
}
let pwAfter = null;
function openPwBox(after, msg = '') {
  pwAfter = after || null;
  const box = $('pw-box');
  box.hidden = false;
  box.querySelector('.form-err').textContent = msg;
  $('pw-input').value = '';
  $('pw-input').focus();
}
function closePwBox(refocus) {
  const box = $('pw-box');
  if (box.hidden) return;
  box.hidden = true;
  $('pw-input').value = ''; // 입력한 글자를 화면에 남기지 않는다
  pwAfter = null;
  if (refocus) $('edit-btn').focus();
}
async function submitPw(ev) {
  ev.preventDefault();
  const input = $('pw-input'), err = $('pw-box').querySelector('.form-err');
  auth.editPassword = input.value;
  try {
    await api('POST', '/api/unlock');
  } catch (e) {
    auth.editPassword = null;
    err.textContent = errText(e);
    input.value = '';
    input.focus();
    return;
  }
  const after = pwAfter;
  closePwBox(false);
  setEditing(true);
  if (after) after(); else $('edit-btn').focus();
}
function setupEditToggle() {
  const b = h('button', {
    type: 'button', class: 'theme-btn edit-btn', id: 'edit-btn', 'aria-pressed': 'false',
    onclick: () => { if (!$('pw-box').hidden) closePwBox(true); else if (state.editing) setEditing(false); else requestEditing(); },
  }, '수정');
  const box = h('form', { class: 'pw-box', id: 'pw-box', hidden: true, onsubmit: submitPw,
    onkeydown: (e) => { if (e.key === 'Escape') { e.stopPropagation(); closePwBox(true); } } },
    h('label', { for: 'pw-input' }, '수정 비밀번호'),
    h('div', { class: 'pw-row' }, h('input', { id: 'pw-input', type: 'password', autocomplete: 'off', spellcheck: 'false' }), h('button', { type: 'submit', class: 'btn primary' }, '확인')),
    h('p', { class: 'form-err', role: 'alert' }));
  const acts = document.querySelector('.top-acts');
  acts.insertBefore(b, $('theme-pick'));
  acts.append(box);
  // 바깥을 누르면 닫는다(토글 버튼은 위 onclick이 맡는다)
  document.addEventListener('pointerdown', (e) => { if (!box.hidden && !box.contains(e.target) && e.target !== b) closePwBox(false); });
  // 수정 중 쓰기가 401이면(서버 비밀번호가 바뀜) 수정 모드는 둔 채 다시 묻는다
  auth.onDenied = () => openPwBox();
}

/* ---------- 시작 ---------- */
setupThemePicker();
setupEditToggle();
$('panel-close').addEventListener('click', () => closePanel());
$('overview-btn').addEventListener('click', () => openReport({ level: 'all', id: 0 }));
document.addEventListener('keydown', (e) => {
  if (e.key !== 'Escape') return;
  if (state.panel) closePanel();
  else if (state.report) closeReport();
});
wideMQ.addEventListener('change', () => { if (!state.missing) syncReport(true); });
new ResizeObserver(() => { if (!state.missing) drawWires(); }).observe($('groups'));
new ResizeObserver(() => { if (state.monthly && !state.missing) renderChart(); }).observe($('chart'));
// 보고서 폭이 바뀔 때만 그래프를 다시 그린다(내용 변화로 다시 불리지 않게)
let reportW = 0;
new ResizeObserver(([en]) => { const w = Math.round(en.contentRect.width); if (w !== reportW && !state.missing) { reportW = w; drawReportCharts(); } }).observe($('report'));

if (!GROUP) showMissing();
else loadAll().then(() => { if (!state.missing) startEvents(); }); // 없는 분임조면 이벤트 조회도 하지 않는다
