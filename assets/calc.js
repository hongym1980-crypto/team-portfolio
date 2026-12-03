/* 평가·수익률·알림 계산 (화면과 분리된 순수 함수) */
(function () {
  const CLASSES = ['현금성 자산', '국내주식', '해외주식', 'ETF'];
  const CLASS_COLORS = { '현금성 자산': '#8C9BAD', '국내주식': '#F58220', '해외주식': '#2F6DB5', 'ETF': '#1E9E8E' };
  const DEFAULT_CFG = { base_amount: 100000000, loss_alert_pct: -10, gain_alert_pct: 20, drift_alert_pp: 2,
    class_drift_alert_pp: 5, move_alert_pct: 5, price_color: 'global' };

  const fxSymbol = (cur) => `${cur}KRW=X`;
  const hist = (prices, sym) => (prices.series && prices.series[sym] && prices.series[sym].history) || [];

  /** date 당일 또는 직전 종가 [date, close]. 없으면 null */
  function closeOn(history, date) {
    let lo = 0, hi = history.length - 1, best = null;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (history[mid][0] <= date) { best = history[mid]; lo = mid + 1; } else hi = mid - 1;
    }
    return best;
  }

  function fxOn(prices, cur, date) {
    if (!cur || cur === 'KRW') return 1;
    const p = date ? closeOn(hist(prices, fxSymbol(cur)), date) : lastPoint(hist(prices, fxSymbol(cur)));
    return p ? p[1] : null;
  }
  const lastPoint = (h) => (h.length ? h[h.length - 1] : null);

  function entryOf(h, prices) {
    const auto = (prices.entry_auto || {})[h.id];
    const price = h.entry_price != null ? h.entry_price : auto ? auto.price : null;
    const fx = h.currency === 'KRW' ? 1 : h.entry_fx ? h.entry_fx
      : auto && auto.fx ? auto.fx : fxOn(prices, h.currency, h.entry_date);
    return { price, fx, auto: h.entry_price == null };
  }

  function exitOf(h, prices) {
    if (h.status !== '편출') return null;
    const auto = (prices.exit_auto || {})[h.id];
    const price = h.exit_price != null ? h.exit_price : auto ? auto.price : null;
    const fx = h.currency === 'KRW' ? 1 : auto && auto.fx ? auto.fx : fxOn(prices, h.currency, h.exit_date);
    return { price, fx, date: h.exit_date };
  }

  function position(h, prices, cfg) {
    const H = hist(prices, h.symbol);
    const entry = entryOf(h, prices);
    const exit = exitOf(h, prices);
    const lp = lastPoint(H);
    const prevClose = H.length >= 2 ? H[H.length - 2][1] : null;
    const last = exit ? exit.price : lp ? lp[1] : null;
    const lastFx = exit ? exit.fx : fxOn(prices, h.currency, null);
    const ok = entry.price > 0 && last > 0 && entry.fx > 0 && lastFx > 0;
    const qty = h.quantity != null ? h.quantity
      : ok ? (cfg.base_amount * (h.target_weight || 0) / 100) / (entry.price * entry.fx) : null;
    const cost = ok ? qty * entry.price * entry.fx : null;
    const value = ok ? qty * last * lastFx : null;
    const d1 = !exit && lp && prevClose ? lp[1] / prevClose - 1 : null;
    return {
      h, entry, exit, qty, cost, value, last, lastDate: exit ? exit.date : lp ? lp[0] : null,
      lastFx, ok, d1,
      retLocal: ok ? last / entry.price - 1 : null,
      retKRW: ok ? value / cost - 1 : null,
      pnl: ok ? value - cost : null,
      prevValue: ok && d1 != null ? value / (1 + d1) : null,
    };
  }

  function summarize(positions, cfg) {
    const held = positions.filter((p) => p.h.status !== '편출');
    const valued = held.filter((p) => p.ok);
    const value = valued.reduce((s, p) => s + p.value, 0);
    const cost = valued.reduce((s, p) => s + p.cost, 0);
    valued.forEach((p) => { p.curWeight = value ? (p.value / value) * 100 : 0; p.drift = p.curWeight - (p.h.target_weight || 0); });
    const withD1 = valued.filter((p) => p.prevValue != null);
    const prevSum = withD1.reduce((s, p) => s + p.prevValue, 0);
    const d1 = prevSum ? withD1.reduce((s, p) => s + p.value, 0) / prevSum - 1 : null;
    const realized = positions.filter((p) => p.h.status === '편출' && p.ok).reduce((s, p) => s + p.pnl, 0);
    const targetSum = held.reduce((s, p) => s + (p.h.target_weight || 0), 0);
    const classes = CLASSES.concat(Array.from(new Set(held.map((p) => p.h.asset_class))).filter((c) => !CLASSES.includes(c)))
      .map((c) => {
        const ps = valued.filter((p) => p.h.asset_class === c);
        const target = held.filter((p) => p.h.asset_class === c).reduce((s, p) => s + (p.h.target_weight || 0), 0);
        const cur = ps.reduce((s, p) => s + p.curWeight, 0);
        return { name: c, cur, target, drift: cur - target, count: held.filter((p) => p.h.asset_class === c).length,
          ret: ps.length ? ps.reduce((s, p) => s + p.value, 0) / ps.reduce((s, p) => s + p.cost, 0) - 1 : null };
      }).filter((c) => c.count);
    const ranked = valued.slice().sort((a, b) => b.retKRW - a.retKRW);
    const startDate = held.length ? held.map((p) => p.h.entry_date).sort()[0] : null;
    return { held, valued, value, cost, ret: cost ? value / cost - 1 : null, pnl: value - cost, d1, realized,
      targetSum, classes, best: ranked[0], worst: ranked[ranked.length - 1], startDate,
      missing: held.filter((p) => !p.ok) };
  }

  /** 편입 후 원화 기준 누적 수익률 [[date, %]] */
  function portfolioHistory(positions, prices, startDate) {
    const held = positions.filter((p) => p.ok && p.h.status !== '편출');
    if (!held.length || !startDate) return [];
    const dateSet = new Set([startDate]);
    held.forEach((p) => hist(prices, p.h.symbol).forEach(([d]) => { if (d > startDate) dateSet.add(d); }));
    const dates = Array.from(dateSet).sort();
    const out = [];
    dates.forEach((date) => {
      let value = 0, cost = 0;
      held.forEach((p) => {
        if (p.h.entry_date > date) return;
        const c = date === p.h.entry_date ? [date, p.entry.price] : closeOn(hist(prices, p.h.symbol), date);
        const fx = p.h.currency === 'KRW' ? 1 : date === p.h.entry_date ? p.entry.fx : fxOn(prices, p.h.currency, date);
        if (!c || !fx) return;
        value += p.qty * c[1] * fx;
        cost += p.cost;
      });
      if (cost) out.push([date, (value / cost - 1) * 100]);
    });
    return out;
  }

  /** 벤치마크 누적 수익률. inKRW 이면 달러 지수를 원화로 환산 */
  function benchmarkHistory(prices, sym, dates, inKRW) {
    const H = hist(prices, sym);
    if (!H.length || !dates.length) return [];
    const val = (d) => {
      const c = closeOn(H, d);
      if (!c) return null;
      const fx = inKRW ? fxOn(prices, 'USD', d) : 1;
      return fx ? c[1] * fx : null;
    };
    const base = val(dates[0]);
    if (!base) return [];
    return dates.map((d) => [d, val(d)]).filter((p) => p[1] != null).map(([d, v]) => [d, (v / base - 1) * 100]);
  }

  function rebase(points, fromDate) {
    const pts = points.filter((p) => p[0] >= fromDate);
    if (!pts.length) return [];
    const b = 1 + pts[0][1] / 100;
    return pts.map(([d, v]) => [d, ((1 + v / 100) / b - 1) * 100]);
  }

  function alerts(positions, sum, cfg, meta) {
    const out = [];
    sum.valued.forEach((p) => {
      const r = p.retKRW * 100;
      if (r <= cfg.loss_alert_pct) out.push({ level: 'bad', id: p.h.id, text: `${p.h.name} 손실 ${r.toFixed(1)}%`, act: '손절 기준 점검' });
      else if (r >= cfg.gain_alert_pct) out.push({ level: 'ok', id: p.h.id, text: `${p.h.name} 수익 +${r.toFixed(1)}%`, act: '차익실현 검토' });
      if (p.d1 != null && Math.abs(p.d1 * 100) >= cfg.move_alert_pct)
        out.push({ level: 'warn', id: p.h.id, text: `${p.h.name} 하루 ${(p.d1 * 100).toFixed(1)}%`, act: '뉴스 확인' });
      if (Math.abs(p.drift) >= cfg.drift_alert_pp)
        out.push({ level: 'warn', id: p.h.id, text: `${p.h.name} 비중 ${p.drift > 0 ? '+' : ''}${p.drift.toFixed(1)}%p`, act: '리밸런싱 검토' });
    });
    sum.classes.forEach((c) => {
      if (Math.abs(c.drift) >= cfg.class_drift_alert_pp)
        out.push({ level: 'warn', cls: c.name, text: `${c.name} 비중 ${c.drift > 0 ? '+' : ''}${c.drift.toFixed(1)}%p 이탈`, act: '자산군 리밸런싱' });
    });
    sum.missing.forEach((p) => out.push({ level: 'warn', id: p.h.id, text: `${p.h.name} 시세 없음`, act: '심볼 확인 후 업데이트' }));
    if (sum.held.length && Math.abs(sum.targetSum - 100) > 0.5)
      out.push({ level: 'info', text: `목표 비중 합계 ${sum.targetSum.toFixed(1)}%`, act: '100%로 맞추기' });
    if (meta && meta.last_update) {
      const hrs = (Date.now() - new Date(meta.last_update).getTime()) / 36e5;
      if (hrs > 30) out.push({ level: 'info', text: `시세가 ${Math.floor(hrs / 24)}일 전 기준`, act: '시세 업데이트', update: true });
    }
    const order = { bad: 0, warn: 1, ok: 2, info: 3 };
    return out.sort((a, b) => order[a.level] - order[b.level]);
  }

  window.Calc = { CLASSES, CLASS_COLORS, DEFAULT_CFG, closeOn, hist, position, summarize, portfolioHistory,
    benchmarkHistory, rebase, alerts, fxSymbol };
})();
