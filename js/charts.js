/**
 * L Money — Zero-Dependency Interactive SVG Chart Engine (charts.js)
 * Renders crisp, retina-sharp financial visualizations offline and on mobile:
 * - Concurrent Yearly Line/Area Comparison (Jan–Dec)
 * - Monthly Bar / Trend Chart
 * - Period-over-Period Side-by-Side Comparison Bars
 * - Horizontal Breakdown Bars
 * - Calendar Activity Heatmap
 */
(function (global) {
  'use strict';

  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const SERIES_COLORS = ['#00D632', '#38BDF8', '#FFB020', '#FB7185', '#34D399', '#FACC15'];

  function fmtMoney(n) {
    return '$' + Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }

  function fmtCompact(n) {
    const abs = Math.abs(n);
    if (abs >= 1000) return '$' + (n / 1000).toFixed(abs >= 10000 ? 0 : 1) + 'k';
    return '$' + Math.round(n);
  }

  function esc(s) {
    return String(s ?? '').replace(/&/g, '&amp;').replace(/</g, '&lt;').replace(/>/g, '&gt;').replace(/"/g, '&quot;');
  }

  /**
   * Concurrent Yearly Outflow/Inflow Comparison (Jan to Dec)
   */
  function renderConcurrentYearlyChart(container, transactions, direction = 'sent') {
    if (!container) return;
    const filtered = transactions.filter((t) => direction === 'all' || t.type === direction);
    const byYear = {};

    filtered.forEach((t) => {
      if (!t.date || t.date.length < 7) return;
      const yr = t.date.slice(0, 4);
      const mo = parseInt(t.date.slice(5, 7), 10) - 1;
      if (mo < 0 || mo > 11) return;
      if (!byYear[yr]) byYear[yr] = new Array(12).fill(0);
      byYear[yr][mo] += Number(t.amount || 0);
    });

    const years = Object.keys(byYear).sort();
    if (!years.length) {
      container.innerHTML = '<div class="empty-chart">No transactions in current slice to chart.</div>';
      return;
    }

    let maxVal = 0;
    years.forEach((y) => byYear[y].forEach((v) => { if (v > maxVal) maxVal = v; }));
    maxVal = maxVal > 0 ? Math.ceil(maxVal * 1.15 / 50) * 50 : 100;

    const W = 720;
    const H = 250;
    const pad = { top: 18, right: 20, bottom: 30, left: 54 };
    const plotW = W - pad.left - pad.right;
    const plotH = H - pad.top - pad.bottom;

    const xAt = (i) => pad.left + (i / 11) * plotW;
    const yAt = (v) => pad.top + plotH - (v / maxVal) * plotH;

    // Horizontal grid lines
    let gridSvg = '';
    for (let s = 0; s <= 4; s++) {
      const val = (maxVal / 4) * s;
      const y = yAt(val);
      gridSvg += `
        <line x1="${pad.left}" y1="${y}" x2="${W - pad.right}" y2="${y}" stroke="rgba(255,255,255,0.07)" stroke-dasharray="${s === 0 ? '' : '3 4'}" />
        <text x="${pad.left - 8}" y="${y + 4}" text-anchor="end" fill="#8E9E93" font-size="11" font-family="ui-monospace,monospace">${fmtCompact(val)}</text>
      `;
    }

    // Month labels
    let xLabelsSvg = '';
    MONTHS.forEach((m, i) => {
      xLabelsSvg += `<text x="${xAt(i)}" y="${H - 8}" text-anchor="middle" fill="#8E9E93" font-size="11">${m}</text>`;
    });

    // Series paths + points
    let seriesSvg = '';
    const legendItems = [];

    years.forEach((yr, yi) => {
      const color = SERIES_COLORS[yi % SERIES_COLORS.length];
      const vals = byYear[yr];
      const totalYr = vals.reduce((a, b) => a + b, 0);
      legendItems.push({ yr, color, total: totalYr });

      const pts = vals.map((v, i) => `${xAt(i).toFixed(1)},${yAt(v).toFixed(1)}`).join(' ');
      const areaPts = `${xAt(0).toFixed(1)},${yAt(0).toFixed(1)} ${pts} ${xAt(11).toFixed(1)},${yAt(0).toFixed(1)}`;

      seriesSvg += `
        <polygon points="${areaPts}" fill="${color}" fill-opacity="0.06" />
        <polyline points="${pts}" fill="none" stroke="${color}" stroke-width="2.4" stroke-linejoin="round" stroke-linecap="round" />
      `;
      vals.forEach((v, i) => {
        if (v > 0) {
          seriesSvg += `
            <circle cx="${xAt(i).toFixed(1)}" cy="${yAt(v).toFixed(1)}" r="4" fill="#0d130f" stroke="${color}" stroke-width="2">
              <title>${yr} ${MONTHS[i]}: ${fmtMoney(v)}</title>
            </circle>
          `;
        }
      });
    });

    const legendHtml = legendItems.map((it) => `
      <span class="chart-legend-item">
        <span class="chart-dot" style="background:${it.color}"></span>
        <strong>${esc(it.yr)}</strong>
        <span class="muted tabular">${fmtMoney(it.total)}</span>
      </span>
    `).join('');

    container.innerHTML = `
      <div class="chart-legend">${legendHtml}</div>
      <div class="svg-scroll">
        <svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" class="lm-svg" role="img" aria-label="Concurrent yearly comparison chart">
          ${gridSvg}
          ${xLabelsSvg}
          ${seriesSvg}
        </svg>
      </div>
    `;
  }

  /**
   * Monthly Trend Bar Chart (chronological YYYY-MM bars)
   */
  function renderMonthlyBarChart(container, transactions, accentColor = '#00D632') {
    if (!container) return;
    const byMonth = {};
    transactions.forEach((t) => {
      if (!t.date || t.date.length < 7) return;
      const key = t.date.slice(0, 7);
      byMonth[key] = (byMonth[key] || 0) + Number(t.amount || 0);
    });

    const keys = Object.keys(byMonth).sort().slice(-14);
    if (!keys.length) {
      container.innerHTML = '<div class="empty-chart">No monthly data for this selection.</div>';
      return;
    }

    const maxVal = Math.max(...keys.map((k) => byMonth[k]), 10);
    const W = 680;
    const H = 200;
    const pad = { top: 16, right: 14, bottom: 32, left: 52 };
    const plotW = W - pad.left - pad.right;
    const plotH = H - pad.top - pad.bottom;
    const slotW = plotW / keys.length;
    const barW = Math.min(34, Math.max(10, slotW * 0.62));

    let gridSvg = '';
    for (let s = 0; s <= 3; s++) {
      const val = (maxVal / 3) * s;
      const y = pad.top + plotH - (val / maxVal) * plotH;
      gridSvg += `
        <line x1="${pad.left}" y1="${y}" x2="${W - pad.right}" y2="${y}" stroke="rgba(255,255,255,0.06)" />
        <text x="${pad.left - 8}" y="${y + 4}" text-anchor="end" fill="#8E9E93" font-size="11" font-family="ui-monospace,monospace">${fmtCompact(val)}</text>
      `;
    }

    let barsSvg = '';
    keys.forEach((k, i) => {
      const v = byMonth[k];
      const h = (v / maxVal) * plotH;
      const x = pad.left + i * slotW + (slotW - barW) / 2;
      const y = pad.top + plotH - h;
      const shortLabel = `${MONTHS[parseInt(k.slice(5, 7), 10) - 1] || k.slice(5)} '${k.slice(2, 4)}`;
      barsSvg += `
        <rect x="${x.toFixed(1)}" y="${y.toFixed(1)}" width="${barW.toFixed(1)}" height="${Math.max(2, h).toFixed(1)}" rx="4" fill="${accentColor}" fill-opacity="0.85">
          <title>${k}: ${fmtMoney(v)}</title>
        </rect>
        <text x="${(x + barW / 2).toFixed(1)}" y="${H - 10}" text-anchor="middle" fill="#8E9E93" font-size="10.5">${shortLabel}</text>
      `;
    });

    container.innerHTML = `
      <div class="svg-scroll">
        <svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" class="lm-svg" role="img" aria-label="Monthly bar chart">
          ${gridSvg}
          ${barsSvg}
        </svg>
      </div>
    `;
  }

  /**
   * Side-by-Side Comparison Bars (Period A vs Period B across Months or Accounts)
   */
  function renderComparisonBars(container, labels, valsA, valsB, nameA, nameB) {
    if (!container) return;
    if (!labels.length) {
      container.innerHTML = '<div class="empty-chart">Select two periods with data to compare.</div>';
      return;
    }

    const maxVal = Math.max(...valsA, ...valsB, 10);
    const W = 720;
    const H = 220;
    const pad = { top: 18, right: 16, bottom: 32, left: 54 };
    const plotW = W - pad.left - pad.right;
    const plotH = H - pad.top - pad.bottom;
    const slotW = plotW / labels.length;
    const barW = Math.min(20, Math.max(6, slotW * 0.34));

    let gridSvg = '';
    for (let s = 0; s <= 3; s++) {
      const val = (maxVal / 3) * s;
      const y = pad.top + plotH - (val / maxVal) * plotH;
      gridSvg += `
        <line x1="${pad.left}" y1="${y}" x2="${W - pad.right}" y2="${y}" stroke="rgba(255,255,255,0.06)" />
        <text x="${pad.left - 8}" y="${y + 4}" text-anchor="end" fill="#8E9E93" font-size="11" font-family="ui-monospace,monospace">${fmtCompact(val)}</text>
      `;
    }

    let barsSvg = '';
    labels.forEach((lbl, i) => {
      const center = pad.left + i * slotW + slotW / 2;
      const hA = (valsA[i] / maxVal) * plotH;
      const hB = (valsB[i] / maxVal) * plotH;
      barsSvg += `
        <rect x="${(center - barW - 2).toFixed(1)}" y="${(pad.top + plotH - hA).toFixed(1)}" width="${barW.toFixed(1)}" height="${Math.max(1, hA).toFixed(1)}" rx="3" fill="#00D632">
          <title>${esc(nameA)} — ${esc(lbl)}: ${fmtMoney(valsA[i])}</title>
        </rect>
        <rect x="${(center + 2).toFixed(1)}" y="${(pad.top + plotH - hB).toFixed(1)}" width="${barW.toFixed(1)}" height="${Math.max(1, hB).toFixed(1)}" rx="3" fill="#38BDF8">
          <title>${esc(nameB)} — ${esc(lbl)}: ${fmtMoney(valsB[i])}</title>
        </rect>
        <text x="${center.toFixed(1)}" y="${H - 10}" text-anchor="middle" fill="#8E9E93" font-size="11">${esc(lbl)}</text>
      `;
    });

    container.innerHTML = `
      <div class="chart-legend">
        <span class="chart-legend-item"><span class="chart-dot" style="background:#00D632"></span><strong>${esc(nameA)}</strong></span>
        <span class="chart-legend-item"><span class="chart-dot" style="background:#38BDF8"></span><strong>${esc(nameB)}</strong></span>
      </div>
      <div class="svg-scroll">
        <svg width="${W}" height="${H}" viewBox="0 0 ${W} ${H}" class="lm-svg" role="img" aria-label="Period comparison chart">
          ${gridSvg}
          ${barsSvg}
        </svg>
      </div>
    `;
  }

  /**
   * Calendar Activity Heatmap (last 16 weeks from slice max date)
   */
  function renderCalendarHeatmap(container, transactions) {
    if (!container) return;
    if (!transactions.length) {
      container.innerHTML = '<div class="empty-chart">No transactions to map onto calendar.</div>';
      return;
    }

    const byDay = {};
    let maxDateStr = '';
    let maxDayAmt = 0;

    transactions.forEach((t) => {
      if (!t.date) return;
      if (t.date > maxDateStr) maxDateStr = t.date;
      byDay[t.date] = (byDay[t.date] || 0) + Number(t.amount || 0);
      if (byDay[t.date] > maxDayAmt) maxDayAmt = byDay[t.date];
    });

    const endDt = new Date(maxDateStr + 'T12:00:00');
    const weeks = 16;
    const startDt = new Date(endDt);
    startDt.setDate(startDt.getDate() - (weeks * 7 - 1));
    // Align to Sunday
    startDt.setDate(startDt.getDate() - startDt.getDay());

    let cellsHtml = '';
    const cursor = new Date(startDt);
    const totalDays = weeks * 7;

    for (let i = 0; i < totalDays; i++) {
      const iso = cursor.toISOString().slice(0, 10);
      const amt = byDay[iso] || 0;
      let level = 0;
      if (amt > 0 && maxDayAmt > 0) {
        const ratio = amt / maxDayAmt;
        level = ratio > 0.7 ? 4 : ratio > 0.4 ? 3 : ratio > 0.15 ? 2 : 1;
      }
      cellsHtml += `<div class="heat-cell lvl-${level}" title="${iso}: ${fmtMoney(amt)}"></div>`;
      cursor.setDate(cursor.getDate() + 1);
    }

    container.innerHTML = `
      <div class="heat-meta">
        <span class="muted">16-week activity ending <strong>${esc(maxDateStr)}</strong></span>
        <span class="heat-scale muted">Less <i class="heat-cell lvl-0"></i><i class="heat-cell lvl-1"></i><i class="heat-cell lvl-2"></i><i class="heat-cell lvl-3"></i><i class="heat-cell lvl-4"></i> More</span>
      </div>
      <div class="heat-grid">${cellsHtml}</div>
    `;
  }

  global.LMoneyCharts = {
    MONTHS,
    SERIES_COLORS,
    fmtMoney,
    renderConcurrentYearlyChart,
    renderMonthlyBarChart,
    renderComparisonBars,
    renderCalendarHeatmap
  };
})(window);
