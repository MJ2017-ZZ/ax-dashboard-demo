// 보기 전용 데모: /api 요청을 snap.json으로 답하고, 10초마다 가짜 수신 한 건을 만든다. demo_build.py가 출력 폴더에 demo.js로 넣는다.
// shortcut: 가짜 수신은 지도·첫 화면·월별 숫자만 올린다(보고서·지난 기록은 굳힌 값 그대로). 새로 고치면 처음 값으로 돌아간다.
(() => {
  const real = window.fetch.bind(window);
  const snapP = real('C:/Program Files/Git/ax-dashboard-demo/snap.json').then((r) => r.json());
  const TICK_MS = 10000;
  let lastTick = Date.now();
  const json = (body, status = 200) => new Response(JSON.stringify(body), { status, headers: { 'Content-Type': 'application/json' } });
  const keyOf = (u) => u.pathname + (u.search ? '?' + [...u.searchParams].map(([k, v]) => `${k}=${v}`).sort().join('&') : '');
  const kstNow = () => new Date(Date.now() + 9 * 3600e3).toISOString().slice(0, 19) + '+09:00';

  // 자동화된(live) 소분류 하나를 골라 "N건 처리했다"를 만들고, 굳힌 응답의 이번 달 숫자를 그만큼 올린다
  function tick(S, group) {
    const pool = [];
    for (const [k, t] of Object.entries(S)) {
      if (!k.startsWith('/api/tree?') || (group && t.group.code !== group)) continue;
      for (const ma of t.majors) for (const mi of ma.middles) for (const mn of mi.minors) if (mn.status === 'live') pool.push({ t, ma, mi, mn });
    }
    if (!pool.length) return;
    const { t, ma, mi, mn } = pool[Math.floor(Math.random() * pool.length)];
    const count = 1 + Math.floor(Math.random() * 5), saved = count * (mn.minutes_per_case || 0), at = kstNow();
    const feeds = [S['/api/events'], S[`/api/events?group=${t.group.code}`]].filter(Boolean);
    const ev = { id: Math.max(0, ...feeds.map((f) => f.last_id || 0)) + 1, major_id: ma.id, middle_id: mi.id, minor_id: mn.id, task: mn.key,
      minor_name: mn.name, middle_name: mi.name, group_code: t.group.code, group_name: t.group.name, count, message: `${mn.name} 처리`, created_at: at, test: false };
    for (const f of feeds) { f.events.push(ev); f.last_id = ev.id; }
    const add = (o) => { if (o) { o.month_count += count; o.month_saved_minutes += saved; } };
    add(mn); add(t.totals); mn.last_event_at = mi.last_event_at = at;
    const G = S['/api/groups'], g = G.groups.find((x) => x.code === t.group.code);
    add(G.totals); add(g); if (g) g.last_event_at = at;
    for (const [k, m] of Object.entries(S)) {
      if (!k.startsWith('/api/monthly?')) continue;
      const scoped = k.includes('group=');
      if (scoped && !k.includes(`group=${t.group.code}&`)) continue;
      const row = (m.months || []).find((x) => x.month === at.slice(0, 7));
      if (!row) continue;
      // 전체 월별의 majors 칸은 분임조, 분임조 월별의 majors 칸은 대분류다
      for (const o of [row, m.total, (row.majors || []).find((x) => x.id === (scoped ? ma.id : t.group.id))]) if (o) { o.count += count; o.saved_minutes += saved; }
    }
  }

  window.fetch = async (input, init = {}) => {
    const u = new URL(typeof input === 'string' ? input : input.url, location.origin);
    if (u.origin !== location.origin || !u.pathname.startsWith('/api/')) return real(input, init);
    if ((init.method || 'GET') !== 'GET') return json({ detail: '보기 전용 데모입니다. 추가·수정·삭제는 동작하지 않습니다.' }, 403);
    const S = await snapP;
    if (u.pathname === '/api/events' && u.searchParams.has('after')) {
      const group = u.searchParams.get('group'), after = Number(u.searchParams.get('after'));
      const feed = S[group ? `/api/events?group=${group}` : '/api/events'];
      if (!feed) return json({ detail: '없는 분임조입니다.' }, 404);
      if (Date.now() - lastTick >= TICK_MS) { lastTick = Date.now(); tick(S, group); }
      return json({ last_id: feed.last_id, events: feed.events.filter((e) => e.id > after) });
    }
    let hit = S[keyOf(u)];
    if (hit === undefined && u.searchParams.has('year')) { u.searchParams.set('year', S._year); hit = S[keyOf(u)]; } // 해가 바뀐 뒤에도 굳힌 해를 보여 준다
    return hit === undefined ? json({ detail: '데모에 없는 자료입니다.' }, 404) : json(hit);
  };

  addEventListener('DOMContentLoaded', () => {
    const b = document.createElement('p');
    b.textContent = '보기 전용 데모 · 가상 데이터';
    b.style.cssText = 'position:fixed;left:12px;bottom:12px;z-index:99;margin:0;padding:4px 10px;border-radius:999px;background:#111c;color:#fff;font-size:12px;pointer-events:none';
    document.body.append(b);
  });
})();
