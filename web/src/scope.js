'use strict';

/**
 * VOFA+ 级双通道同步示波器模块 (LightCarScope)
 * 新增曲线或图表面板时，直接扩展 plotSpecs 即可。
 */
globalThis.LightCarScope = (() => {
  const byId = id => document.getElementById(id);

  const scope = {
    paused: false,
    viewFirst: null,
    viewLast: null,
    hoverElapsed: null,
    dragging: false,
    dragStartX: 0,
    dragStartFirst: 0,
    dragStartLast: 0,
    hiddenSeries: new Set(),
    activeBounds: null,
  };

  const plotSpecs = [
    {
      canvas: 'speedChart', hud: 'speedHud', empty: 'speedEmpty', unit: 100, minTop: 500,
      series: [
        ['target_cps', 'target', true, '目标'],
        ['speed_a_cps', 'a', false, 'A 轮'],
        ['speed_b_cps', 'b', false, 'B 轮'],
      ],
    },
    {
      canvas: 'pwmChart', hud: 'pwmHud', empty: 'pwmEmpty', unit: 10, minTop: 70, divisor: 100,
      series: [
        ['pwm_a', 'a', false, 'A 轮 PWM'],
        ['pwm_b', 'b', false, 'B 轮 PWM'],
      ],
    },
  ];

  function getThemeColors() {
    const cs = getComputedStyle(document.documentElement);
    return {
      target: cs.getPropertyValue('--chart-target').trim() || '#0a84ff',
      a: cs.getPropertyValue('--chart-a').trim() || '#32d7b4',
      b: cs.getPropertyValue('--chart-b').trim() || '#ff9f0a',
      grid: cs.getPropertyValue('--chart-grid').trim() || 'rgba(255,255,255,0.06)',
      axis: cs.getPropertyValue('--chart-axis').trim() || '#7a7f8d',
      crosshair: cs.getPropertyValue('--chart-crosshair').trim() || 'rgba(255,255,255,0.36)',
    };
  }

  function hexOrCssWithAlpha(colorStr, alpha) {
    if (colorStr.startsWith('#')) {
      const hex = colorStr.slice(1);
      const full = hex.length === 3 ? hex.split('').map(c => c + c).join('') : hex;
      const r = parseInt(full.slice(0, 2), 16);
      const g = parseInt(full.slice(2, 4), 16);
      const b = parseInt(full.slice(4, 6), 16);
      if (Number.isFinite(r)) return `rgba(${r}, ${g}, ${b}, ${alpha})`;
    }
    return colorStr;
  }

  function getWindowBounds(history) {
    const minElapsed = history[0]?.elapsed ?? 0;
    const latest = history.at(-1)?.elapsed ?? 0;
    if (scope.viewFirst !== null && scope.viewLast !== null) {
      return { first: scope.viewFirst, last: scope.viewLast, minElapsed, latest };
    }
    const requested = byId('plotWindow').value;
    const first = Math.max(minElapsed, requested === 'all' ? minElapsed : latest - Number(requested) * 1000);
    const last = Math.max(latest, first + 1000);
    return { first, last, minElapsed, latest };
  }

  function slicePoints(history, first, last) {
    if (!history.length) return [];
    let start = 0;
    let lo = 0, hi = history.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (history[mid].elapsed >= first) { start = mid; hi = mid - 1; }
      else lo = mid + 1;
    }
    start = Math.max(0, start - 1);
    let end = history.length;
    lo = start; hi = history.length - 1;
    while (lo <= hi) {
      const mid = (lo + hi) >> 1;
      if (history[mid].elapsed <= last) lo = mid + 1;
      else { end = mid + 1; hi = mid - 1; }
    }
    return history.slice(start, Math.min(history.length, end + 1));
  }

  function findNearestPoint(points, elapsed) {
    if (!points.length) return null;
    let lo = 0, hi = points.length - 1;
    while (lo < hi) {
      const mid = (lo + hi) >> 1;
      if (points[mid].elapsed < elapsed) lo = mid + 1;
      else hi = mid;
    }
    if (lo > 0 && Math.abs(points[lo - 1].elapsed - elapsed) < Math.abs(points[lo].elapsed - elapsed)) {
      return points[lo - 1];
    }
    return points[lo];
  }

  function updateMetrics(points) {
    if (!points.length) {
      byId('metricDiff').textContent = '—';
      byId('metricPeakA').textContent = '—';
      byId('metricOvershoot').textContent = '—';
      return;
    }
    const lastPt = points.at(-1);
    const diff = Math.round(lastPt.speed_a_cps - lastPt.speed_b_cps);
    byId('metricDiff').textContent = `${diff >= 0 ? '+' : ''}${diff}`;

    let peakA = -Infinity;
    let activeStepIndex = -1;
    let activeStepTarget = 0;
    for (let i = 0; i < points.length; i++) {
      if (points[i].speed_a_cps > peakA) peakA = points[i].speed_a_cps;
      if (points[i].target_cps > 0 && (i === 0 || points[i].target_cps !== points[i - 1].target_cps)) {
        activeStepIndex = i;
        activeStepTarget = points[i].target_cps;
      }
    }
    byId('metricPeakA').textContent = `${Math.round(peakA)}`;

    if (activeStepIndex >= 0 && activeStepTarget > 0) {
      let stepMax = 0;
      for (let i = activeStepIndex; i < points.length; i++) {
        if (points[i].target_cps !== activeStepTarget && i > activeStepIndex) break;
        stepMax = Math.max(stepMax, points[i].speed_a_cps, points[i].speed_b_cps);
      }
      const ov = Math.max(0, ((stepMax - activeStepTarget) / activeStepTarget) * 100);
      byId('metricOvershoot').textContent = `${ov.toFixed(1)}%`;
    } else {
      byId('metricOvershoot').textContent = '—';
    }
  }

  function drawPlot(spec, points, first, last, palette, hoverSample) {
    const canvas = byId(spec.canvas);
    const hud = byId(spec.hud);
    const width = canvas.clientWidth;
    const height = canvas.clientHeight;
    if (!width || !height) return;

    const dpi = Math.min(devicePixelRatio || 1, 2);
    if (canvas.width !== Math.round(width * dpi) || canvas.height !== Math.round(height * dpi)) {
      canvas.width = Math.round(width * dpi);
      canvas.height = Math.round(height * dpi);
    }
    const ctx = canvas.getContext('2d');
    ctx.setTransform(dpi, 0, 0, dpi, 0, 0);
    ctx.clearRect(0, 0, width, height);

    const left = spec.divisor ? 46 : 64;
    const right = width - 14;
    const top = 12;
    const bottom = height - 24;
    const divisor = spec.divisor ?? 1;

    const activeSeries = spec.series.filter(([field]) => !scope.hiddenSeries.has(field));
    const calcSeries = activeSeries.length ? activeSeries : spec.series;

    let low = 0, high = spec.minTop;
    for (const point of points) {
      for (const [field] of calcSeries) {
        const value = point[field] / divisor;
        low = Math.min(low, value);
        high = Math.max(high, value);
      }
    }
    const tick = Math.max(spec.unit, Math.ceil((high - low) / (4 * spec.unit)) * spec.unit);
    low = Math.floor(low / tick) * tick;
    high = Math.ceil(high / tick) * tick;
    if (high === low) high = low + spec.unit;

    const x = value => left + ((value - first) / (last - first)) * (right - left);
    const y = value => bottom - ((value - low) / (high - low)) * (bottom - top);

    ctx.font = '11px "SF Mono", ui-monospace, Menlo, Consolas, monospace';
    ctx.fillStyle = palette.axis;
    ctx.strokeStyle = palette.grid;
    ctx.lineWidth = 1;
    ctx.textAlign = 'right';
    ctx.textBaseline = 'middle';

    for (let value = low; value <= high + 1e-6; value += tick) {
      const pixel = Math.round(y(value)) + 0.5;
      ctx.beginPath();
      ctx.moveTo(left, pixel);
      ctx.lineTo(right, pixel);
      ctx.stroke();
      ctx.fillText(String(Math.round(value)), left - 8, pixel);
    }

    const divisions = width < 460 ? 3 : 6;
    ctx.textAlign = 'center';
    for (let index = 0; index <= divisions; index++) {
      const value = first + ((last - first) * index) / divisions;
      const pixel = Math.round(x(value)) + 0.5;
      ctx.beginPath();
      ctx.moveTo(pixel, top);
      ctx.lineTo(pixel, bottom);
      ctx.stroke();
      ctx.fillText(`${(value / 1000).toFixed(2)}s`, Math.min(Math.max(pixel, left + 16), right - 18), bottom + 13);
    }

    ctx.save();
    ctx.beginPath();
    ctx.rect(left, top, right - left, bottom - top);
    ctx.clip();

    // 目标变更阶跃竖线
    ctx.strokeStyle = palette.target;
    ctx.globalAlpha = 0.25;
    ctx.setLineDash([3, 4]);
    for (let index = 1; index < points.length; index++) {
      const point = points[index];
      if (points[index - 1].target_cps === point.target_cps) continue;
      const px = x(point.elapsed);
      ctx.beginPath();
      ctx.moveTo(px, top);
      ctx.lineTo(px, bottom);
      ctx.stroke();
    }
    ctx.globalAlpha = 1;

    // 柔和面积渐变与轨迹线条
    for (const [field, colorKey, step] of activeSeries) {
      const strokeColor = palette[colorKey];
      if (!step && points.length > 1) {
        const grad = ctx.createLinearGradient(0, top, 0, bottom);
        grad.addColorStop(0, hexOrCssWithAlpha(strokeColor, 0.16));
        grad.addColorStop(1, hexOrCssWithAlpha(strokeColor, 0.0));
        ctx.fillStyle = grad;
        ctx.beginPath();
        let segStart = null;
        let lastX = null;
        for (const point of points) {
          const px = x(point.elapsed);
          const py = y(point[field] / divisor);
          if (!segStart || point.segment !== segStart.segment) {
            if (lastX !== null) {
              ctx.lineTo(lastX, y(0));
              ctx.closePath();
              ctx.fill();
              ctx.beginPath();
            }
            ctx.moveTo(px, y(0));
            ctx.lineTo(px, py);
          } else {
            ctx.lineTo(px, py);
          }
          segStart = point;
          lastX = px;
        }
        if (lastX !== null) {
          ctx.lineTo(lastX, y(0));
          ctx.closePath();
          ctx.fill();
        }
      }

      ctx.strokeStyle = strokeColor;
      ctx.lineWidth = step ? 1.6 : 2.1;
      ctx.lineJoin = 'round';
      ctx.lineCap = 'round';
      ctx.setLineDash(step ? [5, 4] : []);
      ctx.beginPath();
      let previous = null;
      for (const point of points) {
        const px = x(point.elapsed);
        const py = y(point[field] / divisor);
        if (!previous || point.segment !== previous.segment) {
          ctx.moveTo(px, py);
        } else {
          if (step) ctx.lineTo(px, y(previous[field] / divisor));
          ctx.lineTo(px, py);
        }
        previous = point;
      }
      ctx.stroke();
    }

    // 同步十字游标
    if (hoverSample && hoverSample.elapsed >= first && hoverSample.elapsed <= last) {
      const hx = x(hoverSample.elapsed);
      ctx.setLineDash([4, 3]);
      ctx.strokeStyle = palette.crosshair;
      ctx.lineWidth = 1;
      ctx.beginPath();
      ctx.moveTo(hx, top);
      ctx.lineTo(hx, bottom);
      ctx.stroke();
      ctx.setLineDash([]);

      for (const [field, colorKey] of activeSeries) {
        const hy = y(hoverSample[field] / divisor);
        ctx.fillStyle = palette[colorKey];
        ctx.beginPath();
        ctx.arc(hx, hy, 4, 0, Math.PI * 2);
        ctx.fill();
        ctx.strokeStyle = '#ffffff';
        ctx.lineWidth = 1.5;
        ctx.stroke();
      }
    }

    ctx.restore();
    byId(spec.empty).hidden = points.length !== 0;

    if (hoverSample && points.length) {
      hud.hidden = false;
      const timeLine = `<div class="hud-time">t = ${(hoverSample.elapsed / 1000).toFixed(3)} s</div>`;
      const rows = spec.series.map(([field, colorKey, , label]) => {
        const raw = hoverSample[field];
        const text = spec.divisor ? `${(raw / spec.divisor).toFixed(1)}% (${raw})` : `${raw}`;
        return `<div class="hud-row"><span class="hud-key"><i class="swatch ${colorKey}"></i>${label}</span><strong>${text}</strong></div>`;
      }).join('');
      const extra = spec.canvas === 'speedChart'
        ? `<div class="hud-row"><span class="hud-key">A−B 差值</span><strong>${Math.round(hoverSample.speed_a_cps - hoverSample.speed_b_cps)}</strong></div>`
        : '';
      hud.innerHTML = timeLine + rows + extra;

      const hx = x(hoverSample.elapsed);
      if (hx < width * 0.45) {
        hud.style.left = 'auto';
        hud.style.right = '14px';
      } else {
        hud.style.right = 'auto';
        hud.style.left = `${left + 10}px`;
      }
    } else {
      hud.hidden = true;
    }
  }

  function drawAll(history) {
    const { first, last } = getWindowBounds(history);
    scope.activeBounds = { first, last };
    const points = slicePoints(history, first, last);
    const palette = getThemeColors();
    const hoverSample = scope.hoverElapsed !== null ? findNearestPoint(points, scope.hoverElapsed) : null;
    updateMetrics(points);
    for (const spec of plotSpecs) {
      drawPlot(spec, points, first, last, palette, hoverSample);
    }
  }

  function resetView(repaint) {
    scope.paused = false;
    scope.viewFirst = null;
    scope.viewLast = null;
    repaint();
  }

  function setWindowSelection(val) {
    byId('plotWindow').value = val;
    document.querySelectorAll('.seg-btn[data-window]').forEach(btn => {
      btn.classList.toggle('active', btn.dataset.window === val);
    });
    scope.viewFirst = null;
    scope.viewLast = null;
    scope.paused = false;
  }

  function bindChartInteractions(canvasId, isPwm, getHistory, repaint) {
    const canvas = byId(canvasId);
    const leftMargin = isPwm ? 46 : 64;
    const rightMargin = 14;

    const clientXToElapsed = clientX => {
      const bounds = scope.activeBounds;
      if (!bounds) return null;
      const rect = canvas.getBoundingClientRect();
      const plotW = Math.max(1, rect.width - leftMargin - rightMargin);
      const ratio = Math.max(0, Math.min(1, (clientX - rect.left - leftMargin) / plotW));
      return bounds.first + ratio * (bounds.last - bounds.first);
    };

    canvas.addEventListener('pointerdown', event => {
      const history = getHistory();
      if (!history.length || event.button !== 0 || !scope.activeBounds) return;
      scope.dragging = true;
      scope.dragStartX = event.clientX;
      scope.dragStartFirst = scope.activeBounds.first;
      scope.dragStartLast = scope.activeBounds.last;
      canvas.setPointerCapture(event.pointerId);
    });

    canvas.addEventListener('pointermove', event => {
      const history = getHistory();
      if (!history.length) return;
      if (scope.dragging) {
        const rect = canvas.getBoundingClientRect();
        const plotW = Math.max(1, rect.width - leftMargin - rightMargin);
        const span = scope.dragStartLast - scope.dragStartFirst;
        const dt = -((event.clientX - scope.dragStartX) / plotW) * span;
        const minE = history[0].elapsed;
        const maxE = Math.max(history.at(-1).elapsed, minE + 1000);
        let nextFirst = scope.dragStartFirst + dt;
        let nextLast = scope.dragStartLast + dt;
        if (nextFirst < minE) { nextFirst = minE; nextLast = minE + span; }
        if (nextLast > maxE) { nextLast = maxE; nextFirst = Math.max(minE, maxE - span); }
        scope.paused = true;
        scope.viewFirst = nextFirst;
        scope.viewLast = nextLast;
        repaint();
        return;
      }
      scope.hoverElapsed = clientXToElapsed(event.clientX);
      drawAll(history);
    });

    const endDrag = () => { scope.dragging = false; };
    canvas.addEventListener('pointerup', endDrag);
    canvas.addEventListener('pointercancel', endDrag);
    canvas.addEventListener('pointerleave', () => {
      scope.dragging = false;
      scope.hoverElapsed = null;
      drawAll(getHistory());
    });

    canvas.addEventListener('wheel', event => {
      const history = getHistory();
      if (!history.length || !scope.activeBounds) return;
      event.preventDefault();
      const bounds = scope.activeBounds;
      const anchor = clientXToElapsed(event.clientX) ?? (bounds.first + bounds.last) / 2;
      const factor = event.deltaY < 0 ? 0.8 : 1.25;
      const minE = history[0].elapsed;
      const maxE = Math.max(history.at(-1).elapsed, minE + 1000);
      const totalSpan = Math.max(1000, maxE - minE);
      const curSpan = bounds.last - bounds.first;
      const nextSpan = Math.max(400, Math.min(totalSpan, curSpan * factor));
      const ratio = (anchor - bounds.first) / Math.max(1, curSpan);
      let nextFirst = anchor - ratio * nextSpan;
      let nextLast = nextFirst + nextSpan;
      if (nextFirst < minE) { nextFirst = minE; nextLast = Math.min(maxE, minE + nextSpan); }
      if (nextLast > maxE) { nextLast = maxE; nextFirst = Math.max(minE, maxE - nextSpan); }
      scope.paused = true;
      scope.viewFirst = nextFirst;
      scope.viewLast = nextLast;
      repaint();
    }, { passive: false });

    canvas.addEventListener('dblclick', () => resetView(repaint));
  }

  function bindControls({ getHistory, repaint }) {
    document.querySelectorAll('.seg-btn[data-window]').forEach(btn => {
      btn.addEventListener('click', () => {
        setWindowSelection(btn.dataset.window);
        repaint();
      });
    });
    byId('plotWindow').addEventListener('change', () => {
      setWindowSelection(byId('plotWindow').value);
      repaint();
    });
    byId('pauseScope').addEventListener('click', () => {
      if (!scope.paused) {
        const bounds = getWindowBounds(getHistory());
        scope.paused = true;
        scope.viewFirst = bounds.first;
        scope.viewLast = bounds.last;
      } else {
        resetView(repaint);
        return;
      }
      repaint();
    });
    byId('resetView').addEventListener('click', () => resetView(repaint));

    document.querySelectorAll('.legend-pill[data-series]').forEach(pill => {
      pill.addEventListener('click', () => {
        const key = pill.dataset.series;
        if (scope.hiddenSeries.has(key)) scope.hiddenSeries.delete(key);
        else scope.hiddenSeries.add(key);
        const visible = !scope.hiddenSeries.has(key);
        pill.classList.toggle('active', visible);
        pill.setAttribute('aria-pressed', String(visible));
        drawAll(getHistory());
      });
    });

    bindChartInteractions('speedChart', false, getHistory, repaint);
    bindChartInteractions('pwmChart', true, getHistory, repaint);
  }

  return { scope, plotSpecs, drawAll, resetView, setWindowSelection, bindControls };
})();
