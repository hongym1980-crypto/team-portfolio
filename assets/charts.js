/* 간단한 SVG 선 차트 (외부 라이브러리 없음) */
(function () {
  const NS = 'http://www.w3.org/2000/svg';
  const el = (tag, attrs = {}, parent) => {
    const n = document.createElementNS(NS, tag);
    Object.entries(attrs).forEach(([k, v]) => {
      if ((k === 'stroke' || k === 'fill') && String(v).includes('var(')) n.style[k] = v;
      else n.setAttribute(k, v);
    });
    if (parent) parent.appendChild(n);
    return n;
  };

  function niceTicks(min, max, count) {
    const span = max - min || Math.abs(max) || 1;
    const step0 = span / count;
    const mag = Math.pow(10, Math.floor(Math.log10(step0)));
    const step = [1, 2, 2.5, 5, 10].map((m) => m * mag).find((s) => s >= step0) || step0;
    const ticks = [];
    for (let v = Math.ceil(min / step) * step; v <= max + 1e-9; v += step) ticks.push(+v.toFixed(10));
    return ticks;
  }

  /**
   * lineChart(container, { series: [{name, color, points: [[dateStr, value]]}], yFormat, markers: [{date, label}], height, refLine })
   */
  function lineChart(container, opts) {
    container.replaceChildren();
    const series = (opts.series || []).filter((s) => s.points && s.points.length);
    if (!series.length) {
      const e = document.createElement('div'); e.className = 'empty'; e.textContent = opts.emptyText || '표시할 데이터가 없습니다';
      container.appendChild(e);
      return;
    }
    const W = Math.max(280, container.clientWidth || 600);
    const H = opts.height || 260;
    const fmt = opts.yFormat || ((v) => v.toFixed(1));
    const dates = Array.from(new Set(series.flatMap((s) => s.points.map((p) => p[0])))).sort();
    const idx = new Map(dates.map((d, i) => [d, i]));
    const vals = series.flatMap((s) => s.points.map((p) => p[1]));
    let yMin = Math.min(...vals), yMax = Math.max(...vals);
    if (opts.refLine != null) { yMin = Math.min(yMin, opts.refLine); yMax = Math.max(yMax, opts.refLine); }
    const pad = (yMax - yMin) * 0.08 || Math.abs(yMax) * 0.05 || 1;
    yMin -= pad; yMax += pad;
    const ticks = niceTicks(yMin, yMax, 4);

    const svg = el('svg', { viewBox: `0 0 ${W} ${H}`, height: H, role: 'img', 'aria-label': opts.label || '선 차트' }, container);
    const probe = el('text', {}, svg);
    let labW = 0;
    ticks.forEach((t) => { probe.textContent = fmt(t); labW = Math.max(labW, probe.getComputedTextLength()); });
    probe.remove();
    const m = { l: Math.ceil(labW) + 10, r: 14, t: 10, b: 24 };
    const x = (i) => m.l + (dates.length === 1 ? (W - m.l - m.r) / 2 : (i / (dates.length - 1)) * (W - m.l - m.r));
    const y = (v) => m.t + (1 - (v - yMin) / (yMax - yMin)) * (H - m.t - m.b);

    const grid = el('g', { class: 'grid' }, svg);
    ticks.forEach((t) => {
      el('line', { x1: m.l, x2: W - m.r, y1: y(t), y2: y(t) }, grid);
      const tx = el('text', { x: m.l - 6, y: y(t) + 4, 'text-anchor': 'end' }, svg);
      tx.textContent = fmt(t);
    });
    if (opts.refLine != null) {
      el('line', { x1: m.l, x2: W - m.r, y1: y(opts.refLine), y2: y(opts.refLine), stroke: 'var(--muted)', 'stroke-dasharray': '3 3', 'stroke-width': 1 }, svg);
    }
    const nX = Math.min(dates.length, Math.max(2, Math.floor((W - m.l - m.r) / 90)));
    for (let k = 0; k < nX; k++) {
      const i = Math.round((k / Math.max(1, nX - 1)) * (dates.length - 1));
      const tx = el('text', { x: x(i), y: H - 6, 'text-anchor': k === 0 ? 'start' : k === nX - 1 ? 'end' : 'middle' }, svg);
      tx.textContent = dates[i].slice(5).replace('-', '/');
    }
    (opts.markers || []).forEach((mk) => {
      if (!idx.has(mk.date)) return;
      const xx = x(idx.get(mk.date));
      el('line', { x1: xx, x2: xx, y1: m.t, y2: H - m.b, stroke: 'var(--orange)', 'stroke-width': 1.5, 'stroke-dasharray': '4 3' }, svg);
      const tx = el('text', { x: xx + 4, y: m.t + 10, style: 'fill: var(--orange); font-weight: 600' }, svg);
      tx.textContent = mk.label;
    });
    series.forEach((s) => {
      const d = s.points.map((p, j) => `${j ? 'L' : 'M'}${x(idx.get(p[0])).toFixed(1)},${y(p[1]).toFixed(1)}`).join('');
      el('path', { d, fill: 'none', stroke: s.color, 'stroke-width': s.width || 2, 'stroke-linejoin': 'round', 'stroke-dasharray': s.dash || '' }, svg);
      const last = s.points[s.points.length - 1];
      el('circle', { cx: x(idx.get(last[0])), cy: y(last[1]), r: 3.5, fill: s.color }, svg);
    });

    const tip = document.createElement('div'); tip.className = 'tip'; tip.hidden = true; container.appendChild(tip);
    const guide = el('line', { y1: m.t, y2: H - m.b, stroke: 'var(--muted)', 'stroke-width': 1, visibility: 'hidden' }, svg);
    const lookup = series.map((s) => new Map(s.points));
    svg.addEventListener('pointermove', (e) => {
      const r = svg.getBoundingClientRect();
      const px = ((e.clientX - r.left) / r.width) * W;
      const i = Math.max(0, Math.min(dates.length - 1, Math.round(((px - m.l) / (W - m.l - m.r)) * (dates.length - 1))));
      const date = dates[i];
      guide.setAttribute('x1', x(i)); guide.setAttribute('x2', x(i)); guide.setAttribute('visibility', 'visible');
      tip.replaceChildren();
      const dd = document.createElement('div'); dd.className = 't-date'; dd.textContent = date; tip.appendChild(dd);
      series.forEach((s, k) => {
        const v = lookup[k].get(date);
        if (v == null) return;
        const row = document.createElement('div'); row.className = 't-row';
        const dot = document.createElement('i'); dot.style.background = s.color;
        row.append(dot, document.createTextNode(`${s.name}  ${fmt(v)}`));
        tip.appendChild(row);
      });
      tip.hidden = false;
      const cx = (x(i) / W) * r.width;
      const left = cx + 14 + tip.offsetWidth > r.width ? cx - 14 - tip.offsetWidth : cx + 14;
      tip.style.left = Math.max(0, left) + 'px';
      tip.style.top = '8px';
    });
    svg.addEventListener('pointerleave', () => { tip.hidden = true; guide.setAttribute('visibility', 'hidden'); });
  }

  window.Charts = { lineChart };
})();
