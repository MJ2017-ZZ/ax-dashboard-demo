'use strict';
// 랜딩과 분임조 대시보드가 같이 쓰는 도구: DOM 만들기, 숫자·시각 표기, API 호출, 화면 색(테마) 고르기.
// 외부 주소를 부르지 않는다. 서버 문자열은 textContent로만 넣는다.

const $ = (id) => document.getElementById(id);
// 저장소가 막혀 있거나 값이 깨져도 화면은 계속 돈다
const store = {
  get(k) { try { return localStorage.getItem(k); } catch { return null; } },
  set(k, v) { try { localStorage.setItem(k, v); } catch { /* 저장 못 해도 이번 화면에서는 동작 */ } },
};

/* ---------- 작은 도구 ---------- */
function h(tag, props, ...kids) {
  const el = document.createElement(tag);
  for (const [k, v] of Object.entries(props || {})) {
    if (v == null || v === false) continue;
    if (k === 'class') el.className = v;
    else if (k === 'dataset') Object.assign(el.dataset, v);
    else if (k.startsWith('on')) el.addEventListener(k.slice(2), v);
    else if (k === 'value') el.value = v;
    else el.setAttribute(k, v === true ? '' : v);
  }
  for (const kid of kids.flat()) {
    if (kid == null || kid === false) continue;
    el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  }
  return el;
}
const SVGNS = 'http://www.w3.org/2000/svg';
function s(tag, attrs, ...kids) {
  const el = document.createElementNS(SVGNS, tag);
  for (const [k, v] of Object.entries(attrs || {})) if (v != null) el.setAttribute(k, v);
  for (const kid of kids) if (kid != null) el.append(kid instanceof Node ? kid : document.createTextNode(String(kid)));
  return el;
}
function icon(d, vb = '0 0 14 14') { return s('svg', { viewBox: vb, 'aria-hidden': 'true' }, s('path', { d })); }
const ICON = {
  plus: () => icon('M7 2v10M2 7h10'),
  chev: () => { const i = icon('M3 5l4 4 4-4'); i.setAttribute('class', 'chev'); return i; },
  pencil: () => icon('M4 16l1-4 8-8 3 3-8 8-4 1zM11 6l3 3', '0 0 20 20'),
  close: () => icon('M5 5l10 10M15 5L5 15', '0 0 20 20'),
  plug: () => icon('M7 2v4M13 2v4M5 6h10v4a5 5 0 0 1-10 0zM10 15v3', '0 0 20 20'),
  grip: () => icon('M7.5 4h0M12.5 4h0M7.5 10h0M12.5 10h0M7.5 16h0M12.5 16h0', '0 0 20 20'),
};
// 다시 그려도 포커스 자리를 지킨다: id·focusKey가 있으면 그것으로, 없으면 같은 순번의 조작 요소로
function swapKeepFocus(box, nodes) {
  const focusables = () => [...box.querySelectorAll('button, a[href], input, summary, [tabindex]')];
  const a = document.activeElement;
  const inside = a && box.contains(a);
  const keep = inside ? (a.id || a.dataset.focusKey || null) : null;
  const at = inside ? focusables().indexOf(a) : -1;
  box.replaceChildren(...nodes.flat().filter(Boolean));
  if (inside) {
    const el = (keep && (box.querySelector(`#${CSS.escape(keep)}`) || box.querySelector(`[data-focus-key="${CSS.escape(keep)}"]`))) || focusables()[at];
    if (el) el.focus({ preventScroll: true });
  }
}

const nf = new Intl.NumberFormat('ko-KR');
function fmtMin(m) {
  m = Math.round(m || 0);
  if (m < 60) return `${m}분`;
  const hrs = Math.floor(m / 60), r = m % 60;
  if (hrs >= 10) return `${nf.format(Math.round(m / 60))}시간`;
  return r ? `${hrs}시간 ${r}분` : `${hrs}시간`;
}
function fmtRel(iso) {
  if (!iso) return '';
  const diff = (Date.now() - new Date(iso).getTime()) / 60000;
  if (diff < 1) return '방금';
  if (diff < 60) return `${Math.floor(diff)}분 전`;
  if (diff < 60 * 24) return `${Math.floor(diff / 60)}시간 전`;
  return `${Math.floor(diff / 1440)}일 전`;
}
// 시각은 서버가 준 KST 문자열 그대로 읽는다(브라우저 시간대와 무관하게).
function kst(iso) {
  const m = /^(\d{4})-(\d\d)-(\d\d)T(\d\d):(\d\d)/.exec(iso || '');
  return m ? { y: +m[1], mo: +m[2], d: +m[3], hh: m[4], mm: m[5] } : null;
}
function fmtClock(iso) {
  const t = kst(iso); if (!t) return '';
  const today = kst(new Date(Date.now() + 9 * 3600e3).toISOString());
  return today && today.mo === t.mo && today.d === t.d ? `${t.hh}:${t.mm}` : `${t.mo}/${t.d}`;
}
function fmtFull(iso) { const t = kst(iso); return t ? `${t.mo}월 ${t.d}일 ${t.hh}:${t.mm}` : '없음'; }
// 한국 시간 기준 올해와 이번 달('YYYY-MM')
function nowKst() { const t = kst(new Date(Date.now() + 9 * 3600e3).toISOString()); return { y: t.y, ym: `${t.y}-${String(t.mo).padStart(2, '0')}` }; }

