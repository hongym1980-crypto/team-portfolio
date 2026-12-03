/* 팀 포트폴리오 화면: data/team.json (team_tool.py build 결과)을 읽어 표시. 서버 없이도 동작(GitHub Pages). */
(function () {
  const $ = (id) => document.getElementById(id);
  const COLORS = { team: '#F58220', model: '#2F6DB5', kospi: '#8C9BAD', spx: '#5E6B7D' };
  const CLASS_COLORS = { '현금성 자산': '#8C9BAD', '국내주식': '#F58220', '해외주식': '#2F6DB5', 'ETF': '#1E9E8E', '현금': '#C3CBD6' };
  const SOURCE = { model: '모델 포트로 출발', proposals: '팀원 제안 통합', carry: '제안 없음 · 직전 유지', empty: '비어 있음' };
  const state = { t: null, prices: null, period: 'all', page: 'team', pmember: null, rk: null, meeting: null, view: 'team', server: false };

  /* ---------- 서식 ---------- */
  const nf = (d) => new Intl.NumberFormat('ko-KR', { maximumFractionDigits: d, minimumFractionDigits: d });
  const ok = (v) => v != null && isFinite(v);
  const pct = (v, d = 2) => (!ok(v) ? '—' : `${v > 0 ? '+' : ''}${nf(d).format(v * 100)}%`);
  const pp = (v, d = 1) => (!ok(v) ? '—' : `${v > 0 ? '+' : ''}${nf(d).format(v)}%p`);
  const w = (v) => (!ok(v) || v === 0 ? '—' : `${nf(1).format(v)}%`);
  const cls = (v) => (!ok(v) || Math.abs(v) < 1e-9 ? '' : v > 0 ? 'up' : 'down');
  const price = (v, cur) => (!ok(v) ? '—' : cur === 'KRW' ? nf(0).format(v) : nf(v >= 1000 ? 1 : 2).format(v));
  const el = (tag, t, className) => { const e = document.createElement(tag); if (className) e.className = className; if (t != null) e.textContent = t; return e; };
  const member = (id) => (state.t.members || []).find((m) => m.id === id) || { id, name: id, color: '#999' };
  function toast(msg) { const t = $('toast'); t.textContent = msg; t.hidden = false; clearTimeout(toast.k); toast.k = setTimeout(() => { t.hidden = true; }, 3200); }

  /* ---------- 시계열 계산 ---------- */
  function valueOn(points, date) {
    let lo = 0, hi = points.length - 1, best = null;
    while (lo <= hi) { const m = (lo + hi) >> 1; if (points[m][0] <= date) { best = points[m][1]; lo = m + 1; } else hi = m - 1; }
    return best;
  }
  /** from 일을 0% 로 맞춘 누적 수익률 [[date, %]] (from 이전에 시작하지 않은 시리즈는 자기 시작점부터) */
  function rebase(points, from) {
    if (!points || !points.length) return [];
    const start = points[0][0] > from ? points[0][0] : from;
    const base = valueOn(points, start);
    return base ? points.filter((p) => p[0] >= start).map(([d, v]) => [d, (v / base - 1) * 100]) : [];
  }
  function ret(points, from, to) {
    if (!points || !points.length || points[0][0] > from) return null;
    const a = valueOn(points, from), b = valueOn(points, to);
    return a && b ? b / a - 1 : null;
  }

  /* ---------- 불러오기 ---------- */
  async function load() {
    const get = (p) => fetch(p, { cache: 'no-store' }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
    const [t, prices, status] = await Promise.all([get('data/team.json'), get('data/prices.json'), get('api/status')]);
    if (!t) {
      $('t-error').hidden = false;
      $('t-error').textContent = 'data/team.json 이 없습니다. 폴더에서 python team_tool.py build 를 실행하세요.';
      return;
    }
    Object.assign(state, { t, prices, server: !!status });
    state.meeting = state.meeting || (t.meetings.length ? t.meetings[t.meetings.length - 1].date : null);
    $('btn-rebuild').hidden = !state.server;
    render();
  }

  function render() {
    const t = state.t;
    $('t-name').textContent = t.team_name || '팀 포트폴리오';
    $('t-updated').textContent = `시세 기준 ${t.last_date || '—'} 종가 · 계산 ${new Date(t.generated_at).toLocaleString('ko-KR', { dateStyle: 'medium', timeStyle: 'short' })}`;
    const s = t.settings;
    $('rule-text').textContent = '팀 포트는 팀원 포트의 단순 평균'
      + (s.min_votes > 1 ? `(${s.min_votes}명 이상 고른 종목만)` : '')
      + (s.max_weight ? `(한 종목 최대 ${s.max_weight}%)` : '');
    collectSectors();
    renderWarnings(); renderMix(); renderCut(); renderBreakdown(); renderKpis(); renderChart(); renderMeetingPicker(); renderMeeting(); renderAlloc(); renderHoldings();
    renderWeekly(); renderPersonal();
  }

  function renderWarnings() {
    const box = $('t-warnings'); box.replaceChildren();
    (state.t.warnings || []).slice(0, 8).forEach((msg) => {
      const b = el('span', null, 'alert warn'); b.append(el('i'), el('b', msg)); box.appendChild(b);
    });
  }

  /* ---------- 이번 주 구성 (합계 100%) ---------- */
  const CLASS_ORDER = ['해외주식', 'ETF', '국내주식', '현금성 자산', '현금'];
  const REGION_COLORS = { '해외': '#2F6DB5', '국내': '#F58220', '현금': '#C3CBD6', '전체': '#7A8CA3' };
  const REGION_ORDER = ['해외', '국내', '현금'];
  const SECTOR_PALETTE = ['#2F6DB5', '#F58220', '#1E9E8E', '#7A5AC8', '#D9467A', '#C9A227', '#4F8FD6', '#E8743B', '#5FAE57', '#9C6B4E', '#6C7A89', '#B05FB8'];
  const SECTOR_FIXED = { '현금': '#C3CBD6', '현금성': '#8C9BAD', '기타': '#A3ADB8' };
  const sectorColor = (s) => {
    if (SECTOR_FIXED[s]) return SECTOR_FIXED[s];
    const all = state.sectors || [];
    const i = all.indexOf(s);
    return SECTOR_PALETTE[(i < 0 ? all.length : i) % SECTOR_PALETTE.length];
  };
  /** 산업 색을 고정하려고, 등장하는 산업을 큰 순서로 모아 둔다 */
  function collectSectors() {
    const B = state.t.breakdown || {}, sum = {};
    [B.team, B.model].forEach((x) => Object.entries((x && x.sector) || {}).forEach(([k, v]) => { sum[k] = (sum[k] || 0) + v; }));
    Object.values(state.t.personal || {}).forEach((p) => Object.entries((p.breakdown && p.breakdown.sector) || {}).forEach(([k, v]) => { sum[k] = (sum[k] || 0) + v / 10; }));
    state.sectors = Object.keys(sum).filter((k) => !SECTOR_FIXED[k]).sort((a, b) => sum[b] - sum[a]);
  }

  function renderMix() {
    const t = state.t, cur = t.current;
    const bar = $('mix-bar'), legend = $('mix-legend'), list = $('mix-list');
    [bar, legend, list].forEach((n) => n.replaceChildren());
    if (!cur) { list.appendChild(el('p', '아직 팀 포트폴리오가 없습니다.', 'muted')); return; }
    const m = t.meetings.find((x) => x.date === cur.meeting) || {};
    const n = (m.submitted || []).length + (m.carried || []).length;
    const s = t.settings || {};
    const target = s.region_targets ? Object.entries(s.region_targets).map(([k, v]) => `${k} ${v}`).join(' · ') : '';
    $('mix-sub').textContent = `${cur.meeting} 회의 · ${n ? `${n}명 제안 종합` : SOURCE[cur.source] || ''}${s.max_holdings ? ` → ${s.max_holdings}종목 압축` : ''}${target ? ` (${target})` : ''} · ${fillText(m)}`;
    const rows = cur.holdings.map((r) => ({ ...r, region: r.region || '해외', sector: r.sector || '기타' }));
    if (cur.cash > 0.005) rows.push({ name: '현금', symbol: '', weight: cur.cash, region: '현금', sector: '현금', votes: 0 });
    rows.sort((a, b) => REGION_ORDER.indexOf(a.region) - REGION_ORDER.indexOf(b.region) || b.weight - a.weight);
    const total = rows.reduce((x, r) => x + r.weight, 0);
    $('mix-total').textContent = `합계 ${nf(1).format(total)}%`;

    // 막대: 지역 순서로, 칸 색은 산업
    rows.forEach((r) => {
      const seg = el('span', null, 'seg-part');
      seg.style.flexGrow = r.weight;
      seg.style.background = sectorColor(r.sector);
      seg.title = `${r.name} ${nf(1).format(r.weight)}% · ${r.sector} · ${r.region}`;
      if (r.weight >= 6) seg.textContent = `${nf(0).format(r.weight)}`;
      bar.appendChild(seg);
    });
    const regions = REGION_ORDER.filter((g) => rows.some((r) => r.region === g));
    regions.forEach((g) => {
      const sum = rows.filter((r) => r.region === g).reduce((x, r) => x + r.weight, 0);
      const lg = el('span'); const i = el('i'); i.style.background = REGION_COLORS[g];
      lg.append(i, `${g} `, el('b', `${nf(1).format(sum)}%`)); legend.appendChild(lg);
    });

    const maxW = Math.max(...rows.map((r) => r.weight), 1);
    let k = 0;
    regions.forEach((g) => {
      const part = rows.filter((r) => r.region === g);
      const sum = part.reduce((x, r) => x + r.weight, 0);
      const h = el('div', null, 'mix-group'); const dot = el('i'); dot.style.background = REGION_COLORS[g];
      h.append(dot, el('b', g), el('span', `${part.filter((r) => r.symbol).length}종목 · ${nf(1).format(sum)}%`, 'muted small'));
      list.appendChild(h);
      part.forEach((r) => {
        k += 1;
        const row = el('div', null, 'mix-row' + (r.region === '현금' ? ' cash' : ''));
        row.appendChild(el('span', r.symbol ? String(k) : '', 'rank'));
        const nm = el('div', null, 'mix-name');
        nm.append(el('b', r.name), el('span', r.symbol ? `${r.symbol} · ${r.asset_class || ''}` : '제안에 남은 현금 비중', 'sym'));
        const sec = el('span', null, 'sec-chip'); const si = el('i'); si.style.background = sectorColor(r.sector); sec.append(si, r.sector);
        const track = el('span', null, 'mix-track'); const fill = el('i');
        fill.style.width = `${(r.weight / maxW) * 100}%`; fill.style.background = sectorColor(r.sector);
        track.appendChild(fill);
        const delta = ok(r.avg_weight) && Math.abs(r.weight - r.avg_weight) >= 0.05 ? ` (평균 ${nf(1).format(r.avg_weight)})` : '';
        row.append(nm, sec, track, el('span', `${nf(1).format(r.weight)}%`, 'mix-w'), el('span', r.votes ? `${r.votes}표${delta}` : '', 'mix-who'));
        row.title = r.symbol ? '눌러서 제안 의견 보기' : '';
        if (r.symbol) { row.classList.add('click'); row.addEventListener('click', () => openDrawer(cur.holdings.find((x) => x.symbol === r.symbol))); }
        list.appendChild(row);
      });
    });
    const tot = el('div', null, 'mix-row total');
    tot.append(el('span', '', 'rank'), el('b', `합계 ${rows.filter((r) => r.symbol).length}종목${cur.cash > 0.005 ? ' + 현금' : ''}`),
      el('span'), el('span', null, 'mix-track ghost'), el('b', `${nf(1).format(total)}%`, 'mix-w'), el('span', null, 'mix-who'));
    list.appendChild(tot);
  }

  /* ---------- 탈락 종목 ---------- */
  function renderCut() {
    const box = $('cut-list'); box.replaceChildren();
    const cur = state.t.current;
    const m = cur && state.t.meetings.find((x) => x.date === cur.meeting);
    const cut = (m && m.cut) || [];
    const avgCash = m && m.average ? m.average.cash : 0;
    $('cut-sub').textContent = cut.length ? `${cut.length}종목 · 평균 ${nf(1).format(cut.reduce((x, c) => x + c.weight, 0))}%` : '';
    if (!cut.length && !(avgCash > 0.005 && cur.cash < 0.005)) { box.appendChild(el('p', '이번 회의에서 빠진 종목이 없습니다.', 'muted small')); return; }
    cut.forEach((c) => {
      const card = el('div', null, 'cut-row');
      const top = el('div', null, 'cut-top');
      const nm = el('div', null, 'mix-name'); nm.append(el('b', c.name), el('span', `${c.symbol} · ${c.region}`, 'sym'));
      top.append(nm, el('span', `${nf(1).format(c.weight)}%`, 'cut-w'));
      const meta = el('div', null, 'cut-meta');
      const sec = el('span', null, 'sec-chip'); const si = el('i'); si.style.background = sectorColor(c.sector); sec.append(si, c.sector);
      meta.append(sec, el('span', `${c.votes}표`, 'muted small'));
      card.append(top, meta, el('div', `→ ${(c.to || []).join(', ') || '—'}`, 'cut-to'));
      box.appendChild(card);
    });
    if (avgCash > 0.005 && cur.cash < 0.005) {
      const card = el('div', null, 'cut-row');
      const top = el('div', null, 'cut-top');
      const nm = el('div', null, 'mix-name'); nm.append(el('b', '현금'), el('span', '지역 비중(해외·국내)을 맞추며 주식으로 배분', 'sym'));
      top.append(nm, el('span', `${nf(1).format(avgCash)}%`, 'cut-w'));
      card.append(top);
      box.appendChild(card);
    }
    box.appendChild(el('p', '→ 탈락한 비중을 넘겨받은 종목. 같은 산업의 남은 종목이 없으면 같은 지역 전체에 비례 배분합니다.', 'muted small foot'));
  }

  /* ---------- 산업·지역 ---------- */
  function stackBar(label, parts, order, colorOf) {
    const row = el('div', null, 'stack-row');
    row.appendChild(el('span', label, 'who'));
    const bar = el('div', null, 'stack-bar');
    const keys = Object.keys(parts).sort((a, b) => ((order.indexOf(a) + 99) % 99) - ((order.indexOf(b) + 99) % 99) || parts[b] - parts[a]);
    keys.forEach((k) => {
      if (!(parts[k] > 0)) return;
      const seg = el('span', null, 'seg-part'); seg.style.flexGrow = parts[k]; seg.style.background = colorOf(k);
      seg.title = `${k} ${nf(1).format(parts[k])}%`;
      if (parts[k] >= 12) seg.textContent = `${k} ${nf(0).format(parts[k])}`;
      bar.appendChild(seg);
    });
    row.appendChild(bar);
    return row;
  }

  function cmpRows(box, A, B, colorOf, labels) {
    const names = Array.from(new Set([...Object.keys(A), ...Object.keys(B || {})])).sort((a, b) => (A[b] || 0) - (A[a] || 0) || ((B || {})[b] || 0) - ((B || {})[a] || 0));
    const max = Math.max(1, ...names.map((n) => Math.max(A[n] || 0, (B || {})[n] || 0)));
    names.forEach((n) => {
      const row = el('div', null, 'cmp-row' + (B ? '' : ' solo'));
      const nm = el('div', null, 'alloc-name'); const sw = el('i'); sw.style.background = colorOf(n); nm.append(sw, n);
      const bars = el('div', null, 'cmp-bars');
      [[A, 'team', labels[0]], ...(B ? [[B, 'model', labels[1]]] : [])].forEach(([src, k, label]) => {
        const line = el('div', null, `cmp-line ${k}`);
        const bar = el('span', null, 'bar'); bar.style.width = `${((src[n] || 0) / max) * 100}%`;
        if (!B) bar.style.background = colorOf(n);
        line.append(el('span', label, 'who'), bar, el('span', w(src[n] || 0), 'v'));
        bars.appendChild(line);
      });
      row.append(nm, bars);
      if (B) row.appendChild(el('span', pp((A[n] || 0) - (B[n] || 0)), `diff ${cls((A[n] || 0) - (B[n] || 0))}`));
      box.appendChild(row);
    });
  }

  function renderBreakdown() {
    const B = state.t.breakdown || {}, team = B.team || {}, model = B.model || {};
    const rb = $('region-box'); rb.replaceChildren();
    rb.append(stackBar('팀', team.region || {}, REGION_ORDER, (k) => REGION_COLORS[k] || '#999'),
      stackBar('모델', model.region || {}, REGION_ORDER, (k) => REGION_COLORS[k] || '#999'));
    const s = state.t.settings || {};
    if (s.region_targets) rb.appendChild(el('p', `목표: ${Object.entries(s.region_targets).map(([k, v]) => `${k} ${v}%`).join(' · ')} (국내 상장 미국 ETF는 해외로 봅니다)`, 'muted small foot'));
    const sb = $('sector-box'); sb.replaceChildren();
    cmpRows(sb, team.sector || {}, model.sector || {}, sectorColor, ['팀', '모델']);
  }

  /** 편입가: 회의일 전 거래일 종가 */
  function fillText(m) {
    return m && m.base ? `편입가 ${m.base} 종가(전일 종가)` : '';
  }

  /* ---------- 요약 ---------- */
  function kpi(label, value, sub, valueCls, hero) {
    const k = el('div', null, 'kpi' + (hero ? ' hero' : ''));
    k.append(el('span', label, 'label'), el('span', value, 'value ' + (valueCls || '')));
    const s = el('span', null, 'sub');
    (Array.isArray(sub) ? sub : [sub]).forEach((x) => s.append(typeof x === 'string' ? document.createTextNode(x) : x));
    k.appendChild(s);
    return k;
  }

  function renderKpis() {
    const t = state.t, S = t.series, box = $('t-kpis'); box.replaceChildren();
    const from = t.start, to = t.last_date;
    const team = ret(S.team, from, to), model = ret(S.model, from, to);
    const kospi = ret(S.kospi, from, to), spx = ret(S.spx, from, to);
    const cur = t.weekly[t.weekly.length - 1] || {};
    const vs = (b, name) => el('span', `${name} ${pp(ok(team) && ok(b) ? (team - b) * 100 : null)}  `, cls(team - b));
    const last = t.meetings[t.meetings.length - 1];
    const nextUp = (t.upcoming || [])[0];
    const members = (t.members || []).length;
    const active = activeShare();
    box.append(
      kpi('팀 누적 수익률 (원화)', pct(team), `출범 ${from || '—'} · 회의 ${t.meetings.length}회`, cls(team), true),
      kpi('모델 포트 대비', pp(ok(team) && ok(model) ? (team - model) * 100 : null), `모델 같은 기간 ${pct(model)}`, cls(team - model)),
      kpi('코스피 대비', pp(ok(team) && ok(kospi) ? (team - kospi) * 100 : null), [`코스피 ${pct(kospi)} · `, vs(spx, 'S&P500(원화) 대비')], cls(team - kospi)),
      kpi('이번 주 (최근 회의 후)', pct(cur.team), `모델 ${pct(cur.model)} · ${cur.from || '—'} 종가부터`, cls(cur.team)),
      kpi('보유 종목', `${t.current ? t.current.holdings.length : 0}개`, `현금 ${nf(1).format((t.current && t.current.cash) || 0)}% ·모델과 다른 비중 ${nf(1).format(active)}%`),
      nextUp
        ? kpi('다음 회의 제안 접수', `${nextUp.submitted.length} / ${members}명`, `${nextUp.date} 회의`)
        : kpi('최근 회의 제안', `${last ? last.submitted.length : 0} / ${members}명`, last ? `${last.date} · ${SOURCE[last.source] || ''}` : '회의 없음'),
    );
  }

  /** 액티브 셰어: 팀과 모델 비중 차이의 합 / 2 */
  function activeShare() {
    const a = (state.t.current && state.t.meetings[state.t.meetings.length - 1].weights) || {}, b = state.t.model.weights || {};
    return Array.from(new Set([...Object.keys(a), ...Object.keys(b)])).reduce((s, k) => s + Math.abs((a[k] || 0) - (b[k] || 0)), 0) / 2;
  }

  /* ---------- 성과 차트 ---------- */
  function periodStart() {
    const t = state.t;
    if (state.period === 'all') return t.start;
    const d = new Date(t.last_date + 'T00:00:00'); d.setDate(d.getDate() - Number(state.period));
    const cut = d.toISOString().slice(0, 10);
    return cut < t.start ? t.start : cut;
  }

  function renderChart() {
    const t = state.t, S = t.series, from = periodStart();
    const series = [
      { name: '팀 포트폴리오', color: COLORS.team, width: 3, points: rebase(S.team, from) },
      { name: '모델 포트폴리오', color: COLORS.model, width: 2.2, points: rebase(S.model, from) },
      { name: t.benchmarks.kospi, color: COLORS.kospi, width: 1.5, points: rebase(S.kospi, from) },
      { name: t.benchmarks.spx, color: COLORS.spx, width: 1.5, dash: '5 4', points: rebase(S.spx, from) },
    ];
    const markers = t.meetings.filter((m) => m.base && m.base > from).map((m) => ({ date: m.base, label: '회의' }));
    const thin = series[0].points.length <= 1;
    Charts.lineChart($('t-chart'), {
      series: thin ? [] : series, refLine: 0, markers, height: 300, label: '팀 포트폴리오와 벤치마크 누적 수익률',
      yFormat: (v) => `${v > 0 ? '+' : ''}${v.toFixed(1)}%`,
      emptyText: `${t.start || '—'} 종가 기준으로 팀 포트폴리오를 시작했습니다. 다음 거래일 종가부터 수익률 선이 그려집니다.`,
    });
    const lg = $('t-legend'); lg.replaceChildren();
    series.forEach((x) => {
      const v = x.points.length ? x.points[x.points.length - 1][1] / 100 : null;
      const sp = el('span'); const i = el('i'); i.style.background = x.color;
      sp.append(i, `${x.name} `, el('b', pct(v), cls(v))); lg.appendChild(sp);
    });
  }

  /* ---------- 회의 결정 ---------- */
  function renderMeetingPicker() {
    const sel = $('m-pick'); sel.replaceChildren();
    state.t.meetings.slice().reverse().forEach((m) => {
      const o = el('option', `${m.date}${m.title ? ` · ${m.title}` : ''}`); o.value = m.date; o.selected = m.date === state.meeting; sel.appendChild(o);
    });
  }

  function changeList(title, items, fmt, tone) {
    if (!items.length) return null;
    const box = el('div', null, 'chg');
    box.appendChild(el('div', `${title} ${items.length}`, `chg-title ${tone}`));
    const ul = el('ul');
    items.forEach((x) => { const li = el('li'); li.append(el('b', x.name), document.createTextNode(` ${fmt(x)}`)); ul.appendChild(li); });
    box.appendChild(ul);
    return box;
  }

  function renderMeeting() {
    const m = state.t.meetings.find((x) => x.date === state.meeting);
    const body = $('m-body'); body.replaceChildren();
    if (!m) { body.appendChild(el('p', '아직 회의 기록이 없습니다.', 'muted')); return; }
    $('m-sub').textContent = fillText(m);
    const tags = el('div', null, 'tags');
    tags.append(el('span', SOURCE[m.source] || m.source, `pill ${m.source === 'proposals' ? 'ok' : 'warn'}`));
    tags.append(el('span', `제안 ${m.submitted.length}명`, 'muted small'));
    if (m.carried.length) tags.append(el('span', `직전 제안 유지 ${m.carried.length}명`, 'muted small'));
    if (m.turnover != null) tags.append(el('span', `회전율 ${nf(1).format(m.turnover)}%`, 'muted small'));
    body.appendChild(tags);
    if (m.note) body.appendChild(el('p', m.note, 'note'));
    const c = m.changes;
    const grid = el('div', null, 'chg-grid');
    [changeList('편입', c.added, (x) => w(x.weight), 'up'), changeList('편출', c.removed, (x) => `(직전 ${w(x.weight)})`, 'down'),
      changeList('비중 확대', c.increased, (x) => `${w(x.from)} → ${w(x.to)}`, 'up'), changeList('비중 축소', c.decreased, (x) => `${w(x.from)} → ${w(x.to)}`, 'down'),
    ].filter(Boolean).forEach((n) => grid.appendChild(n));
    if (!grid.children.length) grid.appendChild(el('p', m.source === 'model' ? '첫 회의: 모델 포트폴리오 전체를 그대로 편입했습니다.' : '직전 대비 변경 없음', 'muted'));
    body.appendChild(grid);
    if (m.dropped.length) {
      body.appendChild(el('div', `통합 기준 미달로 빠진 후보 (${m.min_votes}표 이상 필요)`, 'chg-title muted'));
      const ul = el('ul', null, 'dropped');
      m.dropped.slice(0, 10).forEach((x) => { const li = el('li'); li.append(el('b', x.name), document.createTextNode(` ${x.votes}표 · 평균 ${w(x.avg)} · ${x.reason}`)); ul.appendChild(li); });
      body.appendChild(ul);
    }
    if ((m.cut || []).length) {
      body.appendChild(el('div', `${state.t.settings.max_holdings || ''}종목 압축으로 빠진 종목`, 'chg-title muted'));
      const ul = el('ul', null, 'dropped');
      m.cut.forEach((x) => { const li = el('li'); li.append(el('b', x.name), document.createTextNode(` 평균 ${w(x.weight)} → ${(x.to || []).join(', ')}`)); ul.appendChild(li); });
      body.appendChild(ul);
    }
    const ov = Object.entries(m.overrides || {});
    if (ov.length) body.appendChild(el('p', `회의 결정(overrides): ${ov.map(([s, v]) => `${s} ${v}%`).join(', ')}`, 'muted small'));
  }

  /* ---------- 자산군 ---------- */
  function renderAlloc() {
    const box = $('t-alloc'); box.replaceChildren();
    const A = state.t.allocation, order = ['현금성 자산', '국내주식', '해외주식', 'ETF', '현금'];
    const names = Array.from(new Set([...Object.keys(A.team), ...Object.keys(A.model)])).sort((a, b) => (order.indexOf(a) + 99) % 99 - (order.indexOf(b) + 99) % 99);
    const max = Math.max(1, ...names.map((n) => Math.max(A.team[n] || 0, A.model[n] || 0)));
    names.forEach((n) => {
      const row = el('div', null, 'cmp-row');
      const nm = el('div', null, 'alloc-name'); const sw = el('i'); sw.style.background = CLASS_COLORS[n] || '#999'; nm.append(sw, n);
      const bars = el('div', null, 'cmp-bars');
      [['team', '팀'], ['model', '모델']].forEach(([k, label]) => {
        const line = el('div', null, `cmp-line ${k}`);
        const bar = el('span', null, 'bar'); bar.style.width = `${((A[k][n] || 0) / max) * 100}%`;
        line.append(el('span', label, 'who'), bar, el('span', w(A[k][n] || 0), 'v'));
        bars.appendChild(line);
      });
      row.append(nm, bars, el('span', pp((A.team[n] || 0) - (A.model[n] || 0)), `diff ${cls((A.team[n] || 0) - (A.model[n] || 0))}`));
      box.appendChild(row);
    });
    $('active-share').textContent = `모델과 다른 비중 ${nf(1).format(activeShare())}%`;
  }

  /* ---------- 보유 종목 ---------- */
  function holdingRows() {
    const t = state.t, rows = (t.current ? t.current.holdings : []).slice();
    if (state.view === 'all') {
      Object.entries(t.model.weights).forEach(([s, mw]) => {
        if (rows.some((r) => r.symbol === s)) return;
        const info = t.catalog[s] || { name: s, asset_class: '', currency: '' };
        rows.push({ symbol: s, name: info.name, asset_class: info.asset_class, currency: info.currency, weight: 0, model_weight: mw, votes: 0, member_weights: {}, opinions: [] });
      });
    }
    return rows.sort((a, b) => b.weight - a.weight || b.model_weight - a.model_weight);
  }

  function renderHoldings() {
    const mem = state.t.members || [];
    const head = $('h-head'); head.replaceChildren();
    ['종목', '산업', '지역', '팀 비중', '제안 평균', '모델', '차이', '득표', '편입 회의', '편입 후(원화)', '이번 주', '기여도'].forEach((h, i) => {
      head.appendChild(el('th', h, i >= 3 ? 'num' : ''));
    });
    const tb = $('h-body'); tb.replaceChildren();
    const rows = holdingRows();
    $('h-count').textContent = `${rows.filter((r) => r.weight > 0).length}종목${state.t.current && state.t.current.cash > 0 ? ` + 현금 ${w(state.t.current.cash)}` : ''}`;
    const maxW = Math.max(1, ...rows.map((r) => Math.max(r.weight, r.model_weight)));
    rows.forEach((r) => {
      const tr = el('tr'); tr.tabIndex = 0;
      if (!r.weight) tr.classList.add('exited');
      const td = (c, k) => { const e = el('td', null, k); if (c instanceof Node) e.appendChild(c); else e.textContent = c; tr.appendChild(e); return e; };
      const nm = el('div'); nm.append(el('div', r.name, 'nm'), el('div', r.symbol, 'sym')); td(nm);
      const info = state.t.catalog[r.symbol] || {};
      const sector = r.sector || info.sector || '기타', region = r.region || info.region || '';
      const chip = el('span', null, 'chip'); const ci = el('i'); ci.style.background = sectorColor(sector); chip.append(ci, sector); td(chip);
      td(region || '—', 'muted');
      const wc = el('span', null, 'bar-cell'); const mini = el('span', null, 'mini'); const mi = el('i'); mi.style.width = `${(r.weight / maxW) * 100}%`; mini.appendChild(mi); wc.append(mini, el('b', w(r.weight))); td(wc, 'num');
      td(w(r.avg_weight), 'num muted');
      td(w(r.model_weight), 'num muted');
      td(pp(r.weight - r.model_weight), `num ${cls(r.weight - r.model_weight)}`);
      td(r.votes ? `${r.votes}/${mem.length}` : '—', 'num');
      td(r.entry_meeting || '—', 'num');
      td(pct(r.ret_krw), `num ${cls(r.ret_krw)}`);
      td(pct(r.period_ret), `num ${cls(r.period_ret)}`);
      td(ok(r.contribution) ? pp(r.contribution * 100, 2) : '—', `num ${cls(r.contribution)}`);
      tr.addEventListener('click', () => openDrawer(r));
      tr.addEventListener('keydown', (e) => { if (e.key === 'Enter') openDrawer(r); });
      tb.appendChild(tr);
    });
  }

  function openDrawer(r) {
    $('td-sub').textContent = `${r.asset_class || ''} · ${r.symbol}`;
    $('td-title').textContent = r.name;
    $('t-drawer').hidden = false; // 차트 글자 폭을 재려면 먼저 보여야 함
    const st = $('td-stats'); st.replaceChildren();
    const stat = (label, v, c) => { const d = el('div', null, 'd-stat'); d.append(el('div', label, 'label'), el('div', v, 'value ' + (c || ''))); st.appendChild(d); };
    stat('팀 비중 / 모델', `${w(r.weight)} / ${w(r.model_weight)}`);
    stat('득표', r.votes ? `${r.votes}명` : '—');
    stat(`편입가 (${r.entry_base || '—'})`, `${price(r.entry_price, r.currency)} ${r.currency || ''}`);
    stat('현재가', `${price(r.last_price, r.currency)} ${r.currency || ''}`);
    stat('편입 후 (현지)', pct(r.ret_local), cls(r.ret_local));
    stat('편입 후 (원화)', pct(r.ret_krw), cls(r.ret_krw));
    const H = (state.prices && state.prices.series[r.symbol] && state.prices.series[r.symbol].history) || [];
    const from = r.entry_base ? new Date(new Date(r.entry_base).getTime() - 60 * 864e5).toISOString().slice(0, 10) : H.length ? H[Math.max(0, H.length - 120)][0] : '';
    const pts = H.filter((p) => p[0] >= from);
    Charts.lineChart($('td-chart'), {
      series: [{ name: r.name, color: CLASS_COLORS[r.asset_class] || COLORS.team, points: pts }], height: 220,
      refLine: r.entry_price, markers: r.entry_base ? [{ date: r.entry_base, label: '편입' }] : [], label: `${r.name} 가격 추이`,
      yFormat: (v) => price(v, r.currency), emptyText: '가격 데이터가 없습니다',
    });
    const ops = $('td-ops'); ops.replaceChildren();
    ops.appendChild(el('h3', `제안 의견 ${r.votes ? `(${r.votes}표)` : ''}`, 'ops-title'));
    const list = el('div', null, 'ops');
    const entries = Object.entries(r.member_weights || {}).sort((a, b) => b[1] - a[1]);
    if (!entries.length) list.appendChild(el('p', '이 종목을 제안한 사람이 없습니다 (모델 포트 종목).', 'muted small'));
    entries.forEach(([id, v], i) => {
      const o = (r.opinions || []).find((x) => x.member === id);
      const card = el('div', null, 'op');
      const who = el('div', null, 'op-who');
      who.append(el('b', `의견 ${i + 1}`), el('span', `${nf(1).format(v)}% 제안`, 'muted small'));
      card.append(who, el('p', o ? o.text : '(의견 없음)'));
      list.appendChild(card);
    });
    ops.appendChild(list);
    const tl = el('div', null, 'muted small'); tl.textContent = weightHistory(r.symbol); ops.appendChild(tl);
    $('t-drawer').querySelector('.btn').focus();
  }

  function weightHistory(sym) {
    const parts = state.t.meetings.map((m) => `${m.date.slice(5)} ${w(m.weights[sym] || 0)}`);
    return `회의별 팀 비중: ${parts.join(' → ')}`;
  }

  /* ---------- 팀원·주간 ---------- */
  function renderLeaderboard() {
    const t = state.t, tb = $('lb').querySelector('tbody'); tb.replaceChildren();
    const head = el('tr'); ['이름', '첫 제안', '누적', '같은 기간 팀', '이번 주', '종목 수'].forEach((h, i) => head.appendChild(el('th', h, i ? 'num' : ''))); tb.appendChild(head);
    const last = t.meetings[t.meetings.length - 1];
    const rows = (t.members || []).map((m) => {
      const pts = (t.series.members || {})[m.id];
      if (!pts || !pts.length) return { m, none: true };
      const start = pts[0][0];
      const cur = t.weekly[t.weekly.length - 1] || {};
      const lastProp = t.meetings.slice().reverse().find((x) => x.proposals[m.id]);
      return { m, start, cum: ret(pts, start, t.last_date), team: ret(t.series.team, start, t.last_date),
        week: cur.members ? cur.members[m.id] : null, n: lastProp ? lastProp.proposals[m.id].length : 0, fresh: last && last.submitted.includes(m.id) };
    }).sort((a, b) => (b.cum ?? -9) - (a.cum ?? -9));
    rows.forEach((r) => {
      const tr = el('tr');
      const who = el('td'); const dot = el('i', null, 'dot'); dot.style.background = r.m.color || '#999'; who.append(dot, el('b', r.m.name)); tr.appendChild(who);
      if (r.none) { const e = el('td', '아직 제안 없음', 'muted'); e.colSpan = 5; tr.appendChild(e); tb.appendChild(tr); return; }
      [[r.start, ''], [pct(r.cum), cls(r.cum)], [pct(r.team), cls(r.team)], [pct(r.week), cls(r.week)], [`${r.n}${r.fresh ? '' : ' (직전)'}`, '']]
        .forEach(([v, c]) => tr.appendChild(el('td', v, `num ${c}`)));
      tb.appendChild(tr);
    });
  }

  /* ---------- 개인 포트폴리오 ---------- */
  function renderPersonal() {
    const t = state.t, P = t.personal || {}, mem = (t.members || []).filter((m) => P[m.id]);
    if (!state.pmember || !P[state.pmember]) state.pmember = mem.length ? mem[0].id : null;
    const tabs = $('p-tabs'); tabs.replaceChildren();
    mem.forEach((m) => { const b = el('button', m.name); b.dataset.id = m.id; b.setAttribute('role', 'tab'); b.classList.toggle('on', m.id === state.pmember); tabs.appendChild(b); });
    const head = $('p-head'), tb = $('p-tbl').querySelector('tbody');
    [head, tb, $('p-region'), $('p-sector')].forEach((n) => n.replaceChildren());
    renderRanking(); renderLeaderboard(); renderPersonalChart();
    if (!state.pmember) { head.appendChild(el('p', '아직 개인 제안이 없습니다.', 'muted')); return; }
    const m = member(state.pmember), p = P[state.pmember];
    const stocks = p.picks.reduce((x, r) => x + r.weight, 0);
    const inTeam = p.picks.filter((r) => r.in_team).length;
    $('p-sub').textContent = `${p.submitted || '—'} 제안 기준`;
    const dot = el('i', null, 'dot'); dot.style.background = m.color || '#999';
    const title = el('div', null, 'p-title'); title.append(dot, el('b', m.name), el('b', pct(p.cum_ret), `p-ret ${cls(p.cum_ret)}`), el('span', `${p.since || '—'} 종가부터 · ${p.picks.length}종목 · 주식 ${nf(1).format(stocks)}% · 현금 ${nf(1).format(p.cash || 0)}% · 팀 포트에 남은 종목 ${inTeam}/${p.picks.length}`, 'muted small'));
    head.appendChild(title);

    const lk = state.rk && state.rk !== 'live' ? state.rk : '1개월';
    const hr = el('tr'); ['종목', '비중', '산업', '지역', '팀 반영', `기준가 (${p.base ? p.base.slice(5) : '—'})`, '현재가', '제안 후', '기여도', `${lk} 전 샀다면`, '의견']
      .forEach((h, i) => hr.appendChild(el('th', h, [1, 5, 6, 7, 8, 9].includes(i) ? 'num' : ''))); tb.appendChild(hr);
    p.picks.slice().sort((a, b) => b.weight - a.weight).forEach((r) => {
      const tr = el('tr');
      const nm = el('td'); nm.append(el('div', r.name, 'nm'), el('div', r.symbol, 'sym')); tr.appendChild(nm);
      tr.appendChild(el('td', w(r.weight), 'num'));
      const sc = el('td'); const chip = el('span', null, 'chip'); const ci = el('i'); ci.style.background = sectorColor(r.sector); chip.append(ci, r.sector); sc.appendChild(chip); tr.appendChild(sc);
      tr.appendChild(el('td', r.region, 'muted'));
      tr.appendChild(el('td', r.in_team ? '편입' : '탈락', r.in_team ? 'up' : 'muted'));
      tr.appendChild(el('td', price(r.base_price, r.currency), 'num muted'));
      tr.appendChild(el('td', price(r.last_price, r.currency), 'num'));
      tr.appendChild(el('td', pct(r.period_ret), `num ${cls(r.period_ret)}`));
      tr.appendChild(el('td', ok(r.contribution) ? pp(r.contribution * 100, 2) : '—', `num ${cls(r.contribution)}`));
      const lv = r.lookback ? r.lookback[lk] : null;
      tr.appendChild(el('td', ok(lv) ? pct(lv) : '상장 전', `num ${ok(lv) ? cls(lv) : 'muted'}`));
      tr.appendChild(el('td', r.opinion || '', 'op-cell'));
      tb.appendChild(tr);
    });
    if (p.cash > 0.005) {
      const tr = el('tr', null, 'cash-row');
      tr.append(el('td', '현금'), el('td', w(p.cash), 'num'), el('td', '—', 'muted'), el('td', '—', 'muted'));
      for (let i = 0; i < 7; i += 1) tr.appendChild(el('td', '', ''));
      tb.appendChild(tr);
    }
    const B = p.breakdown || {};
    $('p-region').append(stackBar(m.name, B.region || {}, REGION_ORDER, (k) => REGION_COLORS[k] || '#999'),
      stackBar('팀', (t.breakdown.team || {}).region || {}, REGION_ORDER, (k) => REGION_COLORS[k] || '#999'));
    cmpRows($('p-sector'), B.sector || {}, (t.breakdown.team || {}).sector || {}, sectorColor, ['개인', '팀']);
  }

  /** 팀원 수익률 비교: 실제(제안 후) 또는 지금 제안을 과거에 샀다면(가정) */
  function renderRanking() {
    const t = state.t, P = t.personal || {}, L = t.lookback || {};
    const labels = Object.keys((Object.values(P)[0] || {}).lookback || {});
    const since = Object.values(P).map((x) => x.since).filter(Boolean).sort()[0];
    const elapsed = !!since && since < t.last_date;
    if (!state.rk) state.rk = elapsed ? 'live' : (labels[0] || 'live');
    const seg = $('rk-period'); seg.replaceChildren();
    [['live', '제안 후 실제'], ...labels.map((l) => [l, `${l} 전 샀다면`])].forEach(([k, label]) => {
      const b = el('button', label); b.dataset.k = k; b.classList.toggle('on', k === state.rk); seg.appendChild(b);
    });
    const live = state.rk === 'live';
    const val = (x) => (live ? x.cum_ret : (x.lookback && x.lookback[state.rk] ? x.lookback[state.rk].ret : null));
    const rows = (t.members || []).filter((m) => P[m.id]).map((m) => ({ id: m.id, name: m.name, color: m.color, v: val(P[m.id]),
      missing: live ? [] : ((P[m.id].lookback || {})[state.rk] || {}).missing || [] }));
    const teamV = live ? ret(t.series.team, rows.length ? P[rows[0].id].since || t.start : t.start, t.last_date) : (L.team && L.team[state.rk] ? L.team[state.rk].ret : null);
    const modelV = live ? ret(t.series.model, rows.length ? P[rows[0].id].since || t.start : t.start, t.last_date) : (L.model && L.model[state.rk] ? L.model[state.rk].ret : null);
    const all = [...rows, { id: '_team', name: '팀 포트', color: COLORS.team, v: teamV, ref: true }, { id: '_model', name: '모델 포트', color: COLORS.model, v: modelV, ref: true }]
      .sort((a, b) => (b.v ?? -9) - (a.v ?? -9));
    const max = Math.max(0.001, ...all.map((r) => Math.abs(r.v || 0)));
    const box = $('rk-box'); box.replaceChildren();
    let rank = 0;
    all.forEach((r) => {
      const row = el('div', null, 'rk-row' + (r.ref ? ' ref' : '') + (r.id === state.pmember ? ' sel' : ''));
      if (!r.ref) rank += 1;
      row.appendChild(el('span', r.ref ? '' : String(rank), 'rank'));
      const nm = el('span', null, 'rk-name'); const d = el('i', null, 'dot'); d.style.background = r.color || '#999'; nm.append(d, r.name); row.appendChild(nm);
      const track = el('div', null, 'rk-track'); const bar = el('i');
      const v = r.v || 0; bar.style.width = `${(Math.abs(v) / max) * 50}%`;
      bar.style.left = v >= 0 ? '50%' : `${50 - (Math.abs(v) / max) * 50}%`;
      bar.style.background = r.color || '#999';
      track.appendChild(bar); row.appendChild(track);
      row.appendChild(el('b', pct(r.v), `rk-v ${cls(r.v)}`));
      if (r.missing && r.missing.length) row.title = `${r.missing.join(', ')}: 그 시점 시세 없음(현금으로 계산)`;
      if (!r.ref) { row.classList.add('click'); row.addEventListener('click', () => { state.pmember = r.id; renderPersonal(); }); }
      box.appendChild(row);
    });
    const miss = rows.filter((r) => r.missing.length).map((r) => `${r.name}: ${r.missing.join(', ')}`);
    $('rk-sub').textContent = live ? `${since || '—'} 종가 → ${t.last_date || '—'} 종가 · 원화` : `${state.rk} 전 종가 → ${t.last_date} 종가 · 원화 · 가정`;
    $('rk-note').textContent = live
      ? (elapsed ? '각자 제안한 비중대로 가상 운용한 실제 수익률입니다. 이름을 누르면 아래에서 그 사람의 포트를 봅니다.'
        : `${fillText(t.meetings[t.meetings.length - 1])} 이후 아직 새 종가가 없어 모두 0%입니다. 다음 시세 업데이트부터 실제 수익률이 쌓입니다. 그동안은 위의 기간 버튼으로 "지금 제안을 그때 샀다면"을 비교해 보세요.`)
      : `가정 비교: 지금 제안한 종목·비중을 ${state.rk} 전 종가에 사서 그대로 들고 있었다면의 수익률입니다(현금 0%). 실제 성과가 아니라 종목 선택의 최근 흐름을 보는 참고용입니다.${miss.length ? ` 그 시점에 상장 전이던 종목은 현금으로 계산 — ${miss.join(' / ')}` : ''}`;
  }

  function renderPersonalChart() {
    if (state.page !== 'personal') return;
    const t = state.t, S = t.series, from = t.start;
    const series = [{ name: '팀 포트폴리오', color: COLORS.team, width: 3, points: rebase(S.team, from) }];
    Object.entries(S.members || {}).forEach(([id, pts]) => {
      const m = member(id);
      series.push({ name: m.name, color: m.color || '#999', width: id === state.pmember ? 2.6 : 1.4, dash: id === state.pmember ? '' : '3 3', points: rebase(pts, from) });
    });
    const thin = series.every((x) => x.points.length <= 1);
    Charts.lineChart($('p-chart'), {
      series: thin ? [] : series, refLine: 0, height: 260, label: '개인 제안 포트 누적 수익률',
      yFormat: (v) => `${v > 0 ? '+' : ''}${v.toFixed(1)}%`,
      emptyText: '첫 제안 다음 거래일 종가부터 수익률 선이 그려집니다.',
    });
    const lg = $('p-legend'); lg.replaceChildren();
    series.forEach((x) => {
      const v = x.points.length ? x.points[x.points.length - 1][1] / 100 : null;
      const sp = el('span'); const i = el('i'); i.style.background = x.color;
      sp.append(i, `${x.name} `, el('b', pct(v), cls(v))); lg.appendChild(sp);
    });
  }

  function renderWeekly() {
    const t = state.t, tb = $('wk').querySelector('tbody'); tb.replaceChildren();
    const head = el('tr'); ['회의', '기간', '팀', '모델', '초과', t.benchmarks.kospi, 'S&P500'].forEach((h, i) => head.appendChild(el('th', h, i > 1 ? 'num' : ''))); tb.appendChild(head);
    t.weekly.slice().reverse().forEach((r) => {
      const tr = el('tr');
      const ex = ok(r.team) && ok(r.model) ? (r.team - r.model) * 100 : null;
      tr.append(el('td', r.meeting), el('td', `${r.from.slice(5)} → ${r.to.slice(5)}`, 'muted'));
      [[pct(r.team), cls(r.team), true], [pct(r.model), cls(r.model)], [pp(ex, 2), cls(ex)], [pct(r.kospi), cls(r.kospi)], [pct(r.spx), cls(r.spx)]]
        .forEach(([v, c, b]) => { const e = el('td', null, `num ${c}`); e.appendChild(b ? el('b', v) : document.createTextNode(v)); tr.appendChild(e); });
      tb.appendChild(tr);
    });
  }

  /* ---------- 이벤트 ---------- */
  document.addEventListener('click', (e) => { if (e.target.closest('[data-close]')) $('t-drawer').hidden = true; });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') $('t-drawer').hidden = true; });
  $('t-period').addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return;
    state.period = b.dataset.p; $('t-period').querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === b)); renderChart();
  });
  $('h-view').addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return;
    state.view = b.dataset.v; $('h-view').querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === b)); renderHoldings();
  });
  $('page-tabs').addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return;
    state.page = b.dataset.page;
    $('page-tabs').querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === b));
    $('page-team').hidden = state.page !== 'team'; $('page-personal').hidden = state.page !== 'personal';
    if (state.t) (state.page === 'team' ? renderChart : renderPersonalChart)();
  });
  $('rk-period').addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return;
    state.rk = b.dataset.k; renderPersonal();
  });
  $('p-tabs').addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return;
    state.pmember = b.dataset.id; renderPersonal();
  });
  $('m-pick').addEventListener('change', (e) => { state.meeting = e.target.value; renderMeeting(); });
  $('btn-rebuild').addEventListener('click', async () => {
    try {
      const r = await fetch('api/team/build', { method: 'POST' }).then((x) => x.json());
      if (!r.ok) throw new Error(r.error);
      toast(`다시 통합했습니다 (회의 ${r.meetings}회${r.warnings.length ? `, 확인 필요 ${r.warnings.length}건` : ''})`);
      load();
    } catch (err) { toast(err.message || '통합 실패'); }
  });
  let rt; window.addEventListener('resize', () => { clearTimeout(rt); rt = setTimeout(() => state.t && (state.page === 'team' ? renderChart() : renderPersonalChart()), 150); });

  load();
})();
