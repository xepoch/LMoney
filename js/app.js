/**
 * L Money — Main Application Controller (app.js)
 * Coordinates IndexedDB 7-day sessions, hierarchical filtering, modular widgets,
 * multi-file Drop & Destroy parsing, built-in Inspector, Reports & Comparisons,
 * and Plain CSV / Encrypted .lmoney Vault export & unlock.
 */
(function () {
  'use strict';

  const MONTHS = ['Jan', 'Feb', 'Mar', 'Apr', 'May', 'Jun', 'Jul', 'Aug', 'Sep', 'Oct', 'Nov', 'Dec'];
  const DOW_NAMES = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];

  const state = {
    view: 'dashboard',
    transactions: [],
    widgets: [],
    batches: [],
    session: null,
    filters: {
      account: 'all',
      recipient: 'all',
      year: 'all',
      month: 'all',
      direction: 'all',
      start: '',
      end: '',
      search: ''
    },
    sort: { col: 'date', dir: 'desc' },
    yearlyChartDir: 'sent',
    staged: null, // { uniqueNew, duplicates, filteredCount, fileResults, batchAccount }
    pendingVault: null // { fileName, vaultText }
  };

  function $(id) { return document.getElementById(id); }

  function esc(v) {
    return String(v ?? '')
      .replace(/&/g, '&amp;')
      .replace(/</g, '&lt;')
      .replace(/>/g, '&gt;')
      .replace(/"/g, '&quot;');
  }

  function fmtMoney(n) {
    return '$' + Number(n || 0).toLocaleString('en-US', { minimumFractionDigits: 2, maximumFractionDigits: 2 });
  }

  function fmtShortDate(iso) {
    if (!iso || iso.length < 10) return iso || '';
    const [y, m, d] = iso.slice(0, 10).split('-').map(Number);
    if (!y || !m || !d) return iso;
    const dt = new Date(y, m - 1, d, 12, 0, 0);
    return dt.toLocaleDateString('en-US', { month: 'short', day: 'numeric', year: 'numeric' });
  }

  function accountBadgeClass(acc) {
    const a = String(acc || '').toLowerCase();
    if (a === 'cashapp_main') return 'badge-cashapp_main';
    if (a === 'cashapp_pink') return 'badge-cashapp_pink';
    if (a === 'paypal') return 'badge-paypal';
    if (a === 'chime') return 'badge-chime';
    return 'badge-other';
  }

  let toastTimer = null;
  function showToast(msg) {
    const el = $('toast');
    if (!el) return;
    el.textContent = msg;
    el.hidden = false;
    clearTimeout(toastTimer);
    toastTimer = setTimeout(() => { el.hidden = true; }, 3400);
  }

  function downloadFile(content, filename, mime = 'text/plain;charset=utf-8;') {
    const blob = new Blob([content], { type: mime });
    const url = URL.createObjectURL(blob);
    const a = document.createElement('a');
    a.href = url;
    a.download = filename;
    a.style.display = 'none';
    document.body.appendChild(a);
    a.click();
    setTimeout(() => {
      document.body.removeChild(a);
      URL.revokeObjectURL(url);
    }, 1200);
  }

  // Modern Web Guidance: light-dismiss fallback for browsers without native closedby (Safari)
  function setupDialogFallbacks() {
    if (!('closedBy' in HTMLDialogElement.prototype)) {
      const outside = (e, dialog) => {
        const r = dialog.getBoundingClientRect();
        return e.clientX < r.left || e.clientX > r.right || e.clientY < r.top || e.clientY > r.bottom;
      };
      for (const dialog of document.querySelectorAll('dialog[closedby="any"]')) {
        let pressedOutside = false;
        dialog.addEventListener('pointerdown', (e) => { pressedOutside = outside(e, dialog); });
        dialog.addEventListener('pointerup', (e) => {
          if (pressedOutside && outside(e, dialog)) dialog.close();
          pressedOutside = false;
        });
      }
    }

    document.querySelectorAll('[data-close-dialog]').forEach((btn) => {
      btn.addEventListener('click', () => {
        const dlg = $(btn.dataset.closeDialog);
        if (dlg && dlg.open) dlg.close();
      });
    });
  }

  // ==================== FILTERING ====================
  function getFilteredTransactions(customFilters = null) {
    const f = customFilters || state.filters;
    const q = (f.search || '').trim().toLowerCase();

    return state.transactions.filter((tx) => {
      if (f.account && f.account !== 'all' && tx.account !== f.account) return false;
      if (f.recipient && f.recipient !== 'all' && tx.recipient !== f.recipient) return false;
      if (f.year && f.year !== 'all' && (!tx.date || !tx.date.startsWith(f.year))) return false;
      if (f.month && f.month !== 'all' && (!tx.date || tx.date.slice(5, 7) !== f.month)) return false;
      if (f.direction && f.direction !== 'all' && tx.type !== f.direction) return false;
      if (f.start && tx.date < f.start) return false;
      if (f.end && tx.date > f.end) return false;
      if (q) {
        const hay = `${tx.date} ${tx.account} ${tx.recipient} ${tx.cashtag} ${tx.note} ${tx.category} ${tx.amount} ${tx.source_file}`.toLowerCase();
        if (!hay.includes(q)) return false;
      }
      return true;
    });
  }

  function populateFilterDropdowns() {
    const accounts = Array.from(new Set(state.transactions.map((t) => t.account).filter(Boolean))).sort();
    const years = Array.from(new Set(state.transactions.map((t) => (t.date || '').slice(0, 4)).filter((y) => /^\d{4}$/.test(y)))).sort().reverse();

    // Recipients scoped by active account so drill-down feels intuitive
    const recSource = state.filters.account === 'all'
      ? state.transactions
      : state.transactions.filter((t) => t.account === state.filters.account);
    const recTotals = {};
    recSource.forEach((t) => {
      recTotals[t.recipient] = (recTotals[t.recipient] || 0) + Number(t.amount || 0);
    });
    const recipients = Object.keys(recTotals).sort((a, b) => recTotals[b] - recTotals[a]);

    const setOptions = (sel, items, defaultLabel, currentVal) => {
      sel.innerHTML = `<option value="all">${defaultLabel}</option>` +
        items.map((v) => `<option value="${esc(v)}">${esc(v)}</option>`).join('');
      sel.value = items.includes(currentVal) ? currentVal : 'all';
      return sel.value;
    };

    state.filters.account = setOptions($('fAccount'), accounts, 'All Accounts (Master)', state.filters.account);
    state.filters.recipient = setOptions($('fRecipient'), recipients, 'All Recipients', state.filters.recipient);
    state.filters.year = setOptions($('fYear'), years, 'All Years', state.filters.year);

    // Also update Add Module account dropdown
    const modAcc = $('modAccount');
    if (modAcc) {
      const prev = modAcc.value;
      modAcc.innerHTML = '<option value="all">All Accounts (Master)</option>' +
        accounts.map((a) => `<option value="${esc(a)}">${esc(a)}</option>`).join('');
      if (accounts.includes(prev)) modAcc.value = prev;
    }
  }

  function renderHierarchyCrumb() {
    const parts = ['<strong>Master</strong>'];
    if (state.filters.account !== 'all') parts.push(`<strong>${esc(state.filters.account)}</strong>`);
    if (state.filters.recipient !== 'all') parts.push(`<strong>${esc(state.filters.recipient)}</strong>`);
    if (state.filters.year !== 'all') parts.push(`<strong>${esc(state.filters.year)}</strong>`);
    if (state.filters.month !== 'all') parts.push(`<strong>${MONTHS[Number(state.filters.month) - 1] || state.filters.month}</strong>`);
    if (state.filters.direction !== 'all') parts.push(`<span class="muted">(${esc(state.filters.direction)})</span>`);
    $('hierarchyCrumb').innerHTML = `<span>Slice:</span> ${parts.join(' <span class="muted">→</span> ')}`;
  }

  // ==================== DASHBOARD RENDERING ====================
  function renderDashboard() {
    const list = getFilteredTransactions();
    const sent = list.filter((t) => t.type === 'sent');
    const rec = list.filter((t) => t.type === 'received');

    const totalOut = sent.reduce((s, t) => s + Number(t.amount || 0), 0);
    const totalIn = rec.reduce((s, t) => s + Number(t.amount || 0), 0);
    const net = totalIn - totalOut;
    const avg = list.length ? (totalOut + totalIn) / list.length : 0;

    $('kpiOutflow').textContent = fmtMoney(totalOut);
    $('kpiOutflowSub').textContent = `${sent.length} sent transaction${sent.length === 1 ? '' : 's'}`;
    $('kpiInflow').textContent = fmtMoney(totalIn);
    $('kpiInflowSub').textContent = `${rec.length} received transaction${rec.length === 1 ? '' : 's'}`;

    const netEl = $('kpiNet');
    netEl.textContent = `${net >= 0 ? '+' : '-'}${fmtMoney(Math.abs(net))}`;
    netEl.className = `kpi-value tabular ${net >= 0 ? 'text-green' : 'text-red'}`;

    const dates = list.map((t) => t.date).filter(Boolean).sort();
    $('kpiRangeSub').textContent = dates.length ? `${dates[0]} → ${dates[dates.length - 1]}` : 'No entries in slice';
    $('kpiAvg').textContent = fmtMoney(avg);
    $('kpiCountSub').textContent = `${list.length} total entries in slice`;

    // Rolling Periods (anchored to latest date in active slice)
    const maxDate = dates.length ? dates[dates.length - 1] : '';
    $('rollingAnchorLabel').textContent = maxDate ? `Ending ${fmtShortDate(maxDate)}` : '';

    const sumDays = (days) => {
      if (!maxDate) return 0;
      const anchor = new Date(maxDate + 'T12:00:00');
      const cutoff = new Date(anchor);
      cutoff.setDate(cutoff.getDate() - days);
      const cutoffIso = cutoff.toISOString().slice(0, 10);
      return sent
        .filter((t) => t.date >= cutoffIso && t.date <= maxDate)
        .reduce((acc, t) => acc + Number(t.amount || 0), 0);
    };

    $('pWeek').textContent = fmtMoney(sumDays(7));
    $('pMonth').textContent = fmtMoney(sumDays(30));
    $('p3Month').textContent = fmtMoney(sumDays(90));
    $('p6Month').textContent = fmtMoney(sumDays(180));
    $('pYear').textContent = fmtMoney(sumDays(365));

    // Concurrent Yearly Chart
    window.LMoneyCharts.renderConcurrentYearlyChart($('concurrentChartWrap'), list, state.yearlyChartDir);

    // Account Breakdown Bars
    renderAccountBars(list);

    // Yearly Database Inventory
    renderYearlyInventory(list);

    // Custom Mounted Modules
    renderCustomModules();

    // Transaction Table
    renderTransactionTable(list);
  }

  function renderAccountBars(list) {
    const el = $('accountBars');
    if (!list.length) {
      el.innerHTML = '<div class="muted" style="font-size:13px;">No transactions in slice.</div>';
      return;
    }
    const byAcc = {};
    list.forEach((t) => {
      const k = t.account || 'general';
      if (!byAcc[k]) byAcc[k] = { total: 0, count: 0 };
      byAcc[k].total += Number(t.amount || 0);
      byAcc[k].count++;
    });
    const entries = Object.entries(byAcc).sort((a, b) => b[1].total - a[1].total);
    const maxTotal = entries[0][1].total || 1;
    const grandTotal = entries.reduce((s, [, v]) => s + v.total, 0) || 1;

    el.innerHTML = entries.map(([acc, d]) => {
      const pct = Math.round((d.total / grandTotal) * 100);
      const width = Math.max(4, Math.round((d.total / maxTotal) * 100));
      return `
        <div class="bar-row" data-drill-account="${esc(acc)}" role="button" tabindex="0">
          <div class="bar-meta">
            <span><span class="badge ${accountBadgeClass(acc)}">${esc(acc)}</span> <span class="muted" style="font-size:12px;">${d.count} tx · ${pct}%</span></span>
            <strong class="tabular">${fmtMoney(d.total)}</strong>
          </div>
          <div class="bar-track"><div class="bar-fill" style="width:${width}%"></div></div>
        </div>
      `;
    }).join('');
  }

  function renderYearlyInventory(list) {
    const el = $('yearsList');
    if (!list.length) {
      el.innerHTML = '<div class="muted" style="font-size:13px;">No years recorded yet.</div>';
      return;
    }
    const byYr = {};
    list.forEach((t) => {
      const yr = (t.date || '').slice(0, 4);
      if (!/^\d{4}$/.test(yr)) return;
      if (!byYr[yr]) byYr[yr] = { min: t.date, max: t.date, sent: 0, rec: 0, count: 0 };
      if (t.type === 'received') byYr[yr].rec += Number(t.amount || 0);
      else byYr[yr].sent += Number(t.amount || 0);
      byYr[yr].count++;
      if (t.date < byYr[yr].min) byYr[yr].min = t.date;
      if (t.date > byYr[yr].max) byYr[yr].max = t.date;
    });

    const years = Object.keys(byYr).sort().reverse();
    el.innerHTML = years.map((yr) => {
      const d = byYr[yr];
      return `
        <div class="year-row" data-drill-year="${esc(yr)}" role="button" tabindex="0">
          <div>
            <div style="font-weight:700; font-size:15px;">Year ${esc(yr)}</div>
            <div class="muted" style="font-size:12px;">${esc(d.min)} → ${esc(d.max)} · ${d.count} tx</div>
          </div>
          <div style="text-align:right;">
            <div class="tabular text-red" style="font-weight:800; font-size:15px;">-${fmtMoney(d.sent)}</div>
            ${d.rec > 0 ? `<div class="tabular text-green" style="font-size:12px;">+${fmtMoney(d.rec)}</div>` : ''}
          </div>
        </div>
      `;
    }).join('');
  }

  function renderTransactionTable(list) {
    const { col, dir } = state.sort;
    const mul = dir === 'asc' ? 1 : -1;
    const sorted = list.slice().sort((a, b) => {
      if (col === 'amount') return (Number(a.amount) - Number(b.amount)) * mul;
      return String(a[col] || '').localeCompare(String(b[col] || '')) * mul;
    });

    $('tableCount').textContent = sorted.length;
    const tbody = $('txTableBody');
    if (!sorted.length) {
      tbody.innerHTML = '<tr><td colspan="6" class="muted" style="text-align:center; padding:22px;">No matching transactions.</td></tr>';
      return;
    }

    const cap = 400;
    const displayRows = sorted.slice(0, cap);
    tbody.innerHTML = displayRows.map((tx) => {
      const isRec = tx.type === 'received';
      const noteText = tx.note || tx.category || '—';
      return `
        <tr>
          <td data-label="Date" class="tabular">${esc(fmtShortDate(tx.date))}</td>
          <td data-label="Account"><span class="badge ${accountBadgeClass(tx.account)}">${esc(tx.account)}</span></td>
          <td data-label="Recipient">
            <strong>${esc(tx.recipient)}</strong>
            ${tx.cashtag ? `<div class="muted tabular" style="font-size:11.5px;">${esc(tx.cashtag)}</div>` : ''}
          </td>
          <td data-label="Direction" class="${isRec ? 'text-green' : 'text-red'}" style="font-weight:700; font-size:12px;">${isRec ? 'Received' : 'Sent'}</td>
          <td data-label="Note / Category">${esc(noteText)}</td>
          <td data-label="Amount" class="num-col tabular ${isRec ? 'text-green' : 'text-text'}" style="font-weight:700;">${isRec ? '+' : '-'}${fmtMoney(tx.amount)}</td>
        </tr>
      `;
    }).join('') + (sorted.length > cap
      ? `<tr><td colspan="6" class="muted" style="text-align:center;">Showing first ${cap} of ${sorted.length} rows. Narrow filters or export CSV for full list.</td></tr>`
      : '');
  }

  // ==================== CUSTOM MODULES ====================
  function getWidgetTransactions(w) {
    let rows = state.transactions.slice();
    if (w.account && w.account !== 'all') rows = rows.filter((t) => t.account === w.account);
    if (w.direction && w.direction !== 'all') rows = rows.filter((t) => t.type === w.direction);
    if (w.recipient) {
      const q = w.recipient.toLowerCase();
      rows = rows.filter((t) => `${t.recipient} ${t.cashtag} ${t.note} ${t.category}`.toLowerCase().includes(q));
    }
    if (w.period && w.period !== 'all') {
      const days = Number(w.period);
      const dates = rows.map((t) => t.date).filter(Boolean).sort();
      if (dates.length && Number.isFinite(days)) {
        const maxDate = dates[dates.length - 1];
        const dt = new Date(maxDate + 'T12:00:00');
        dt.setDate(dt.getDate() - days);
        const cut = dt.toISOString().slice(0, 10);
        rows = rows.filter((t) => t.date >= cut && t.date <= maxDate);
      }
    }
    return rows;
  }

  function renderCustomModules() {
    const sec = $('customModulesSection');
    const grid = $('customModulesGrid');
    if (!state.widgets.length) {
      sec.hidden = true;
      return;
    }
    sec.hidden = false;

    grid.innerHTML = state.widgets.map((w, idx) => {
      const rows = getWidgetTransactions(w);
      const total = rows.reduce((s, t) => s + Number(t.amount || 0), 0);
      const avg = rows.length ? total / rows.length : 0;
      const maxTx = rows.reduce((m, t) => Math.max(m, Number(t.amount || 0)), 0);
      const scopeTag = `${w.account === 'all' ? 'Master' : w.account} · ${w.period === 'all' ? 'All Time' : `Last ${w.period}d`}${w.recipient ? ` · "${w.recipient}"` : ''}`;

      let bodyHtml = '';
      if (w.type === 'total') {
        bodyHtml = `
          <div class="kpi-value tabular">${fmtMoney(total)}</div>
          <div class="muted" style="font-size:12.5px;">${rows.length} matching transactions · Avg ${fmtMoney(avg)}</div>
        `;
      } else if (w.type === 'count') {
        bodyHtml = `
          <div class="kpi-value tabular">${rows.length} <span style="font-size:14px; font-weight:500;" class="muted">entries</span></div>
          <div class="muted" style="font-size:12.5px;">Total ${fmtMoney(total)} · Avg ${fmtMoney(avg)} · Peak ${fmtMoney(maxTx)}</div>
        `;
      } else if (w.type === 'monthly_chart') {
        bodyHtml = `<div id="modChart_${esc(w.id)}"></div>`;
      } else if (w.type === 'calendar') {
        bodyHtml = `<div id="modCal_${esc(w.id)}"></div>`;
      } else if (w.type === 'categories') {
        const groups = {};
        rows.forEach((r) => {
          const k = r.category || r.note || 'Uncategorized';
          groups[k] = (groups[k] || 0) + Number(r.amount || 0);
        });
        const top = Object.entries(groups).sort((a, b) => b[1] - a[1]).slice(0, 6);
        const topMax = top.length ? top[0][1] : 1;
        bodyHtml = top.length ? `<div class="bar-list">${top.map(([k, v]) => `
          <div>
            <div class="bar-meta"><span>${esc(k)}</span><strong class="tabular">${fmtMoney(v)}</strong></div>
            <div class="bar-track"><div class="bar-fill" style="width:${Math.max(4, Math.round((v / topMax) * 100))}%"></div></div>
          </div>`).join('')}</div>` : '<div class="muted" style="font-size:13px;">No matching rows.</div>';
      } else if (w.type === 'table') {
        const recent = rows.slice().sort((a, b) => b.date.localeCompare(a.date)).slice(0, 8);
        bodyHtml = recent.length ? `<div class="bar-list">${recent.map((r) => `
          <div class="bar-meta" style="padding:4px 0; border-bottom:1px solid var(--border);">
            <span><span class="muted tabular" style="font-size:11.5px;">${esc(r.date)}</span> <strong>${esc(r.recipient)}</strong></span>
            <span class="tabular ${r.type === 'received' ? 'text-green' : ''}">${r.type === 'received' ? '+' : '-'}${fmtMoney(r.amount)}</span>
          </div>`).join('')}</div>` : '<div class="muted" style="font-size:13px;">No matching rows.</div>';
      }

      return `
        <article class="module-card">
          <div class="card-head" style="margin-bottom:0;">
            <div>
              <div style="font-weight:700; font-size:14.5px;">${esc(w.title)}</div>
              <div class="muted" style="font-size:11.5px;">${esc(scopeTag)}</div>
            </div>
            <div class="module-actions">
              ${idx > 0 ? `<button type="button" class="icon-btn" data-move-widget="${esc(w.id)}" data-dir="-1" title="Move up" aria-label="Move up">↑</button>` : ''}
              ${idx < state.widgets.length - 1 ? `<button type="button" class="icon-btn" data-move-widget="${esc(w.id)}" data-dir="1" title="Move down" aria-label="Move down">↓</button>` : ''}
              <button type="button" class="icon-btn" data-del-widget="${esc(w.id)}" title="Remove module" aria-label="Remove module">✕</button>
            </div>
          </div>
          ${bodyHtml}
        </article>
      `;
    }).join('');

    // Render SVG charts inside mounted modules
    state.widgets.forEach((w) => {
      if (w.type === 'monthly_chart') {
        window.LMoneyCharts.renderMonthlyBarChart($(`modChart_${w.id}`), getWidgetTransactions(w));
      } else if (w.type === 'calendar') {
        window.LMoneyCharts.renderCalendarHeatmap($(`modCal_${w.id}`), getWidgetTransactions(w));
      }
    });
  }

  // ==================== REPORTS & COMPARISONS ====================
  function renderReports() {
    const list = getFilteredTransactions();
    const sent = list.filter((t) => state.filters.direction === 'received' ? t.type === 'received' : t.type === 'sent');

    // Category / Note Breakdown
    const catMap = {};
    sent.forEach((t) => {
      const k = t.category || t.note || 'Uncategorized';
      if (!catMap[k]) catMap[k] = { total: 0, count: 0 };
      catMap[k].total += Number(t.amount || 0);
      catMap[k].count++;
    });
    renderSimpleBars($('categoryBars'), Object.entries(catMap).sort((a, b) => b[1].total - a[1].total).slice(0, 8));

    // Top Recipients
    const recMap = {};
    sent.forEach((t) => {
      const k = t.recipient || 'Unknown';
      if (!recMap[k]) recMap[k] = { total: 0, count: 0 };
      recMap[k].total += Number(t.amount || 0);
      recMap[k].count++;
    });
    renderSimpleBars($('recipientBars'), Object.entries(recMap).sort((a, b) => b[1].total - a[1].total).slice(0, 8), '#38BDF8');

    // Day of Week Habits
    const dowTotals = DOW_NAMES.map((name) => [name, { total: 0, count: 0 }]);
    sent.forEach((t) => {
      if (!t.date || t.date.length < 10) return;
      const dt = new Date(t.date + 'T12:00:00');
      const d = dt.getDay();
      if (d >= 0 && d <= 6) {
        dowTotals[d][1].total += Number(t.amount || 0);
        dowTotals[d][1].count++;
      }
    });
    renderSimpleBars($('dowBars'), dowTotals, '#FFB020');

    // Heatmap
    window.LMoneyCharts.renderCalendarHeatmap($('reportsHeatmapWrap'), sent);

    // Period-over-Period Comparison
    renderComparisonControlsAndChart();
  }

  function renderSimpleBars(el, entries, color = '#00D632') {
    if (!entries.length) {
      el.innerHTML = '<div class="muted" style="font-size:13px;">No data in current slice.</div>';
      return;
    }
    const maxVal = Math.max(...entries.map(([, v]) => v.total), 1);
    el.innerHTML = entries.map(([label, d]) => {
      const width = Math.max(3, Math.round((d.total / maxVal) * 100));
      return `
        <div>
          <div class="bar-meta">
            <span><strong>${esc(label)}</strong> <span class="muted" style="font-size:12px;">(${d.count} tx)</span></span>
            <span class="tabular">${fmtMoney(d.total)}</span>
          </div>
          <div class="bar-track"><div class="bar-fill" style="width:${width}%; background:${color};"></div></div>
        </div>
      `;
    }).join('');
  }

  function renderComparisonControlsAndChart() {
    const preset = $('comparePreset').value;
    const ctrlWrap = $('compareControls');
    const baseTx = state.transactions.filter((t) => {
      if (state.filters.account !== 'all' && t.account !== state.filters.account) return false;
      if (state.filters.recipient !== 'all' && t.recipient !== state.filters.recipient) return false;
      if (state.filters.direction !== 'all' && t.type !== state.filters.direction) return false;
      return true;
    });

    const years = Array.from(new Set(baseTx.map((t) => (t.date || '').slice(0, 4)).filter((y) => /^\d{4}$/.test(y)))).sort().reverse();
    const ymList = Array.from(new Set(baseTx.map((t) => (t.date || '').slice(0, 7)).filter((y) => /^\d{4}-\d{2}$/.test(y)))).sort().reverse();

    if (preset === 'yoy') {
      const yA = $('cmpYearA')?.value && years.includes($('cmpYearA').value) ? $('cmpYearA').value : (years[0] || '');
      const yB = $('cmpYearB')?.value && years.includes($('cmpYearB').value) ? $('cmpYearB').value : (years[1] || years[0] || '');
      if (ctrlWrap.dataset.mode !== 'yoy' || ctrlWrap.dataset.keys !== years.join(',')) {
        ctrlWrap.dataset.mode = 'yoy';
        ctrlWrap.dataset.keys = years.join(',');
        ctrlWrap.innerHTML = `
          <div class="filter-cell"><label for="cmpYearA">Period A (Year)</label><select id="cmpYearA" class="field-select">${years.map((y) => `<option value="${y}">${y}</option>`).join('')}</select></div>
          <div class="filter-cell"><label for="cmpYearB">Period B (Year)</label><select id="cmpYearB" class="field-select">${years.map((y) => `<option value="${y}">${y}</option>`).join('')}</select></div>
        `;
        if ($('cmpYearA')) { $('cmpYearA').value = yA; $('cmpYearA').addEventListener('change', renderComparisonControlsAndChart); }
        if ($('cmpYearB')) { $('cmpYearB').value = yB; $('cmpYearB').addEventListener('change', renderComparisonControlsAndChart); }
      }
      const selA = $('cmpYearA')?.value || yA;
      const selB = $('cmpYearB')?.value || yB;
      const rowsA = baseTx.filter((t) => t.date.startsWith(selA));
      const rowsB = baseTx.filter((t) => t.date.startsWith(selB));
      const arrA = new Array(12).fill(0);
      const arrB = new Array(12).fill(0);
      rowsA.forEach((t) => { const m = parseInt(t.date.slice(5, 7), 10) - 1; if (m >= 0 && m < 12) arrA[m] += Number(t.amount || 0); });
      rowsB.forEach((t) => { const m = parseInt(t.date.slice(5, 7), 10) - 1; if (m >= 0 && m < 12) arrB[m] += Number(t.amount || 0); });
      updateComparisonReadout(selA || 'Period A', selB || 'Period B', rowsA, rowsB, MONTHS, arrA, arrB);
    } else if (preset === 'mom') {
      const mA = $('cmpMoA')?.value && ymList.includes($('cmpMoA').value) ? $('cmpMoA').value : (ymList[0] || '');
      const mB = $('cmpMoB')?.value && ymList.includes($('cmpMoB').value) ? $('cmpMoB').value : (ymList[1] || ymList[0] || '');
      if (ctrlWrap.dataset.mode !== 'mom' || ctrlWrap.dataset.keys !== ymList.join(',')) {
        ctrlWrap.dataset.mode = 'mom';
        ctrlWrap.dataset.keys = ymList.join(',');
        ctrlWrap.innerHTML = `
          <div class="filter-cell"><label for="cmpMoA">Month A</label><select id="cmpMoA" class="field-select">${ymList.map((m) => `<option value="${m}">${m}</option>`).join('')}</select></div>
          <div class="filter-cell"><label for="cmpMoB">Month B</label><select id="cmpMoB" class="field-select">${ymList.map((m) => `<option value="${m}">${m}</option>`).join('')}</select></div>
        `;
        if ($('cmpMoA')) { $('cmpMoA').value = mA; $('cmpMoA').addEventListener('change', renderComparisonControlsAndChart); }
        if ($('cmpMoB')) { $('cmpMoB').value = mB; $('cmpMoB').addEventListener('change', renderComparisonControlsAndChart); }
      }
      const selA = $('cmpMoA')?.value || mA;
      const selB = $('cmpMoB')?.value || mB;
      const rowsA = baseTx.filter((t) => t.date.startsWith(selA));
      const rowsB = baseTx.filter((t) => t.date.startsWith(selB));
      const accounts = Array.from(new Set([...rowsA, ...rowsB].map((t) => t.account))).sort();
      const arrA = accounts.map((a) => rowsA.filter((t) => t.account === a).reduce((s, t) => s + Number(t.amount || 0), 0));
      const arrB = accounts.map((a) => rowsB.filter((t) => t.account === a).reduce((s, t) => s + Number(t.amount || 0), 0));
      updateComparisonReadout(selA || 'Month A', selB || 'Month B', rowsA, rowsB, accounts, arrA, arrB);
    } else {
      if (ctrlWrap.dataset.mode !== 'custom') {
        ctrlWrap.dataset.mode = 'custom';
        const dates = baseTx.map((t) => t.date).sort();
        const maxD = dates[dates.length - 1] || '2026-12-01';
        ctrlWrap.innerHTML = `
          <div class="filter-cell"><label for="cmpA1">Period A Start</label><input type="date" id="cmpA1" class="field-input" value="${maxD.slice(0, 4)}-07-01" /></div>
          <div class="filter-cell"><label for="cmpA2">Period A End</label><input type="date" id="cmpA2" class="field-input" value="${maxD}" /></div>
          <div class="filter-cell"><label for="cmpB1">Period B Start</label><input type="date" id="cmpB1" class="field-input" value="${maxD.slice(0, 4)}-01-01" /></div>
          <div class="filter-cell"><label for="cmpB2">Period B End</label><input type="date" id="cmpB2" class="field-input" value="${maxD.slice(0, 4)}-06-30" /></div>
        `;
        ['cmpA1', 'cmpA2', 'cmpB1', 'cmpB2'].forEach((id) => $(id).addEventListener('change', renderComparisonControlsAndChart));
      }
      const a1 = $('cmpA1').value, a2 = $('cmpA2').value, b1 = $('cmpB1').value, b2 = $('cmpB2').value;
      const rowsA = baseTx.filter((t) => t.date >= a1 && t.date <= a2);
      const rowsB = baseTx.filter((t) => t.date >= b1 && t.date <= b2);
      const accounts = Array.from(new Set([...rowsA, ...rowsB].map((t) => t.account))).sort();
      const arrA = accounts.map((a) => rowsA.filter((t) => t.account === a).reduce((s, t) => s + Number(t.amount || 0), 0));
      const arrB = accounts.map((a) => rowsB.filter((t) => t.account === a).reduce((s, t) => s + Number(t.amount || 0), 0));
      updateComparisonReadout(`${a1}..${a2}`, `${b1}..${b2}`, rowsA, rowsB, accounts, arrA, arrB);
    }
  }

  function updateComparisonReadout(nameA, nameB, rowsA, rowsB, labels, arrA, arrB) {
    const sumA = rowsA.reduce((s, t) => s + Number(t.amount || 0), 0);
    const sumB = rowsB.reduce((s, t) => s + Number(t.amount || 0), 0);
    const diff = sumA - sumB;
    const pct = sumB > 0 ? ((diff / sumB) * 100).toFixed(1) : (sumA > 0 ? '100.0' : '0.0');

    $('cmpLabelA').textContent = nameA;
    $('cmpValA').textContent = fmtMoney(sumA);
    $('cmpCountA').textContent = `${rowsA.length} transactions`;
    $('cmpLabelB').textContent = nameB;
    $('cmpValB').textContent = fmtMoney(sumB);
    $('cmpCountB').textContent = `${rowsB.length} transactions`;

    const dEl = $('cmpDelta');
    dEl.textContent = `${diff >= 0 ? '+' : '-'}${fmtMoney(Math.abs(diff))}`;
    dEl.className = `kpi-value tabular ${diff > 0 ? 'text-amber' : 'text-green'}`;
    $('cmpPct').textContent = `${diff >= 0 ? '+' : ''}${pct}% vs ${nameB}`;

    window.LMoneyCharts.renderComparisonBars($('compareChartWrap'), labels, arrA, arrB, nameA, nameB);
  }

  // ==================== SESSION & VAULT VIEW ====================
  async function renderSessionView() {
    state.session = await window.LMoneyDB.getSessionStatus();
    const pill = $('sessionPill');
    pill.textContent = `${state.session.remainingLabel}${state.session.hasUnsavedChanges ? ' · Unsaved' : ''}`;
    pill.classList.toggle('unsaved', Boolean(state.session.hasUnsavedChanges && state.transactions.length > 0));

    $('sessTxCount').textContent = state.transactions.length.toLocaleString();
    $('sessStorageMode').textContent = state.session.storageMode;
    $('sessCountdown').textContent = state.session.remainingLabel;
    $('sessBackupState').textContent = state.session.lastExportedAt
      ? `Last exported ${new Date(state.session.lastExportedAt).toLocaleString()}`
      : (state.transactions.length ? 'Not exported yet — export before 7d expiry' : 'Empty session');
    $('sessWidgetCount').textContent = state.widgets.length;

    const bList = $('batchHistoryList');
    if (!state.batches.length) {
      bList.innerHTML = '<div class="muted" style="font-size:13px;">No import batches recorded in this session yet.</div>';
    } else {
      bList.innerHTML = state.batches.map((b) => `
        <div class="year-row" style="cursor:default;">
          <div>
            <div style="font-weight:700; font-size:14px;">${esc(b.label || b.id)}</div>
            <div class="muted" style="font-size:12px;">${esc(new Date(b.importedAt).toLocaleString())} · +${b.addedCount} added · ${b.duplicateCount || 0} dupes skipped · ${b.filteredCount || 0} filtered</div>
          </div>
          <button type="button" class="btn btn-sm btn-danger" data-undo-batch="${esc(b.id)}">Undo Import</button>
        </div>
      `).join('');
    }
  }

  // ==================== IMPORT & INSPECTOR ====================
  function getActiveAccountOverride() {
    const custom = ($('importCustomAccount').value || '').trim().toLowerCase().replace(/\s+/g, '_');
    return custom || $('importAccountOverride').value || '';
  }

  async function handleIncomingFiles(fileList) {
    const files = Array.from(fileList || []);
    if (!files.length) return;

    const notice = $('importStatusNotice');
    notice.hidden = false;
    notice.textContent = `Parsing ${files.length} file(s) locally in browser memory...`;

    const accountOverride = getActiveAccountOverride();
    const fileResults = [];
    let allParsed = [];
    let totalFiltered = 0;

    for (const file of files) {
      try {
        const res = await window.LMoneyParser.parseFile(file, { accountOverride });
        if (res.isVault) {
          state.pendingVault = { fileName: res.fileName, vaultText: res.vaultText };
          $('unlockFileNameLabel').textContent = `File: ${res.fileName}. Enter your passphrase to decrypt locally.`;
          $('unlockPassInput').value = '';
          $('unlockErr').hidden = true;
          notice.hidden = true;
          $('unlockDialog').showModal();
          return;
        }
        fileResults.push(res);
        allParsed = allParsed.concat(res.rows || []);
        totalFiltered += res.filteredCount || 0;
      } catch (err) {
        fileResults.push({
          fileName: file.name,
          detectedFormat: 'Error',
          rows: [],
          filteredCount: 0,
          warnings: [err.message],
          diagnostics: [{ lineNum: 1, status: 'FILTERED', reason: err.message, raw: file.name }],
          rawPreview: `Error reading ${file.name}: ${err.message}`
        });
      }
    }

    stageParsedResults(allParsed, totalFiltered, fileResults);
  }

  function stageParsedResults(allParsed, totalFiltered, fileResults) {
    const { uniqueNew, duplicates } = window.LMoneyParser.deduplicate(allParsed, state.transactions);
    state.staged = { uniqueNew, duplicates, filteredCount: totalFiltered, fileResults };

    const notice = $('importStatusNotice');
    const errs = fileResults.flatMap((r) => r.warnings || []);
    notice.hidden = false;
    notice.textContent = `Parsed ${fileResults.length} source(s) in memory: ${uniqueNew.length} new rows ready · ${duplicates.length} duplicates skipped · ${totalFiltered} non-completed/noise filtered.` + (errs.length ? ` Warnings: ${errs.join('; ')}` : '');

    // Populate Staged Preview
    const card = $('stagedPreviewCard');
    card.hidden = false;
    $('stagedSummaryText').textContent = `${uniqueNew.length} new transaction(s) to merge · ${duplicates.length} duplicate(s) automatically skipped · ${totalFiltered} non-completed/noise row(s) filtered`;
    $('commitStagedBtn').disabled = uniqueNew.length === 0;

    const tbody = $('stagedTableBody');
    if (!uniqueNew.length) {
      tbody.innerHTML = '<tr><td colspan="7" class="muted" style="text-align:center; padding:18px;">All parsed rows are already in your ledger (0 new rows).</td></tr>';
    } else {
      tbody.innerHTML = uniqueNew.slice(0, 200).map((r) => `
        <tr>
          <td data-label="Date" class="tabular">${esc(r.date)}</td>
          <td data-label="Account"><span class="badge ${accountBadgeClass(r.account)}">${esc(r.account)}</span></td>
          <td data-label="Recipient">${esc(r.recipient)}</td>
          <td data-label="Direction" class="${r.type === 'received' ? 'text-green' : 'text-red'}">${esc(r.type)}</td>
          <td data-label="Note">${esc(r.note || '—')}</td>
          <td data-label="Amount" class="num-col tabular">${fmtMoney(r.amount)}</td>
          <td data-label="Source" class="muted">${esc(r.source_file)}</td>
        </tr>
      `).join('');
    }

    // Populate Built-in Inspector
    const inspCard = $('inspectorCard');
    inspCard.hidden = false;
    const sel = $('inspectorFileSelect');
    sel.innerHTML = fileResults.map((r, i) => `<option value="${i}">${esc(r.fileName || `Source ${i + 1}`)} (${esc(r.detectedFormat)})</option>`).join('');
    renderInspectorForIndex(0);
  }

  function renderInspectorForIndex(idx) {
    if (!state.staged || !state.staged.fileResults[idx]) return;
    const res = state.staged.fileResults[idx];
    $('inspectorRawPre').textContent = res.rawPreview || '(empty)';
    const diagBody = $('inspectorDiagBody');
    const list = (res.diagnostics || []).slice(0, 250);
    diagBody.innerHTML = list.length ? list.map((d) => `
      <tr>
        <td data-label="Line" class="tabular">${d.lineNum}</td>
        <td data-label="Status"><span class="status-pill status-${esc(d.status)}">${esc(d.status)}</span></td>
        <td data-label="Detail">
          <div>${esc(d.reason)}</div>
          <div class="muted tabular" style="font-size:11px; margin-top:2px;">${esc((d.raw || '').slice(0, 110))}</div>
        </td>
      </tr>
    `).join('') : '<tr><td colspan="3" class="muted">No diagnostics recorded.</td></tr>';
  }

  async function commitStagedImport() {
    if (!state.staged || !state.staged.uniqueNew.length) return;
    const batchId = `batch_${Date.now()}`;
    const names = state.staged.fileResults.map((r) => r.fileName || 'pasted').join(', ');
    const rowsToSave = state.staged.uniqueNew.map((r) => ({ ...r, batch_id: batchId }));
    const batchInfo = {
      id: batchId,
      label: names.length > 64 ? `${names.slice(0, 61)}...` : names,
      importedAt: new Date().toISOString(),
      addedCount: rowsToSave.length,
      duplicateCount: state.staged.duplicates.length,
      filteredCount: state.staged.filteredCount
    };

    await window.LMoneyDB.addTransactions(rowsToSave, batchInfo);

    // Discard staged raw file buffers immediately ("Drop, Dedupe & Destroy")
    state.staged = null;
    $('stagedPreviewCard').hidden = true;
    $('inspectorCard').hidden = true;
    $('importStatusNotice').hidden = true;
    $('multiFileInput').value = '';
    $('pasteRawInput').value = '';

    await refreshAll();
    showToast(`Imported ${rowsToSave.length} transactions · Raw files discarded.`);
    switchView('dashboard');
  }

  // ==================== DEMO DATASET ====================
  function buildDemoTransactions() {
    const accounts = ['cashapp_main', 'cashapp_pink', 'paypal', 'chime'];
    const entries = [
      ['2024-10-05', 'cashapp_main', 'Alex Rivera', '$arivera', 'sent', 175.00, 'Rent split', 'Housing'],
      ['2024-10-18', 'paypal', 'Cloud Hosting Co', '', 'sent', 42.50, 'Server renewal', 'Software'],
      ['2024-11-04', 'cashapp_main', 'Alex Rivera', '$arivera', 'sent', 210.00, 'Groceries & supplies', 'Groceries'],
      ['2024-11-22', 'cashapp_pink', 'Samira Patel', '$samirap', 'sent', 85.00, 'Dinner group', 'Dining'],
      ['2024-12-09', 'chime', 'Direct Payroll', '', 'received', 1420.00, 'Biweekly deposit', 'Income'],
      ['2024-12-14', 'cashapp_main', 'Alex Rivera', '$arivera', 'sent', 140.00, 'Holiday gift', 'Gifts'],
      ['2025-01-12', 'cashapp_main', 'Alex Rivera', '$arivera', 'sent', 180.00, 'Utilities', 'Bills'],
      ['2025-02-19', 'paypal', 'Design Tools Pro', '', 'sent', 29.99, 'Monthly plan', 'Software'],
      ['2025-03-08', 'cashapp_pink', 'Samira Patel', '$samirap', 'sent', 110.00, 'Concert tickets', 'Entertainment'],
      ['2025-04-21', 'chime', 'City Electric', '', 'sent', 94.20, 'Power bill', 'Bills'],
      ['2025-05-15', 'cashapp_main', 'Jordan Lee', '$jlee88', 'received', 120.00, 'Reimbursement', 'Received'],
      ['2025-06-03', 'cashapp_main', 'Alex Rivera', '$arivera', 'sent', 165.00, 'Groceries', 'Groceries'],
      ['2025-07-17', 'paypal', 'Online Market', '', 'sent', 74.50, 'Household', 'Shopping'],
      ['2025-08-28', 'cashapp_pink', 'Samira Patel', '$samirap', 'sent', 130.00, 'Road trip gas', 'Travel'],
      ['2025-09-11', 'chime', 'Fresh Mart', '', 'sent', 68.40, 'Weekly groceries', 'Groceries'],
      ['2025-10-25', 'cashapp_main', 'Alex Rivera', '$arivera', 'sent', 195.00, 'Shared bills', 'Bills'],
      ['2025-11-19', 'paypal', 'Cloud Hosting Co', '', 'sent', 42.50, 'Server renewal', 'Software'],
      ['2025-12-06', 'cashapp_pink', 'Samira Patel', '$samirap', 'sent', 150.00, 'Holiday dinner', 'Dining'],
      ['2026-01-14', 'cashapp_main', 'Alex Rivera', '$arivera', 'sent', 200.00, 'Utilities', 'Bills'],
      ['2026-02-10', 'chime', 'Direct Payroll', '', 'received', 1550.00, 'Biweekly deposit', 'Income'],
      ['2026-03-22', 'cashapp_pink', 'Samira Patel', '$samirap', 'sent', 95.00, 'Weekend brunch', 'Dining'],
      ['2026-04-09', 'paypal', 'Online Market', '', 'sent', 61.25, 'Supplies', 'Shopping'],
      ['2026-05-18', 'cashapp_main', 'Alex Rivera', '$arivera', 'sent', 145.00, 'Groceries', 'Groceries'],
      ['2026-06-27', 'chime', 'Metro Transit', '', 'sent', 48.00, 'Monthly pass', 'Transport'],
      ['2026-07-15', 'cashapp_main', 'Jordan Lee', '$jlee88', 'received', 85.00, 'Split bill', 'Received'],
      ['2026-08-19', 'cashapp_pink', 'Samira Patel', '$samirap', 'sent', 120.00, 'Trip booking', 'Travel'],
      ['2026-09-12', 'paypal', 'Design Tools Pro', '', 'sent', 29.99, 'Monthly plan', 'Software'],
      ['2026-10-08', 'cashapp_main', 'Alex Rivera', '$arivera', 'sent', 185.00, 'Shared bills', 'Bills'],
      ['2026-11-21', 'chime', 'Fresh Mart', '', 'sent', 79.60, 'Thanksgiving prep', 'Groceries'],
      ['2026-12-04', 'cashapp_main', 'Alex Rivera', '$arivera', 'sent', 115.00, 'December supplies', 'Groceries']
    ];
    return entries.map((e, i) => ({
      id: `demo-${String(i + 1).padStart(3, '0')}`,
      date: e[0], account: e[1] || accounts[0], recipient: e[2], cashtag: e[3],
      type: e[4], amount: e[5], note: e[6], category: e[7],
      source_file: 'demo_dataset.csv', tx_id: `DEMO-${i + 1}`, batch_id: 'demo_batch'
    }));
  }

  // ==================== VIEW SWITCHING & MASTER REFRESH ====================
  function switchView(viewName) {
    state.view = viewName;
    document.querySelectorAll('.nav-tab').forEach((t) => {
      t.setAttribute('aria-selected', t.dataset.view === viewName ? 'true' : 'false');
    });
    document.querySelectorAll('.view-section').forEach((sec) => {
      sec.hidden = sec.id !== `view-${viewName}`;
    });
    $('hierarchyBar').hidden = !(viewName === 'dashboard' || viewName === 'reports');

    if (viewName === 'dashboard') renderDashboard();
    if (viewName === 'reports') renderReports();
    if (viewName === 'session') renderSessionView();
  }

  async function refreshAll() {
    const data = await window.LMoneyDB.loadAllData();
    state.transactions = data.transactions;
    state.widgets = data.widgets;
    state.batches = data.batches;
    state.session = data.session;

    $('emptyBanner').hidden = state.transactions.length > 0;
    populateFilterDropdowns();
    renderHierarchyCrumb();
    renderDashboard();
    if (state.view === 'reports') renderReports();
    await renderSessionView();
  }

  // ==================== EVENT WIRING ====================
  function wireEvents() {
    setupDialogFallbacks();

    // Navigation tabs
    document.querySelectorAll('.nav-tab').forEach((tab) => {
      tab.addEventListener('click', () => switchView(tab.dataset.view));
    });

    // Empty banner CTAs
    $('bannerGoImportBtn').addEventListener('click', () => switchView('import'));
    $('bannerDemoBtn').addEventListener('click', async () => {
      const demoRows = buildDemoTransactions();
      await window.LMoneyDB.addTransactions(demoRows, {
        id: 'demo_batch',
        label: 'Demo Dataset (30 sample rows across 4 accounts)',
        importedAt: new Date().toISOString(),
        addedCount: demoRows.length,
        duplicateCount: 0,
        filteredCount: 0
      });
      await refreshAll();
      showToast('Loaded 30 sample transactions into your 7-day local session.');
    });

    // Hierarchy filters: read ALL selections BEFORE re-populating dependent dropdowns
    const syncFilters = () => {
      state.filters.account = $('fAccount').value;
      state.filters.recipient = $('fRecipient').value;
      state.filters.year = $('fYear').value;
      state.filters.month = $('fMonth').value;
      state.filters.direction = $('fDirection').value;
      state.filters.start = $('fStart').value;
      state.filters.end = $('fEnd').value;
      populateFilterDropdowns();
      renderHierarchyCrumb();
      if (state.view === 'reports') renderReports();
      else renderDashboard();
    };
    ['fAccount', 'fRecipient', 'fYear', 'fMonth', 'fDirection', 'fStart', 'fEnd'].forEach((id) => {
      $(id).addEventListener('change', syncFilters);
    });

    $('resetFiltersBtn').addEventListener('click', () => {
      state.filters = { account: 'all', recipient: 'all', year: 'all', month: 'all', direction: 'all', start: '', end: '', search: '' };
      $('fMonth').value = 'all';
      $('fDirection').value = 'all';
      $('fStart').value = '';
      $('fEnd').value = '';
      $('searchInput').value = '';
      populateFilterDropdowns();
      renderHierarchyCrumb();
      if (state.view === 'reports') renderReports();
      else renderDashboard();
    });

    // Search & table sort
    $('searchInput').addEventListener('input', (e) => {
      state.filters.search = e.target.value;
      renderTransactionTable(getFilteredTransactions());
    });

    document.querySelectorAll('th.sortable').forEach((th) => {
      th.addEventListener('click', () => {
        const col = th.dataset.sort;
        state.sort.dir = (state.sort.col === col && state.sort.dir === 'desc') ? 'asc' : 'desc';
        state.sort.col = col;
        renderTransactionTable(getFilteredTransactions());
      });
    });

    $('yearlyChartDir').addEventListener('change', (e) => {
      state.yearlyChartDir = e.target.value;
      window.LMoneyCharts.renderConcurrentYearlyChart($('concurrentChartWrap'), getFilteredTransactions(), state.yearlyChartDir);
    });

    // Click-to-drill-down on Account Bars and Yearly Inventory
    $('accountBars').addEventListener('click', (e) => {
      const row = e.target.closest('[data-drill-account]');
      if (!row) return;
      const acc = row.dataset.drillAccount;
      state.filters.account = state.filters.account === acc ? 'all' : acc;
      populateFilterDropdowns();
      renderHierarchyCrumb();
      renderDashboard();
    });

    $('yearsList').addEventListener('click', (e) => {
      const row = e.target.closest('[data-drill-year]');
      if (!row) return;
      const yr = row.dataset.drillYear;
      state.filters.year = state.filters.year === yr ? 'all' : yr;
      populateFilterDropdowns();
      renderHierarchyCrumb();
      renderDashboard();
    });

    // Export current slice CSV
    $('exportSliceBtn').addEventListener('click', () => {
      const list = getFilteredTransactions();
      if (!list.length) { showToast('No transactions in current view to export.'); return; }
      const csv = window.LMoneyParser.exportMasterCSV(list);
      downloadFile(csv, `LMoney_View_${new Date().toISOString().slice(0, 10)}.csv`, 'text/csv;charset=utf-8;');
      showToast(`Exported ${list.length} rows from current view.`);
    });

    // Add Module Modal
    const openAddMod = () => {
      $('addModuleForm').reset();
      $('addModuleDialog').showModal();
    };
    $('openAddModuleBtn').addEventListener('click', openAddMod);
    $('addAnotherModuleBtn').addEventListener('click', openAddMod);

    $('addModuleForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      const widget = {
        id: `mod_${Date.now()}`,
        type: $('modType').value,
        title: $('modTitle').value.trim() || 'Custom Module',
        account: $('modAccount').value,
        recipient: $('modRecipient').value.trim(),
        direction: $('modDirection').value,
        period: $('modPeriod').value,
        order: state.widgets.length
      };
      await window.LMoneyDB.saveWidget(widget);
      $('addModuleDialog').close();
      await refreshAll();
      showToast(`Mounted "${widget.title}" on your dashboard.`);
    });

    // Module reorder & delete
    $('customModulesGrid').addEventListener('click', async (e) => {
      const delBtn = e.target.closest('[data-del-widget]');
      if (delBtn) {
        await window.LMoneyDB.deleteWidget(delBtn.dataset.delWidget);
        await refreshAll();
        showToast('Module removed.');
        return;
      }
      const moveBtn = e.target.closest('[data-move-widget]');
      if (moveBtn) {
        const id = moveBtn.dataset.moveWidget;
        const dir = Number(moveBtn.dataset.dir);
        const idx = state.widgets.findIndex((w) => w.id === id);
        const target = idx + dir;
        if (idx >= 0 && target >= 0 && target < state.widgets.length) {
          const copy = state.widgets.slice();
          [copy[idx], copy[target]] = [copy[target], copy[idx]];
          copy.forEach((w, i) => { w.order = i; });
          await window.LMoneyDB.saveAllWidgets(copy);
          await refreshAll();
        }
      }
    });

    // Dropzone & File Picker
    const dz = $('dropzone');
    const fileInput = $('multiFileInput');
    dz.addEventListener('click', () => fileInput.click());
    dz.addEventListener('keydown', (e) => { if (e.key === 'Enter' || e.key === ' ') { e.preventDefault(); fileInput.click(); } });
    dz.addEventListener('dragover', (e) => { e.preventDefault(); dz.classList.add('dragover'); });
    dz.addEventListener('dragleave', () => dz.classList.remove('dragover'));
    dz.addEventListener('drop', (e) => {
      e.preventDefault();
      dz.classList.remove('dragover');
      handleIncomingFiles(e.dataTransfer.files);
    });
    fileInput.addEventListener('change', (e) => handleIncomingFiles(e.target.files));

    // Pasted text parser
    $('loadSamplePasteBtn').addEventListener('click', () => {
      $('pasteRawInput').value = [
        '@500:Transactions',
        '@480:Jan 2 | Cash App | Loan repayment (#5B4QAVXCK) | $0.00 | $8.62',
        '@460:Jan 15 | You paid Alex Rivera | Groceries | $0.00 | $45.00',
        '@442:Jan 30 | From Stride Bank, National Association | Standard transfer | $0.00 | + $18.93',
        '@430:x9278',
        '@380:January 2026 Account Statement — FDIC Legal Disclosure Footer'
      ].join('\n');
    });

    $('parsePastedBtn').addEventListener('click', () => {
      const text = $('pasteRawInput').value;
      const res = window.LMoneyParser.parseRawText(text, {
        fileName: 'pasted_statement.txt',
        accountOverride: getActiveAccountOverride()
      });
      res.fileName = 'pasted_statement.txt';
      stageParsedResults(res.rows || [], res.filteredCount || 0, [res]);
    });

    $('inspectorFileSelect').addEventListener('change', (e) => renderInspectorForIndex(Number(e.target.value)));
    $('discardStagedBtn').addEventListener('click', () => {
      state.staged = null;
      $('stagedPreviewCard').hidden = true;
      $('inspectorCard').hidden = true;
      $('importStatusNotice').hidden = true;
      $('multiFileInput').value = '';
      showToast('Staged rows and raw files discarded.');
    });
    $('commitStagedBtn').addEventListener('click', commitStagedImport);

    // Reports comparison preset
    $('comparePreset').addEventListener('change', () => {
      $('compareControls').dataset.mode = '';
      renderComparisonControlsAndChart();
    });

    // Export Dialog (Plain Master.csv + Encrypted .lmoney Vault)
    const openExport = () => {
      $('vaultPass1').value = '';
      $('vaultPass2').value = '';
      $('exportVaultErr').hidden = true;
      $('exportDialog').showModal();
    };
    $('openExportBtn').addEventListener('click', openExport);
    $('sessionExportBtn').addEventListener('click', openExport);

    $('doExportCsvBtn').addEventListener('click', async () => {
      if (!state.transactions.length) { showToast('Nothing to export yet.'); return; }
      const csv = window.LMoneyParser.exportMasterCSV(state.transactions);
      downloadFile(csv, 'Master.csv', 'text/csv;charset=utf-8;');
      await window.LMoneyDB.markExported();
      await renderSessionView();
      $('exportDialog').close();
      showToast(`Downloaded clean Master.csv (${state.transactions.length} rows).`);
    });

    $('doExportVaultBtn').addEventListener('click', async () => {
      const errEl = $('exportVaultErr');
      errEl.hidden = true;
      if (!state.transactions.length && !state.widgets.length) {
        errEl.textContent = 'Add transactions or modules before creating a vault.';
        errEl.hidden = false;
        return;
      }
      const p1 = $('vaultPass1').value;
      const p2 = $('vaultPass2').value;
      if (p1.length < 6) {
        errEl.textContent = 'Passphrase must be at least 6 characters.';
        errEl.hidden = false;
        return;
      }
      if (p1 !== p2) {
        errEl.textContent = 'Passphrases do not match.';
        errEl.hidden = false;
        return;
      }
      try {
        const vaultJson = await window.LMoneyCrypto.encryptVault({
          schemaVersion: 1,
          exportedAt: new Date().toISOString(),
          transactions: state.transactions,
          widgets: state.widgets,
          batches: state.batches
        }, p1);
        const fname = `LMoney_Vault_${new Date().toISOString().slice(0, 10)}.lmoney`;
        downloadFile(vaultJson, fname, 'application/json;charset=utf-8;');
        await window.LMoneyDB.markExported();
        await renderSessionView();
        $('exportDialog').close();
        showToast(`Encrypted vault downloaded (${fname}).`);
      } catch (err) {
        errEl.textContent = err.message;
        errEl.hidden = false;
      }
    });

    // Unlock Encrypted .lmoney Vault
    $('unlockVaultForm').addEventListener('submit', async (e) => {
      e.preventDefault();
      if (!state.pendingVault) return;
      const errEl = $('unlockErr');
      errEl.hidden = true;
      try {
        const payload = await window.LMoneyCrypto.decryptVault(state.pendingVault.vaultText, $('unlockPassInput').value);
        const mode = $('unlockModeSelect').value;
        const incomingTx = Array.isArray(payload.transactions) ? payload.transactions : [];
        const incomingWidgets = Array.isArray(payload.widgets) ? payload.widgets : [];

        if (mode === 'replace') {
          await window.LMoneyDB.replaceLedger({
            transactions: incomingTx,
            widgets: incomingWidgets,
            batches: Array.isArray(payload.batches) ? payload.batches : []
          });
          showToast(`Unlocked vault: ${incomingTx.length} transactions & ${incomingWidgets.length} modules restored.`);
        } else {
          const { uniqueNew, duplicates } = window.LMoneyParser.deduplicate(incomingTx, state.transactions);
          const batchId = `vault_${Date.now()}`;
          await window.LMoneyDB.addTransactions(uniqueNew.map((r) => ({ ...r, batch_id: batchId })), {
            id: batchId,
            label: state.pendingVault.fileName,
            importedAt: new Date().toISOString(),
            addedCount: uniqueNew.length,
            duplicateCount: duplicates.length,
            filteredCount: 0
          });
          showToast(`Merged ${uniqueNew.length} new rows (${duplicates.length} duplicates skipped).`);
        }

        state.pendingVault = null;
        $('multiFileInput').value = '';
        $('unlockDialog').close();
        await refreshAll();
        switchView('dashboard');
      } catch (err) {
        errEl.textContent = err.message;
        errEl.hidden = false;
      }
    });

    // Undo batch
    $('batchHistoryList').addEventListener('click', async (e) => {
      const btn = e.target.closest('[data-undo-batch]');
      if (!btn) return;
      const removed = await window.LMoneyDB.undoBatch(btn.dataset.undoBatch);
      await refreshAll();
      showToast(`Undid import batch (${removed} transactions removed).`);
    });

    // Wipe Session Confirmation Dialog (per Modern Web Guidance returnValue reset)
    const wipeDlg = $('wipeDialog');
    $('openWipeBtn').addEventListener('click', () => {
      wipeDlg.returnValue = '';
      wipeDlg.showModal();
    });
    wipeDlg.addEventListener('close', async () => {
      const action = wipeDlg.returnValue;
      wipeDlg.returnValue = '';
      if (action === 'wipe') {
        await window.LMoneyDB.wipeAll();
        await refreshAll();
        showToast('Local browser session wiped completely.');
      }
    });
  }

  // ==================== BOOTSTRAP ====================
  async function boot() {
    wireEvents();
    const { expired } = await window.LMoneyDB.initSession();
    await refreshAll();
    if (expired) {
      showToast('Previous 7-day working session expired and was cleared.');
    }
  }
  if (document.readyState === 'loading') document.addEventListener('DOMContentLoaded', boot);
  else boot();
})();