/* ---------- 연간 보기 ---------- */
// 머리: ‹ 2026년 › 와 그 해 합계. 범위 끝 쪽 버튼은 끄고, 볼 해가 하나뿐이면 버튼을 감춘다. r = /api/monthly?year= 응답 모양
function yearNav(r, onPick, key) {
  const y = r.year || nowKst().y, first = (r.years && r.years.first) || y, last = (r.years && r.years.last) || y;
  const btn = (d) => h('button', {
    type: 'button', class: 'yr-btn', hidden: first >= last, disabled: d < 0 ? y <= first : y >= last,
    'aria-label': `${y + d}년 보기`, dataset: { focusKey: `${key}-${d < 0 ? 'prev' : 'next'}` }, onclick: () => onPick(y + d),
  }, icon(d < 0 ? 'M9 2.5L4.5 7 9 11.5' : 'M5 2.5L9.5 7 5 11.5'));
  return h('div', { class: 'yr', role: 'group', 'aria-label': '연도' },
    btn(-1), h('b', { class: 'yr-y' }, `${y}년`), btn(1), h('span', { class: 'yr-sum' }, fmtMin((r.total || {}).saved_minutes)));
}
// 해 머리만 갈아 끼운다. 누른 버튼이 끝에 닿아 꺼지면 반대쪽 버튼으로 포커스를 옮긴다
function swapYearNav(box, node) {
  const a = document.activeElement;
  const k = a && box.contains(a) ? a.dataset.focusKey : null;
  box.replaceChildren(node);
  if (!k) return;
  const el = box.querySelector(`[data-focus-key="${CSS.escape(k)}"]`);
  (el && !el.disabled ? el : box.querySelector('.yr-btn:not([disabled])'))?.focus();
}
// 12칸 달 글자: 칸이 넓으면 "3월", 좁으면 "3", 아주 좁으면 홀수 달만
function monthText(mo, slot) { return slot >= 38 ? `${mo}월` : slot >= 17 || mo % 2 ? `${mo}` : ''; }

// 공수 비율: effort_* 합으로 자동화 몫을 낸다. 총 공수가 0이면 pct는 null(아직 계산할 수 없음)
function effortOf(list) {
  let auto = 0, total = 0;
  for (const x of list) { auto += x.effort_auto_minutes || 0; total += x.effort_total_minutes || 0; }
  return { auto, total, manual: Math.max(0, total - auto), pct: total > 0 ? auto / total : null };
}
function pctText(p) {
  if (p == null) return '–';
  const v = Math.round(p * 100);
  if (v === 0 && p > 0) return '1% 미만';
  if (v === 100 && p < 1) return '99%';
  return `${v}%`;
}

