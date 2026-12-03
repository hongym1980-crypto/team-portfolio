/* 포트폴리오 대시보드 화면 */
(function () {
  const C = window.Calc;
  const $ = (id) => document.getElementById(id);
  const state = { holdings: [], prices: { series: {} }, meta: {}, cfg: { ...C.DEFAULT_CFG }, server: false,
    filter: { cls: '', status: '보유', q: '' }, sort: { k: 'target_weight', asc: false }, period: 'all',
    positions: [], sum: null, openId: null, editId: null };

  /* ---------- 서식 ---------- */
  const nf = (d) => new Intl.NumberFormat('ko-KR', { maximumFractionDigits: d, minimumFractionDigits: d });
  const pct = (v, d = 2) => (v == null || !isFinite(v) ? '—' : `${v > 0 ? '+' : ''}${nf(d).format(v * 100)}%`);
  const pp = (v) => (v == null || !isFinite(v) ? '—' : `${v > 0 ? '+' : ''}${nf(1).format(v)}%p`);
  const cls = (v) => (v == null || !isFinite(v) || Math.abs(v) < 1e-9 ? '' : v > 0 ? 'up' : 'down');
  function won(v, signed) {
    if (v == null || !isFinite(v)) return '—';
    const s = signed && v > 0 ? '+' : v < 0 ? '−' : '';
    const a = Math.abs(v);
    if (a >= 1e8) return `${s}${nf(2).format(a / 1e8)}억원`;
    if (a >= 1e4) return `${s}${nf(0).format(a / 1e4)}만원`;
    return `${s}${nf(0).format(a)}원`;
  }
  const price = (v, cur) => (v == null ? '—' : cur === 'KRW' ? nf(0).format(v) : nf(v >= 1000 ? 1 : 2).format(v));
  const text = (tag, t, className) => { const e = document.createElement(tag); if (className) e.className = className; e.textContent = t; return e; };

  function toast(msg) {
    const t = $('toast'); t.textContent = msg; t.hidden = false;
    clearTimeout(toast.timer); toast.timer = setTimeout(() => { t.hidden = true; }, 3200);
  }

  /* ---------- 서버 ---------- */
  async function api(path, body) {
    const res = await fetch(path, body === undefined ? {} : {
      method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(body) });
    const data = await res.json().catch(() => ({}));
    if (!res.ok || data.ok === false) throw new Error(data.error || `요청 실패 (${res.status})`);
    return data;
  }

  async function load() {
    try {
      const d = await api('/api/data');
      Object.assign(state, { holdings: d.holdings || [], prices: d.prices || { series: {} }, meta: d.meta || {},
        cfg: { ...C.DEFAULT_CFG, ...(d.config || {}) }, server: true });
      $('offline').hidden = true;
    } catch (e) {
      state.server = false;
      $('offline').hidden = false;
      await loadStatic();
    }
    document.documentElement.dataset.color = state.cfg.price_color === 'kr' ? 'kr' : 'global';
    $('btn-color').textContent = `색상: ${state.cfg.price_color === 'kr' ? '국내(상승 빨강)' : '글로벌(상승 녹색)'}`;
    ['btn-add', 'btn-update', 'btn-settings'].forEach((id) => { $(id).disabled = !state.server; });
    render();
    if (state.meta.running) pollUpdate();
  }

  /** 서버 없이(GitHub Pages 등) 열었을 때: 저장소의 JSON 파일을 직접 읽어 읽기 전용으로 표시 */
  async function loadStatic() {
    const get = (p) => fetch(p, { cache: 'no-store' }).then((r) => (r.ok ? r.json() : null)).catch(() => null);
    const [holdings, prices, meta, cfg] = await Promise.all(
      ['data/holdings.json', 'data/prices.json', 'data/meta.json', 'config.json'].map(get));
    if (!holdings) return;
    Object.assign(state, { holdings, prices: prices || { series: {} }, meta: meta || {},
      cfg: { ...C.DEFAULT_CFG, ...(cfg || {}) } });
    $('offline').textContent = '읽기 전용 화면입니다. 편입·편출은 팀 회의 후 저장소의 data/holdings.json 또는 로컬 실행(포트폴리오 실행.bat)으로 반영합니다.';
  }

  async function saveHoldings(list, msg) {
    const r = await api('/api/holdings', list);
    state.holdings = r.holdings;
    render();
    toast(msg || '저장했습니다');
  }

  async function runUpdate(symbol) {
    try {
      const r = await api('/api/update', symbol ? { symbol } : {});
      toast(r.message);
      pollUpdate();
    } catch (e) { toast(e.message); }
  }

  function pollUpdate() {
    $('btn-update').disabled = true; $('btn-update').textContent = '업데이트 중…';
    const tick = async () => {
      try {
        const m = await api('/api/status');
        if (m.running || m.status === 'running') { setTimeout(tick, 1500); return; }
        $('btn-update').textContent = '시세 업데이트';
        await load();
        toast(m.message || '시세를 업데이트했습니다');
      } catch (e) { $('btn-update').textContent = '시세 업데이트'; $('btn-update').disabled = false; }
    };
    setTimeout(tick, 1200);
  }

  /* ---------- 렌더 ---------- */
  function render() {
    state.positions = state.holdings.map((h) => C.position(h, state.prices, state.cfg));
    state.sum = C.summarize(state.positions, state.cfg);
    const m = state.meta;
    $('updated').textContent = m.last_update
      ? `시세 기준 ${new Date(m.last_update).toLocaleString('ko-KR', { dateStyle: 'medium', timeStyle: 'short' })} · ${m.message || ''}`
      : '시세 업데이트 전';
    renderAlerts(); renderKpis(); renderPerf(); renderAlloc(); renderClassFilter(); renderTable();
    if (state.openId) openDrawer(state.openId, true);
  }

  function renderAlerts() {
    const box = $('alerts'); box.replaceChildren();
    C.alerts(state.positions, state.sum, state.cfg, state.meta).slice(0, 12).forEach((a) => {
      const b = document.createElement('button'); b.type = 'button'; b.className = `alert ${a.level}`;
      b.append(document.createElement('i'), text('b', a.text), text('span', `· ${a.act}`, 'muted'));
      b.addEventListener('click', () => {
        if (a.id) openDrawer(a.id);
        else if (a.cls) setClass(a.cls);
        else if (a.update && state.server) runUpdate();
      });
      box.appendChild(b);
    });
  }

  function kpi(label, value, sub, valueCls, hero) {
    const k = document.createElement('div'); k.className = 'kpi' + (hero ? ' hero' : '');
    k.append(text('span', label, 'label'), text('span', value, 'value ' + (valueCls || '')));
    const s = document.createElement('span'); s.className = 'sub';
    (Array.isArray(sub) ? sub : [sub]).forEach((part) => s.append(typeof part === 'string' ? document.createTextNode(part) : part));
    k.appendChild(s);
    return k;
  }

  function renderKpis() {
    const s = state.sum, box = $('kpis'); box.replaceChildren();
    const kospi = benchReturn('^KS11', false), spx = benchReturn('^GSPC', true);
    const cmp = (b, name) => {
      if (b == null || s.ret == null) return document.createTextNode(`${name} — `);
      return text('span', `${name} 대비 ${pp((s.ret - b) * 100)}  `, cls(s.ret - b));
    };
    box.append(
      kpi('평가금액', won(s.value), `투자원금 ${won(s.cost)}`, '', true),
      kpi(`편입 후 수익률 (원화)`, pct(s.ret), [cmp(kospi, '코스피'), cmp(spx, 'S&P500')], cls(s.ret)),
      kpi('최근 거래일 변동', pct(s.d1), `${lastMarketDate() || '—'} 종가, 전일 대비`, cls(s.d1)),
      kpi('평가손익', won(s.pnl, true), `실현손익 ${won(s.realized, true)}`, cls(s.pnl)),
      bestWorst(s),
      kpi('보유 종목', `${s.held.length}개`, `목표 비중 합계 ${nf(1).format(s.targetSum)}%${s.missing.length ? ` · 시세 없음 ${s.missing.length}` : ''}`)
    );
  }

  function bestWorst(s) {
    if (!s.best || Math.abs(s.best.retKRW - s.worst.retKRW) < 1e-9) {
      return kpi('최고 / 최저', '—', '편입 다음 거래일부터 계산합니다');
    }
    const short = (p) => p.h.name.split(' (')[0];
    return kpi('최고 / 최저', short(s.best), [text('span', pct(s.best.retKRW, 1), cls(s.best.retKRW)),
      ` · 최저 ${short(s.worst)} `, text('span', pct(s.worst.retKRW, 1), cls(s.worst.retKRW))]);
  }

  function lastMarketDate() {
    const d = state.sum.valued.map((p) => p.lastDate).filter(Boolean).sort();
    return d.length ? d[d.length - 1] : null;
  }

  function benchReturn(sym, inKRW) {
    const s = state.sum;
    if (!s.startDate) return null;
    const pts = C.benchmarkHistory(state.prices, sym, [s.startDate, todayStr()], inKRW);
    return pts.length >= 2 ? pts[pts.length - 1][1] / 100 : pts.length === 1 ? 0 : null;
  }
  const todayStr = () => new Date(Date.now() - new Date().getTimezoneOffset() * 6e4).toISOString().slice(0, 10);

  function renderPerf() {
    const s = state.sum;
    const port = C.portfolioHistory(state.positions, state.prices, s.startDate);
    const dates = port.map((p) => p[0]);
    let from = s.startDate;
    if (state.period !== 'all' && dates.length) {
      const d = new Date(); d.setDate(d.getDate() - Number(state.period));
      const cut = d.toISOString().slice(0, 10);
      from = dates.find((x) => x >= cut) || dates[dates.length - 1];
      if (from < s.startDate) from = s.startDate;
    }
    const series = [
      { name: '내 포트폴리오', color: '#F58220', width: 2.6, points: C.rebase(port, from) },
      { name: '코스피', color: '#2F6DB5', points: C.rebase(C.benchmarkHistory(state.prices, '^KS11', dates, false), from) },
      { name: 'S&P 500(원화)', color: '#8C9BAD', dash: '5 4', points: C.rebase(C.benchmarkHistory(state.prices, '^GSPC', dates, true), from) },
    ];
    const one = series[0].points.length <= 1;
    Charts.lineChart($('perf-chart'), {
      series: one ? [] : series, refLine: 0, label: '편입 후 누적 수익률 비교',
      yFormat: (v) => `${v > 0 ? '+' : ''}${v.toFixed(1)}%`,
      emptyText: s.startDate ? `${s.startDate} 편입 기준으로 추적을 시작했습니다. 다음 거래일 종가부터 수익률 선이 그려집니다.` : '편입한 종목이 없습니다',
    });
    const lg = $('perf-legend'); lg.replaceChildren();
    series.forEach((x) => {
      const last = x.points.length ? x.points[x.points.length - 1][1] / 100 : null;
      const sp = document.createElement('span'); const i = document.createElement('i'); i.style.background = x.color;
      sp.append(i, `${x.name} `, text('b', pct(last), cls(last)));
      lg.appendChild(sp);
    });
  }

  function renderAlloc() {
    const box = $('alloc'); box.replaceChildren();
    const s = state.sum;
    const max = Math.max(1, ...s.classes.map((c) => Math.max(c.cur, c.target)));
    s.classes.forEach((c) => {
      const row = document.createElement('div'); row.className = 'alloc-row'; row.tabIndex = 0;
      const nm = document.createElement('div'); nm.className = 'alloc-name';
      const sw = document.createElement('i'); sw.style.background = C.CLASS_COLORS[c.name] || '#999';
      nm.append(sw, c.name);
      const bars = document.createElement('div'); bars.className = 'alloc-bars';
      const cur = document.createElement('div'); cur.className = 'cur'; cur.style.width = `${(c.cur / max) * 100}%`; cur.style.background = C.CLASS_COLORS[c.name] || '#999';
      const tgt = document.createElement('div'); tgt.className = 'tgt'; tgt.style.left = `calc(${(c.target / max) * 100}% - 1px)`; tgt.title = `목표 ${c.target}%`;
      bars.append(cur, tgt);
      const v = document.createElement('div'); v.className = 'alloc-val';
      const level = Math.abs(c.drift) >= state.cfg.class_drift_alert_pp ? 'bad' : Math.abs(c.drift) >= state.cfg.class_drift_alert_pp / 2 ? 'warn' : 'ok';
      v.append(text('b', `${nf(1).format(c.cur)}%`), document.createTextNode(` / ${nf(1).format(c.target)}% `), text('span', pp(c.drift), `pill ${level}`));
      row.append(nm, bars, v);
      row.addEventListener('click', () => setClass(c.name));
      row.addEventListener('keydown', (e) => { if (e.key === 'Enter') setClass(c.name); });
      box.appendChild(row);
    });
    box.appendChild(text('p', '막대는 현재 비중, 검은 눈금은 목표 비중입니다. 행을 누르면 해당 자산군 종목만 보입니다.', 'alloc-note'));
  }

  function setClass(c) {
    state.filter.cls = state.filter.cls === c ? '' : c;
    renderClassFilter(); renderTable();
    $('holdings-card').scrollIntoView({ behavior: 'smooth', block: 'start' });
  }

  function renderClassFilter() {
    const box = $('f-class'); box.replaceChildren();
    ['', ...state.sum.classes.map((c) => c.name)].forEach((c) => {
      const b = document.createElement('button'); b.type = 'button'; b.textContent = c || '전체';
      if (state.filter.cls === c) b.className = 'on';
      b.addEventListener('click', () => { state.filter.cls = c; renderClassFilter(); renderTable(); });
      box.appendChild(b);
    });
  }

  function sortVal(p, k) {
    if (k === 'name' || k === 'asset_class' || k === 'entry_date' || k === 'target_weight') return p.h[k];
    if (k === 'entry') return p.entry.price;
    return p[k];
  }

  function renderTable() {
    const { cls: fc, status, q } = state.filter;
    const qq = q.trim().toLowerCase();
    const rows = state.positions.filter((p) => (!fc || p.h.asset_class === fc) && (!status || p.h.status === status)
      && (!qq || [p.h.name, p.h.symbol, p.h.theme, p.h.asset_class].join(' ').toLowerCase().includes(qq)));
    const { k, asc } = state.sort;
    rows.sort((a, b) => {
      const x = sortVal(a, k), y = sortVal(b, k);
      if (x == null) return 1; if (y == null) return -1;
      return (x > y ? 1 : x < y ? -1 : 0) * (asc ? 1 : -1);
    });
    document.querySelectorAll('#tbl th').forEach((th) => {
      th.classList.toggle('sorted', th.dataset.k === k); th.classList.toggle('asc', th.dataset.k === k && asc);
    });
    $('count').textContent = `${rows.length}개`;
    const tb = $('tbody'); tb.replaceChildren();
    const maxW = Math.max(1, ...state.positions.map((p) => p.h.target_weight || 0));
    rows.forEach((p) => {
      const tr = document.createElement('tr'); tr.tabIndex = 0;
      const r = p.retKRW == null ? null : p.retKRW * 100;
      if (p.h.status === '편출') tr.classList.add('exited');
      else if (r != null && r <= state.cfg.loss_alert_pct) tr.classList.add('flag-bad');
      else if ((p.drift != null && Math.abs(p.drift) >= state.cfg.drift_alert_pp) || !p.ok) tr.classList.add('flag-warn');
      else if (r != null && r >= state.cfg.gain_alert_pct) tr.classList.add('flag-ok');
      const td = (content, c) => { const e = document.createElement('td'); if (c) e.className = c; if (content instanceof Node) e.appendChild(content); else e.textContent = content; tr.appendChild(e); return e; };
      const nameCell = document.createElement('div');
      nameCell.append(text('div', p.h.name, 'nm'), text('div', `${p.h.symbol}${p.h.status === '편출' ? ` · 편출 ${p.h.exit_date}` : ''}`, 'sym'));
      td(nameCell);
      const chip = document.createElement('span'); chip.className = 'chip';
      const ci = document.createElement('i'); ci.style.background = C.CLASS_COLORS[p.h.asset_class] || '#999';
      chip.append(ci, p.h.asset_class); td(chip);
      td(p.h.entry_date, 'num');
      td(p.entry.price == null ? '—' : price(p.entry.price, p.h.currency), 'num');
      if (!p.ok) { const e = td('시세 없음', 'num'); e.classList.add('nodata'); }
      else td(price(p.last, p.h.currency), 'num');
      td(pct(p.d1), `num ${cls(p.d1)}`);
      td(pct(p.retLocal), `num ${cls(p.retLocal)}`);
      td(pct(p.retKRW), `num ${cls(p.retKRW)}`);
      td(won(p.pnl, true), `num ${cls(p.pnl)}`);
      const wcell = document.createElement('span'); wcell.className = 'bar-cell';
      const mini = document.createElement('span'); mini.className = 'mini'; const mi = document.createElement('i'); mi.style.width = `${((p.h.target_weight || 0) / maxW) * 100}%`; mini.appendChild(mi);
      wcell.append(mini, `${nf(1).format(p.h.target_weight || 0)}%`); td(wcell, 'num');
      td(p.curWeight == null ? '—' : `${nf(1).format(p.curWeight)}%`, 'num');
      const dlevel = p.drift == null ? '' : Math.abs(p.drift) >= state.cfg.drift_alert_pp ? 'warn' : '';
      td(pp(p.drift), `num ${dlevel ? 'pillish' : ''}`).style.color = dlevel ? 'var(--warn)' : '';
      tr.addEventListener('click', () => openDrawer(p.h.id));
      tr.addEventListener('keydown', (e) => { if (e.key === 'Enter') openDrawer(p.h.id); });
      tb.appendChild(tr);
    });
    if (!rows.length) {
      const tr = document.createElement('tr'); const e = document.createElement('td'); e.colSpan = 12; e.className = 'muted';
      e.textContent = state.holdings.length ? '조건에 맞는 종목이 없습니다.' : '아직 편입한 종목이 없습니다. 오른쪽 위 "+ 종목 편입"으로 첫 종목을 추가하세요.';
      tr.appendChild(e); tb.appendChild(tr);
    }
  }

  /* ---------- 상세 패널 ---------- */
  function openDrawer(id, silent) {
    const p = state.positions.find((x) => x.h.id === id);
    if (!p) { closeAll(); return; }
    state.openId = id;
    const h = p.h;
    $('d-sub').textContent = `${h.asset_class} · ${h.theme || ''} · ${h.symbol}`;
    $('d-title').textContent = h.name;
    $('drawer').hidden = false; // 차트 글자 폭을 재려면 먼저 보여야 함
    const st = $('d-stats'); st.replaceChildren();
    const stat = (label, v, c) => { const d = document.createElement('div'); d.className = 'd-stat'; d.append(text('div', label, 'label'), text('div', v, 'value ' + (c || ''))); st.appendChild(d); };
    stat(`편입가 (${h.entry_date})`, `${price(p.entry.price, h.currency)} ${h.currency}`);
    stat(h.status === '편출' ? `편출가 (${h.exit_date})` : `현재가 (${p.lastDate || '—'})`, `${price(p.last, h.currency)} ${h.currency}`);
    stat('수익률 (현지 통화)', pct(p.retLocal), cls(p.retLocal));
    stat('수익률 (원화)', pct(p.retKRW), cls(p.retKRW));
    stat('평가손익', won(p.pnl, true), cls(p.pnl));
    stat('비중 (현재 / 목표)', `${p.curWeight == null ? '—' : nf(1).format(p.curWeight)}% / ${nf(1).format(h.target_weight)}%`);
    const H = C.hist(state.prices, h.symbol);
    const from = shiftDate(h.entry_date, -60);
    const pts = H.filter((x) => x[0] >= from && (!h.exit_date || x[0] <= shiftDate(h.exit_date, 20)));
    const markers = [{ date: (C.closeOn(H, h.entry_date) || [])[0], label: '편입' }];
    if (h.exit_date) markers.push({ date: (C.closeOn(H, h.exit_date) || [])[0], label: '편출' });
    Charts.lineChart($('d-chart'), { series: [{ name: h.name, color: C.CLASS_COLORS[h.asset_class] || '#F58220', points: pts }],
      refLine: p.entry.price, markers, height: 230, label: `${h.name} 가격 추이`, yFormat: (v) => price(v, h.currency), emptyText: '시세가 없습니다. 심볼을 확인하고 시세 업데이트를 누르세요.' });
    const dl = $('d-text'); dl.replaceChildren();
    [['선정 이유', h.reason], ['향후 전망', h.outlook], ['리스크', h.risk, 'risk'], ['메모', h.memo]].forEach(([t, v, c]) => {
      if (!v) return; dl.append(text('dt', t), text('dd', v, c));
    });
    if (p.entry.auto) dl.append(text('dt', '편입가 기준'), text('dd', '편입일 종가(장중이면 직전 종가)로 자동 고정했습니다.'));
    $('d-exit').hidden = h.status === '편출' || !state.server;
    $('d-edit').disabled = $('d-del').disabled = !state.server;
    $('drawer').hidden = false;
    if (!silent) $('drawer').querySelector('[data-close].btn').focus();
  }
  function shiftDate(s, days) { const d = new Date(s + 'T00:00:00'); d.setDate(d.getDate() + days); return d.toISOString().slice(0, 10); }

  /* ---------- 입력 폼 ---------- */
  const F = { name: 'i-name', symbol: 'i-symbol', asset_class: 'i-class', currency: 'i-currency', theme: 'i-theme',
    target_weight: 'i-weight', entry_date: 'i-date', entry_price: 'i-price', quantity: 'i-qty', status: 'i-status',
    exit_date: 'i-exit-date', exit_price: 'i-exit-price', reason: 'i-reason', outlook: 'i-outlook', risk: 'i-risk', memo: 'i-memo' };

  function openForm(id, preset) {
    state.editId = id || null;
    const h = id ? state.holdings.find((x) => x.id === id) : { asset_class: '국내주식', currency: 'KRW', status: '보유', entry_date: todayStr() };
    const v = { ...h, ...(preset || {}) };
    Object.entries(F).forEach(([k, el]) => { $(el).value = v[k] == null ? '' : v[k]; });
    $('f-title').textContent = id ? (preset && preset.status === '편출' ? '편출(매도) 기록' : '종목 편집') : '종목 편입';
    $('f-err').textContent = '';
    toggleExit();
    $('drawer').hidden = true;
    $('modal').hidden = false;
    $(preset && preset.status === '편출' ? 'i-exit-date' : 'i-name').focus();
  }
  function toggleExit() { document.querySelectorAll('.exit-only').forEach((e) => { e.hidden = $('i-status').value !== '편출'; }); }

  function readForm() {
    const v = {};
    Object.entries(F).forEach(([k, el]) => { v[k] = $(el).value.trim(); });
    if (!v.name) throw new Error('종목명을 입력하세요');
    if (!v.symbol) throw new Error('심볼을 입력하세요');
    if (!/^\d{4}-\d{2}-\d{2}$/.test(v.entry_date)) throw new Error('편입일을 입력하세요');
    const w = Number(v.target_weight);
    if (v.target_weight === '' || !isFinite(w) || w < 0 || w > 100) throw new Error('목표 비중은 0~100 사이 숫자입니다');
    if (v.status === '편출' && !v.exit_date) throw new Error('편출일을 입력하세요');
    const n = (x) => (x === '' ? null : Number(x));
    ['entry_price', 'quantity', 'exit_price'].forEach((k) => { if (v[k] !== '' && !(Number(v[k]) >= 0)) throw new Error('가격·수량은 0 이상 숫자입니다'); });
    v.symbol = v.symbol.toUpperCase();
    if (/^\d{6}$/.test(v.symbol)) v.symbol += '.KS';
    v.market = /\.(KS|KQ)$/.test(v.symbol) ? 'KR' : 'US';
    return { ...v, target_weight: w, entry_price: n(v.entry_price), quantity: n(v.quantity), exit_price: n(v.exit_price),
      exit_date: v.status === '편출' ? v.exit_date : null };
  }

  async function submitForm(e) {
    e.preventDefault();
    let v;
    try { v = readForm(); } catch (err) { $('f-err').textContent = err.message; return; }
    const prev = state.editId ? state.holdings.find((x) => x.id === state.editId) : null;
    const item = prev ? { ...prev, ...v } : { ...v, id: `h${Date.now().toString(36)}` };
    if (prev && (prev.entry_date !== item.entry_date || prev.symbol !== item.symbol || prev.entry_price !== item.entry_price)) item.entry_fx = null;
    const list = prev ? state.holdings.map((x) => (x.id === prev.id ? item : x)) : [...state.holdings, item];
    try {
      await saveHoldings(list, prev ? `${item.name} 저장` : `${item.name} 편입`);
      $('modal').hidden = true;
      const needPrice = !prev || prev.symbol !== item.symbol || prev.entry_date !== item.entry_date || item.status !== prev.status;
      if (needPrice) runUpdate(item.symbol);
      openDrawer(item.id);
    } catch (err) { $('f-err').textContent = err.message; }
  }

  async function removeHolding(id) {
    const h = state.holdings.find((x) => x.id === id);
    if (!h) return;
    if (!window.confirm(`${h.name}을(를) 포트폴리오에서 삭제할까요?\n기록을 남기려면 '편출(매도)'을 쓰세요. 삭제 전 목록은 '포트폴리오 기록' 폴더에 날짜별로 백업됩니다.`)) return;
    try { await saveHoldings(state.holdings.filter((x) => x.id !== id), `${h.name} 삭제`); closeAll(); }
    catch (err) { toast(err.message); }
  }

  /* ---------- 설정 ---------- */
  const S = { base_amount: 's-base', loss_alert_pct: 's-loss', gain_alert_pct: 's-gain', drift_alert_pp: 's-drift',
    class_drift_alert_pp: 's-cdrift', move_alert_pct: 's-move' };
  function openSettings() { Object.entries(S).forEach(([k, el]) => { $(el).value = state.cfg[k]; }); $('settings').hidden = false; }
  async function saveSettings(e) {
    e.preventDefault();
    const body = {};
    for (const [k, el] of Object.entries(S)) {
      const n = Number($(el).value);
      if (!isFinite(n) || $(el).value === '') { toast('설정값은 숫자여야 합니다'); return; }
      body[k] = n;
    }
    try { const r = await api('/api/config', body); state.cfg = { ...state.cfg, ...r.config }; $('settings').hidden = true; render(); toast('설정을 저장했습니다'); }
    catch (err) { toast(err.message); }
  }

  function closeAll() { $('drawer').hidden = true; $('modal').hidden = true; $('settings').hidden = true; state.openId = null; }

  /* ---------- 이벤트 ---------- */
  document.addEventListener('click', (e) => { if (e.target.closest('[data-close]')) closeAll(); });
  document.addEventListener('keydown', (e) => { if (e.key === 'Escape') closeAll(); });
  $('btn-add').addEventListener('click', () => openForm());
  $('btn-update').addEventListener('click', () => runUpdate());
  $('btn-settings').addEventListener('click', openSettings);
  $('btn-color').addEventListener('click', async () => {
    const next = state.cfg.price_color === 'kr' ? 'global' : 'kr';
    state.cfg.price_color = next;
    document.documentElement.dataset.color = next;
    $('btn-color').textContent = `색상: ${next === 'kr' ? '국내(상승 빨강)' : '글로벌(상승 녹색)'}`;
    if (state.server) api('/api/config', { price_color: next }).catch(() => {});
  });
  $('form').addEventListener('submit', submitForm);
  $('s-form').addEventListener('submit', saveSettings);
  $('i-status').addEventListener('change', () => { toggleExit(); if ($('i-status').value === '편출' && !$('i-exit-date').value) $('i-exit-date').value = todayStr(); });
  $('i-symbol').addEventListener('change', () => {
    const s = $('i-symbol').value.trim().toUpperCase();
    $('i-currency').value = /^\d{6}$|\.(KS|KQ)$/.test(s) ? 'KRW' : $('i-currency').value === 'KRW' ? 'USD' : $('i-currency').value;
  });
  $('d-edit').addEventListener('click', () => openForm(state.openId));
  $('d-exit').addEventListener('click', () => openForm(state.openId, { status: '편출', exit_date: todayStr() }));
  $('d-del').addEventListener('click', () => removeHolding(state.openId));
  $('f-status').addEventListener('change', (e) => { state.filter.status = e.target.value; renderTable(); });
  $('f-q').addEventListener('input', (e) => { state.filter.q = e.target.value; renderTable(); });
  document.querySelectorAll('#tbl th').forEach((th) => th.addEventListener('click', () => {
    const k = th.dataset.k;
    state.sort = { k, asc: state.sort.k === k ? !state.sort.asc : k === 'name' || k === 'asset_class' };
    renderTable();
  }));
  $('period').addEventListener('click', (e) => {
    const b = e.target.closest('button'); if (!b) return;
    state.period = b.dataset.p;
    $('period').querySelectorAll('button').forEach((x) => x.classList.toggle('on', x === b));
    renderPerf();
  });
  let rt; window.addEventListener('resize', () => { clearTimeout(rt); rt = setTimeout(() => { renderPerf(); if (state.openId) openDrawer(state.openId, true); }, 150); });

  load();
})();