/* ---------- API ---------- */
class ApiError extends Error {
  constructor(status, detail, path) { super(`${status}`); this.status = status; this.detail = detail; this.path = path; }
}
// 쓰기 요청의 자격: 수정 비밀번호는 메모리에만 든다(저장소에 넣지 않음). SSO가 붙으면 토큰도 이 자리에 싣는다.
// onDenied: 쓰기 요청이 401로 거절됐을 때(서버 비밀번호가 바뀜) 화면이 다시 묻게 부른다
const auth = { editPassword: null, onDenied: null };
async function api(method, path, body) {
  const write = method !== 'GET';
  const headers = body ? { 'Content-Type': 'application/json' } : {};
  if (write && auth.editPassword != null) headers['X-Edit-Password'] = encodeURIComponent(auth.editPassword);
  let res;
  try {
    res = await fetch(path, { method, headers, body: body ? JSON.stringify(body) : undefined });
  } catch {
    throw new ApiError(0, null, path);
  }
  let data = null;
  try { data = await res.json(); } catch { /* 본문 없음 */ }
  if (!res.ok) {
    if (res.status === 401 && write && path !== '/api/unlock') { auth.editPassword = null; if (auth.onDenied) auth.onDenied(); }
    throw new ApiError(res.status, data && data.detail, path);
  }
  return data;
}
function errText(e) {
  if (!(e instanceof ApiError)) return String(e && e.message || e);
  if (e.status === 0) return '대시보드 서버에 연결하지 못했습니다. 서버가 켜져 있는지, 사내망에 연결돼 있는지 확인하세요.';
  // detail은 이제 문장 하나(문자열)다. 옛 서버의 배열 모양도 읽는다
  if (typeof e.detail === 'string') return e.detail;
  if (Array.isArray(e.detail)) return e.detail.map((d) => (typeof d === 'string' ? d : `${(d.loc || []).slice(-1)[0] || ''} ${d.msg || ''}`.trim())).join(', ');
  if (e.status >= 500) return `서버 내부 오류(${e.status}). 서버 로그를 확인하세요.`;
  return `요청 거절(${e.status}).`;
}

// 서비스 이름. 두 페이지의 머리글·탭 제목·랜딩 맨 아래 칩 띠가 이 값을 쓴다. 다른 부서는 이 한 줄만 바꾼다
const APP_NAME = 'ETCH AX';

/* ---------- 화면 색(테마) ---------- */
const THEMES = [
  { id: 'cleanroom', name: '클린룸', desc: '천장 패널 같은 회녹색 바닥, 은색 웨이퍼' },
  { id: 'yellow', name: '옐로룸', desc: '노란 조명 아래' },
  { id: 'night', name: '야간 관제실', desc: '어두운 상황실, 램프가 가장 밝게' },
  { id: 'hmi', name: '설비 HMI', desc: '장비 터치패널의 회색 판과 청록 제목줄' },
  { id: 'blueprint', name: '레이아웃 도면', desc: '청사진 바탕에 흰 선' },
  { id: 'plasma', name: '플라즈마 챔버', desc: '챔버 금속 바탕, 뷰포트의 보라 방전 빛' },
];
function currentTheme() {
  const t = document.documentElement.getAttribute('data-theme');
  return THEMES.some((x) => x.id === t) ? t : 'cleanroom';
}
function applyTheme(id, save) {
  if (!THEMES.some((x) => x.id === id)) id = 'cleanroom';
  document.documentElement.setAttribute('data-theme', id);
  if (save) store.set('ax-theme', id);
  $('theme-name').textContent = THEMES.find((x) => x.id === id).name;
}
function setupThemePicker() {
  const btn = $('theme-btn'), pop = $('theme-pop'), list = $('theme-list');
  const ck = () => { const c = icon('M4 10.5l4 4 8-9', '0 0 20 20'); c.setAttribute('class', 'ck'); return c; };
  list.append(...THEMES.map((t) => h('label', { class: 'theme-opt' },
    h('input', { type: 'radio', name: 'ax-theme', value: t.id, checked: t.id === currentTheme(), 'aria-describedby': `theme-ds-${t.id}` }),
    h('span', { class: 'sw', 'data-theme': t.id, 'aria-hidden': 'true' }, h('i', { class: 'p' }), h('i', { class: 'w' }), h('i', { class: 'q' }), h('i', { class: 'l g' }), h('i', { class: 'l y' }), h('i', { class: 'l n' })),
    h('span', null, h('span', { class: 'nm' }, t.name), h('span', { class: 'ds', id: `theme-ds-${t.id}` }, t.desc)),
    ck())));
  list.addEventListener('change', (e) => applyTheme(e.target.value, true));
  const open = (yes) => {
    pop.hidden = !yes;
    btn.setAttribute('aria-expanded', String(yes));
    if (yes) (list.querySelector('input:checked') || list.querySelector('input')).focus();
  };
  btn.addEventListener('click', () => open(pop.hidden));
  // 견본 안에서는 Enter로 닫는다(라디오는 화살표로 고르고 바로 적용된다)
  pop.addEventListener('keydown', (e) => {
    if (e.key === 'Escape' || e.key === 'Enter') { e.preventDefault(); e.stopPropagation(); open(false); btn.focus(); }
  });
  document.addEventListener('pointerdown', (e) => { if (!pop.hidden && !$('theme-pick').contains(e.target)) open(false); });
  $('theme-pick').addEventListener('focusout', (e) => { if (!pop.hidden && e.relatedTarget && !$('theme-pick').contains(e.relatedTarget)) open(false); });
  applyTheme(currentTheme(), false);
}
