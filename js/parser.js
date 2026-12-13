/**
 * L Money — Unified Statement Parser, Deduplicator & Inspector Engine (parser.js)
 * Parses Cash App (PDF & CSV), PayPal (XLSX & CSV), Chime (PDF & CSV),
 * and L Money Master.csv entirely client-side in memory.
 * Raw files are never stored; only normalized transaction rows and diagnostics are returned.
 */
(function (global) {
  'use strict';

  const MONTH_MAP = {
    jan: '01', january: '01',
    feb: '02', february: '02',
    mar: '03', march: '03',
    apr: '04', april: '04',
    may: '05',
    jun: '06', june: '06',
    jul: '07', july: '07',
    aug: '08', august: '08',
    sep: '09', sept: '09', september: '09',
    oct: '10', october: '10',
    nov: '11', november: '11',
    dec: '12', december: '12'
  };

  const NON_COMPLETED_STATUS_RE = /\b(denied|declined|pending|reversed|failed|canceled|cancelled|expired|removed|refunded|void|temporary hold)\b/i;

  const NOISE_PATTERNS = [
    /^transactions$/i,
    /column names/i,
    /begin table/i,
    /if next page/i,
    /if final page/i,
    /account statement/i,
    /balance on /i,
    /beginning balance/i,
    /ending balance/i,
    /change this month/i,
    /statement period/i,
    /^date\s*\|\s*description/i,
    /page \d+ of \d+/i,
    /^\d+\s*\/\s*\d+$/,
    /fdic insured|sutton bank|stride bank, n\.a\.|member fdic|cash app is a financial/i,
    /please review your statement|error resolution notice|in case of errors/i
  ];

  function excelSerialToIso(serial) {
    const num = Number(serial);
    if (!Number.isFinite(num) || num < 20000 || num > 80000) return '';
    // Excel epoch: Dec 30, 1899 (accounts for 1900 leap year bug)
    const utcMs = Date.UTC(1899, 11, 30) + Math.floor(num) * 86400000;
    const d = new Date(utcMs);
    if (Number.isNaN(d.getTime())) return '';
    return d.toISOString().slice(0, 10);
  }

  function normalizeDate(raw, fallbackYear) {
    if (raw instanceof Date && !Number.isNaN(raw.getTime())) {
      return raw.toISOString().slice(0, 10);
    }
    const s = String(raw ?? '').trim();
    if (!s) return '';

    // Excel serial number (e.g. 46144 or 46144.125)
    if (/^\d{5}(?:\.\d+)?$/.test(s)) {
      return excelSerialToIso(s);
    }

    // Already YYYY-MM-DD (optionally with timestamp)
    const isoMatch = s.match(/^(\d{4})-(\d{2})-(\d{2})/);
    if (isoMatch) return `${isoMatch[1]}-${isoMatch[2]}-${isoMatch[3]}`;

    // MM/DD/YYYY or M/D/YY
    const slash = s.match(/^(\d{1,2})\/(\d{1,2})\/(\d{2,4})/);
    if (slash) {
      const mm = String(Number(slash[1])).padStart(2, '0');
      const dd = String(Number(slash[2])).padStart(2, '0');
      const yy = slash[3].length === 2 ? `20${slash[3]}` : slash[3];
      return `${yy}-${mm}-${dd}`;
    }

    // Mon DD[, YYYY] (e.g. "Jan 2" or "Sept 14, 2025")
    const cleaned = s.replace(/^sept\b/i, 'sep');
    const monDay = cleaned.match(/^([A-Za-z]+)\.?\s+(\d{1,2})(?:,?\s*(\d{4}))?/);
    if (monDay) {
      const mm = MONTH_MAP[monDay[1].toLowerCase()];
      if (!mm) return '';
      const dd = String(Number(monDay[2])).padStart(2, '0');
      const yy = monDay[3] || fallbackYear || String(new Date().getFullYear());
      return `${yy}-${mm}-${dd}`;
    }

    return '';
  }

  function parseMoney(raw) {
    const s = String(raw ?? '').trim().replace(/^\*\s*/, '');
    if (!s) return { valid: false, value: 0, sign: 0 };
    const isParenNeg = /^\(.*\)$/.test(s);
    const hasMinus = /^-|\s-\$/.test(s) || isParenNeg;
    const hasPlus = /^\+/.test(s);
    const num = parseFloat(s.replace(/[^0-9.]/g, ''));
    if (!Number.isFinite(num)) return { valid: false, value: 0, sign: 0 };
    return {
      valid: true,
      value: Math.round(num * 100) / 100,
      sign: hasMinus ? -1 : (hasPlus ? 1 : 0)
    };
  }

  function inferAccountFromFilename(fileName = '') {
    const low = String(fileName || '').toLowerCase();
    if (low.includes('xepooch79') || low.includes('79-') || low.includes('pink')) return 'cashapp_pink';
    if (low.includes('xepochml') || low.includes('ml-') || low.includes('cash_app') || low.includes('cashapp')) return 'cashapp_main';
    if (low.includes('paypal')) return 'paypal';
    if (low.includes('chime')) return 'chime';
    return '';
  }

  function splitCsvLine(line) {
    const cells = [];
    let cur = '';
    let inQuotes = false;
    for (let i = 0; i < line.length; i++) {
      const ch = line[i];
      if (ch === '"') {
        if (inQuotes && line[i + 1] === '"') {
          cur += '"';
          i++;
        } else {
          inQuotes = !inQuotes;
        }
      } else if (ch === ',' && !inQuotes) {
        cells.push(cur.trim());
        cur = '';
      } else {
        cur += ch;
      }
    }
    cells.push(cur.trim());
    return cells;
  }

  function parseCsvToMatrix(text) {
    // Handles quoted multiline fields cleanly
    const rows = [];
    let row = [];
    let cur = '';
    let inQuotes = false;
    const src = String(text || '').replace(/^\uFEFF/, '');

    for (let i = 0; i < src.length; i++) {
      const ch = src[i];
      const next = src[i + 1];
      if (ch === '"') {
        if (inQuotes && next === '"') {
          cur += '"';
          i++;
        } else {
          inQuotes = !inQuotes;
        }
      } else if (ch === ',' && !inQuotes) {
        row.push(cur.trim());
        cur = '';
      } else if ((ch === '\n' || ch === '\r') && !inQuotes) {
        if (ch === '\r' && next === '\n') i++;
        row.push(cur.trim());
        if (row.some((c) => c !== '')) rows.push(row);
        row = [];
        cur = '';
      } else {
        cur += ch;
      }
    }
    row.push(cur.trim());
    if (row.some((c) => c !== '')) rows.push(row);
    return rows;
  }

  function extractCashtag(text) {
    const m = String(text || '').match(/(\$[A-Za-z][A-Za-z0-9_-]{1,30})/);
    return m ? m[1] : '';
  }

  function normalizeRow(raw, defaults = {}) {
    const amountNum = Number(raw.amount);
    const amount = Number.isFinite(amountNum) ? Math.abs(Math.round(amountNum * 100) / 100) : 0;
    const type = String(raw.type || 'sent').toLowerCase() === 'received' ? 'received' : 'sent';
    const recipient = String(raw.recipient || 'Unknown').trim() || 'Unknown';
    const note = String(raw.note ?? '').trim();
    const category = String(raw.category || note || (type === 'received' ? 'Received' : 'General')).trim();
    const cashtag = String(raw.cashtag || extractCashtag(`${recipient} ${note}`)).trim();
    const account = String(raw.account || defaults.account || 'general').trim().toLowerCase();

    return {
      id: raw.id || `tx_${Date.now()}_${Math.random().toString(36).slice(2, 8)}`,
      account,
      date: raw.date,
      recipient,
      cashtag,
      type,
      amount,
      note,
      category,
      source_file: String(raw.source_file || defaults.source_file || '').trim(),
      tx_id: String(raw.tx_id ?? '').trim(),
      batch_id: raw.batch_id || defaults.batch_id || ''
    };
  }

  /**
   * Parse tabular matrix (CSV or XLSX) with automatic header detection:
   * - L Money Master.csv (8-col or 11-col)
   * - PayPal Activity export (.xlsx / .csv)
   * - Cash App Activity export (.csv)
   * - Chime / Generic Bank export (.csv / .xlsx)
   */
  function parseTabularMatrix(matrix, options = {}) {
    const fileName = options.fileName || 'upload.csv';
    const overrideAccount = options.accountOverride || '';
    const diagnostics = [];
    const rows = [];
    let filteredCount = 0;
    const warnings = [];

    if (!matrix || matrix.length < 2) {
      return {
        detectedFormat: 'Empty Table',
        suggestedAccount: overrideAccount || inferAccountFromFilename(fileName) || 'general',
        rows: [],
        filteredCount: 0,
        warnings: ['File contained fewer than 2 rows.'],
        diagnostics
      };
    }

    // Find header row within first 6 rows
    let headerIdx = 0;
    for (let i = 0; i < Math.min(6, matrix.length); i++) {
      const joined = matrix[i].map((c) => String(c).toLowerCase()).join('|');
      if (joined.includes('date') && (joined.includes('amount') || joined.includes('total') || joined.includes('recipient'))) {
        headerIdx = i;
        break;
      }
    }

    const headers = matrix[headerIdx].map((h) => String(h || '').trim().toLowerCase());
    const idxOf = (...names) => {
      for (const n of names) {
        const i = headers.indexOf(n);
        if (i !== -1) return i;
      }
      for (const n of names) {
        const i = headers.findIndex((h) => h.includes(n));
        if (i !== -1) return i;
      }
      return -1;
    };

    const isLMoney = headers.includes('recipient') && headers.includes('amount') && headers.includes('date');
    const isPayPal = headers.includes('transaction id') && headers.includes('status') && (headers.includes('total') || headers.includes('gross') || headers.includes('net'));
    const isCashAppCsv = headers.includes('transaction type') && headers.includes('net amount');
    const isChimeCsv = headers.includes('transaction date') || (headers.includes('description') && headers.includes('amount'));

    let detectedFormat = 'Generic Tabular CSV/XLSX';
    let suggestedAccount = overrideAccount || inferAccountFromFilename(fileName);

    if (isLMoney) {
      detectedFormat = 'L Money Ledger CSV';
      if (!suggestedAccount) suggestedAccount = 'cashapp_main';
    } else if (isPayPal) {
      detectedFormat = 'PayPal Activity Export';
      if (!suggestedAccount) suggestedAccount = 'paypal';
    } else if (isCashAppCsv) {
      detectedFormat = 'Cash App Activity CSV';
      if (!suggestedAccount) suggestedAccount = 'cashapp_main';
    } else if (isChimeCsv) {
      detectedFormat = 'Chime / Bank CSV';
      if (!suggestedAccount) suggestedAccount = 'chime';
    } else if (!suggestedAccount) {
      suggestedAccount = 'general';
    }

    const colDate = idxOf('date', 'transaction date', 'posted date');
    const colAccount = idxOf('account', 'originating account');
    const colRecipient = idxOf('recipient', 'name of sender/receiver', 'name', 'merchant', 'description');
    const colCashtag = idxOf('cashtag');
    const colType = idxOf('type', 'transaction type', 'direction');
    const colStatus = idxOf('status');
    const colAmount = isPayPal ? idxOf('total', 'gross', 'amount', 'net') : idxOf('net amount', 'amount', 'total');
    const colNote = idxOf('note', 'notes', 'item title', 'memo', 'details', 'subject');
    const colCategory = idxOf('category');
    const colSource = idxOf('source_file', 'source_image');
    const colTxId = idxOf('tx_id', 'transaction id', 'receipt id', 'id');

    const fallbackYearMatch = fileName.match(/\b(20\d{2})\b/);
    const fallbackYear = fallbackYearMatch ? fallbackYearMatch[1] : String(new Date().getFullYear());

    diagnostics.push({
      lineNum: headerIdx + 1,
      status: 'HEADER',
      reason: `Detected "${detectedFormat}" (${headers.length} columns)`,
      raw: matrix[headerIdx].join(' | ')
    });

    for (let r = headerIdx + 1; r < matrix.length; r++) {
      const cells = matrix[r];
      const rawLine = cells.join(' | ');
      if (!cells.some((c) => String(c ?? '').trim() !== '')) continue;

      const statusVal = colStatus !== -1 ? String(cells[colStatus] ?? '').trim() : '';
      if (statusVal && NON_COMPLETED_STATUS_RE.test(statusVal)) {
        filteredCount++;
        diagnostics.push({
          lineNum: r + 1,
          status: 'FILTERED',
          reason: `Non-completed status: "${statusVal}"`,
          raw: rawLine
        });
        continue;
      }

      const isoDate = normalizeDate(colDate !== -1 ? cells[colDate] : '', fallbackYear);
      const money = parseMoney(colAmount !== -1 ? cells[colAmount] : '');

      if (!isoDate || !money.valid || money.value === 0) {
        filteredCount++;
        diagnostics.push({
          lineNum: r + 1,
          status: 'SKIPPED',
          reason: !isoDate ? 'Missing or invalid date' : 'Missing or zero amount',
          raw: rawLine
        });
        continue;
      }

      const rawRecipient = colRecipient !== -1 ? String(cells[colRecipient] ?? '').trim() : '';
      const rawType = colType !== -1 ? String(cells[colType] ?? '').trim() : '';
      const rawNote = colNote !== -1 ? String(cells[colNote] ?? '').trim() : '';
      const rawCategory = colCategory !== -1 ? String(cells[colCategory] ?? '').trim() : '';
      const rawCashtag = colCashtag !== -1 ? String(cells[colCashtag] ?? '').trim() : '';
      const rawTxId = colTxId !== -1 && colTxId !== headers.indexOf('id') ? String(cells[colTxId] ?? '').trim() : (isPayPal || isCashAppCsv ? String(cells[colTxId] ?? '').trim() : '');
      const rowAccount = overrideAccount || (colAccount !== -1 && String(cells[colAccount] ?? '').trim()) || suggestedAccount;

      // Determine direction (sent vs received)
      let direction = 'sent';
      if (isLMoney) {
        direction = rawType.toLowerCase() === 'received' ? 'received' : 'sent';
      } else if (money.sign < 0) {
        direction = 'sent';
      } else if (money.sign > 0) {
        direction = 'received';
      } else if (/\b(received|deposit|refund|from |credit|cash in|direct deposit|paid you)\b/i.test(`${rawType} ${rawRecipient} ${rawNote}`)) {
        direction = 'received';
      } else if (isPayPal && /\b(general card deposit|express checkout|mobile payment|website payment|subscription|preapproved|general payment)\b/i.test(rawType)) {
        direction = 'sent';
      }

      const cleanRecipient = rawRecipient.replace(/^(You paid|From|To)\s+/i, '').trim() || rawType || 'Statement Entry';
      const cleanNote = rawNote || (rawType && rawType.toLowerCase() !== direction ? rawType : '');
      const cleanCategory = rawCategory || cleanNote || (direction === 'received' ? 'Received' : 'General');

      const normalized = normalizeRow({
        account: rowAccount,
        date: isoDate,
        recipient: cleanRecipient,
        cashtag: rawCashtag,
        type: direction,
        amount: money.value,
        note: cleanNote,
        category: cleanCategory,
        source_file: (colSource !== -1 && String(cells[colSource] ?? '').trim()) || fileName,
        tx_id: rawTxId
      });

      rows.push(normalized);
      diagnostics.push({
        lineNum: r + 1,
        status: 'MATCHED',
        reason: `${normalized.date} · ${normalized.account} · ${normalized.type} $${normalized.amount.toFixed(2)}`,
        raw: rawLine
      });
    }

    return {
      detectedFormat,
      suggestedAccount,
      rows,
      filteredCount,
      warnings,
      diagnostics
    };
  }

  /**
   * Parse extracted PDF or pasted text lines (Cash App / Chime / Bank statements).
   * Preserves the @y vertical-gap footer cutoff (> 25pt after Transactions).
   */
  function parseStatementLines(text, options = {}) {
    const fileName = options.fileName || 'statement.pdf';
    const overrideAccount = options.accountOverride || '';
    const inferredAcc = overrideAccount || inferAccountFromFilename(fileName) || 'cashapp_main';
    const yearMatch = `${fileName} ${text}`.match(/(?:^|\D)(20\d{2})(?:\D|$)/);
    const fallbackYear = yearMatch ? yearMatch[1] : String(new Date().getFullYear());

    const dateRe = /^(?:(Jan|Feb|Mar|Apr|May|Jun|Jul|Aug|Sep|Sept|Oct|Nov|Dec)[a-z]*\.?\s+\d{1,2}(?:,?\s*\d{4})?|\d{4}-\d{2}-\d{2}|\d{1,2}\/\d{1,2}\/\d{2,4})$/i;
    const moneyRe = /^[\*\+\-]?\s*\$\d{1,3}(?:,\d{3})*\.\d{2}$/;

    const rawLines = String(text || '').split(/\r?\n/);
    const diagnostics = [];
    const entries = [];
    let current = null;
    let prevY = null;
    let seenTransactions = false;
    let filteredCount = 0;

    const flushCurrent = () => {
      if (!current) return;
      if (!current.amountStr) {
        filteredCount++;
        current = null;
        return;
      }
      const combined = `${current.description} ${current.details}`;
      if (NON_COMPLETED_STATUS_RE.test(combined)) {
        filteredCount++;
        diagnostics.push({
          lineNum: current.lineNum,
          status: 'FILTERED',
          reason: 'Filtered non-completed statement entry',
          raw: combined
        });
        current = null;
        return;
      }

      const money = parseMoney(current.amountStr);
      if (!money.valid || money.value === 0) {
        filteredCount++;
        current = null;
        return;
      }

      const isReceived = money.sign > 0 || /^from\s+/i.test(current.description) || /\b(received|direct deposit|refund|paid you)\b/i.test(combined);
      const direction = isReceived ? 'received' : 'sent';
      const recipient = current.description.replace(/^(You paid|From|To)\s+/i, '').trim() || 'Statement Entry';
      const note = current.details || (inferredAcc.startsWith('cashapp') ? 'Cash App payment' : 'Statement entry');

      const row = normalizeRow({
        account: inferredAcc,
        date: current.date,
        recipient,
        cashtag: extractCashtag(combined),
        type: direction,
        amount: money.value,
        note,
        category: direction === 'received' ? 'Received' : note,
        source_file: fileName,
        tx_id: ''
      });

      entries.push(row);
      diagnostics.push({
        lineNum: current.lineNum,
        status: 'MATCHED',
        reason: `${row.date} · ${row.type} $${row.amount.toFixed(2)} · ${row.recipient}`,
        raw: `${current.date} | ${current.description} | ${current.details} | ${current.amountStr}`
      });
      current = null;
    };

    for (let idx = 0; idx < rawLines.length; idx++) {
      let line = rawLines[idx].trim();
      if (!line) continue;

      let lineY = null;
      const yPrefix = line.match(/^@(-?\d+):(.*)$/);
      if (yPrefix) {
        lineY = Number(yPrefix[1]);
        line = yPrefix[2].trim();
        if (!line) continue;
      }

      if (/^transactions$/i.test(line)) {
        seenTransactions = true;
        prevY = lineY;
        diagnostics.push({ lineNum: idx + 1, status: 'HEADER', reason: 'Transactions table start', raw: line });
        continue;
      }

      // Vertical gap footer cutoff (protects against legal disclosures / footer text)
      if (prevY !== null && lineY !== null && seenTransactions && (prevY - lineY) > 25) {
        flushCurrent();
        diagnostics.push({ lineNum: idx + 1, status: 'FILTERED', reason: 'Vertical gap >25pt (legal footer cutoff)', raw: line });
        filteredCount++;
        prevY = null;
        seenTransactions = false;
        continue;
      }
      if (lineY !== null) prevY = lineY;

      if (NOISE_PATTERNS.some((rx) => rx.test(line))) {
        filteredCount++;
        diagnostics.push({ lineNum: idx + 1, status: 'FILTERED', reason: 'Header / disclosure / balance noise', raw: line });
        continue;
      }

      const parts = line.includes(' | ')
        ? line.split(' | ').map((s) => s.trim()).filter(Boolean)
        : [line];

      const firstIso = dateRe.test(parts[0]) ? normalizeDate(parts[0], fallbackYear) : '';

      if (firstIso) {
        flushCurrent();
        const monies = [];
        const texts = [];
        for (let i = 1; i < parts.length; i++) {
          if (moneyRe.test(parts[i])) {
            monies.push(parts[i].replace(/^\*\s*/, '').trim());
          } else {
            texts.push(parts[i]);
          }
        }
        const amountStr = monies.length >= 1 ? monies[monies.length - 1] : '';
        current = {
          lineNum: idx + 1,
          date: firstIso,
          description: texts[0] || 'Statement Entry',
          details: texts.slice(1).join(' ').trim(),
          amountStr
        };
      } else if (current) {
        for (const part of parts) {
          if (moneyRe.test(part)) {
            const clean = part.replace(/^\*\s*/, '').trim();
            if (!current.amountStr || current.amountStr === '$0.00') {
              current.amountStr = clean;
            }
          } else {
            current.details = current.details ? `${current.details} ${part}` : part;
          }
        }
      } else {
        diagnostics.push({ lineNum: idx + 1, status: 'SKIPPED', reason: 'Outside transaction row', raw: line });
      }
    }

    flushCurrent();

    return {
      detectedFormat: inferredAcc === 'chime' ? 'Chime PDF Statement' : 'Cash App / Bank PDF Statement',
      suggestedAccount: inferredAcc,
      rows: entries,
      filteredCount,
      warnings: [],
      diagnostics
    };
  }

  async function extractPdfLines(file) {
    if (!global.pdfjsLib) {
      throw new Error('PDF.js library not loaded. Connect to the internet or paste extracted statement text.');
    }
    global.pdfjsLib.GlobalWorkerOptions.workerSrc =
      'https://cdnjs.cloudflare.com/ajax/libs/pdf.js/3.11.174/pdf.worker.min.js';

    const buf = await file.arrayBuffer();
    const doc = await global.pdfjsLib.getDocument({ data: new Uint8Array(buf) }).promise;
    const lines = [];

    for (let p = 1; p <= doc.numPages; p++) {
      const page = await doc.getPage(p);
      const tc = await page.getTextContent();
      const buckets = [];

      for (const item of tc.items) {
        const str = (item.str || '').trim();
        if (!str) continue;
        const x = item.transform ? item.transform[4] : 0;
        const y = item.transform ? item.transform[5] : 0;
        let b = buckets.find((row) => Math.abs(row.y - y) <= 3.5);
        if (!b) {
          b = { y, items: [] };
          buckets.push(b);
        }
        b.items.push({ x, str });
      }

      buckets.sort((a, b) => b.y - a.y);

      let prevY = null;
      let seenTx = false;

      for (const b of buckets) {
        b.items.sort((a, b) => a.x - b.x);
        const rowText = b.items.map((i) => i.str).join(' | ');
        if (/^transactions$/i.test(rowText.trim())) {
          seenTx = true;
        }
        if (prevY !== null && seenTx && (prevY - b.y) > 25) {
          lines.push(`@${Math.round(b.y)}:${rowText}`);
          break;
        }
        prevY = b.y;
        lines.push(`@${Math.round(b.y)}:${rowText}`);
      }
    }

    return lines.join('\n');
  }

  async function extractXlsxMatrix(file) {
    if (!global.XLSX) {
      throw new Error('SheetJS (XLSX) library not loaded. Export as CSV or open with internet access.');
    }
    const buf = await file.arrayBuffer();
    const wb = global.XLSX.read(new Uint8Array(buf), { type: 'array', raw: true });
    const sheet = wb.Sheets[wb.SheetNames[0]];
    return global.XLSX.utils.sheet_to_json(sheet, { header: 1, defval: '' });
  }

  async function parseFile(file, options = {}) {
    const name = file.name || 'upload';
    const ext = name.split('.').pop().toLowerCase();

    if (ext === 'lmoney') {
      const text = await file.text();
      return {
        isVault: true,
        fileName: name,
        vaultText: text
      };
    }

    if (ext === 'xlsx' || ext === 'xls') {
      const matrix = await extractXlsxMatrix(file);
      const res = parseTabularMatrix(matrix, { ...options, fileName: name });
      res.rawPreview = matrix.slice(0, 60).map((r) => r.join(' | ')).join('\n');
      res.fileName = name;
      return res;
    }

    if (ext === 'pdf') {
      const text = await extractPdfLines(file);
      const res = parseStatementLines(text, { ...options, fileName: name });
      res.rawPreview = text;
      res.fileName = name;
      return res;
    }

    // CSV or TXT
    const text = await file.text();
    if (global.LMoneyCrypto && global.LMoneyCrypto.isVaultText(text)) {
      return {
        isVault: true,
        fileName: name,
        vaultText: text
      };
    }

    const firstLines = text.split(/\r?\n/).slice(0, 5).join('\n');
    const looksCsv = firstLines.includes(',') && !firstLines.includes(' | ');

    if (looksCsv) {
      const matrix = parseCsvToMatrix(text);
      const res = parseTabularMatrix(matrix, { ...options, fileName: name });
      res.rawPreview = text.slice(0, 18000);
      res.fileName = name;
      return res;
    }

    const res = parseStatementLines(text, { ...options, fileName: name });
    res.rawPreview = text.slice(0, 18000);
    res.fileName = name;
    return res;
  }

  function parseRawText(text, options = {}) {
    const trimmed = String(text || '').trim();
    if (!trimmed) {
      return {
        detectedFormat: 'Empty',
        suggestedAccount: options.accountOverride || 'cashapp_main',
        rows: [],
        filteredCount: 0,
        warnings: ['No text provided.'],
        diagnostics: [],
        rawPreview: ''
      };
    }
    const firstLine = trimmed.split(/\r?\n/)[0];
    if (firstLine.includes(',') && !firstLine.includes(' | ')) {
      const matrix = parseCsvToMatrix(trimmed);
      const res = parseTabularMatrix(matrix, options);
      res.rawPreview = trimmed;
      return res;
    }
    const res = parseStatementLines(trimmed, options);
    res.rawPreview = trimmed;
    return res;
  }

  /**
   * Smart Deduplicator:
   * 1) Exact tx_id match (per account) when present
   * 2) Deterministic composite fingerprint + same-day sequence count
   *    (preserves two genuine identical $25 sends on the same day, while skipping re-imports!)
   */
  function baseFingerprint(tx) {
    const acc = String(tx.account || '').toLowerCase().trim();
    const dt = String(tx.date || '').trim();
    const tp = String(tx.type || 'sent').toLowerCase().trim();
    const cents = Math.round(Number(tx.amount || 0) * 100);
    const rec = String(tx.recipient || '').toLowerCase().replace(/[^a-z0-9]/g, '').slice(0, 28);
    return `${acc}|${dt}|${tp}|${cents}|${rec}`;
  }

  function deduplicate(incomingRows, existingRows) {
    const existingTxIds = new Set();
    const existingCounts = new Map();

    for (const ex of existingRows) {
      if (ex.tx_id) {
        existingTxIds.add(`${String(ex.account || '').toLowerCase()}|${ex.tx_id}`);
      }
      const fp = baseFingerprint(ex);
      existingCounts.set(fp, (existingCounts.get(fp) || 0) + 1);
    }

    const incomingSeenTxIds = new Set();
    const incomingBatchCounts = new Map();
    const uniqueNew = [];
    const duplicates = [];

    for (const row of incomingRows) {
      if (row.tx_id) {
        const key = `${String(row.account || '').toLowerCase()}|${row.tx_id}`;
        if (existingTxIds.has(key) || incomingSeenTxIds.has(key)) {
          duplicates.push({ row, reason: `Duplicate Transaction ID (${row.tx_id})` });
          continue;
        }
        incomingSeenTxIds.add(key);
      }

      const fp = baseFingerprint(row);
      const seenInBatch = (incomingBatchCounts.get(fp) || 0) + 1;
      incomingBatchCounts.set(fp, seenInBatch);

      const alreadyInLedger = existingCounts.get(fp) || 0;
      if (seenInBatch <= alreadyInLedger) {
        duplicates.push({ row, reason: 'Already in ledger (date + account + recipient + amount match)' });
        continue;
      }

      uniqueNew.push(row);
    }

    return { uniqueNew, duplicates };
  }

  function exportMasterCSV(transactions) {
    const header = 'id,account,date,recipient,cashtag,type,amount,note,category,source_file,tx_id';
    const sorted = transactions.slice().sort((a, b) => (a.date || '').localeCompare(b.date || ''));
    const escCsv = (val) => {
      const s = String(val ?? '');
      return /[",\n\r]/.test(s) ? `"${s.replace(/"/g, '""')}"` : s;
    };
    const lines = sorted.map((t, idx) => [
      t.id || `tx-${String(idx + 1).padStart(4, '0')}`,
      t.account || '',
      t.date || '',
      t.recipient || '',
      t.cashtag || '',
      t.type || 'sent',
      Number(t.amount || 0).toFixed(2),
      t.note || '',
      t.category || '',
      t.source_file || '',
      t.tx_id || ''
    ].map(escCsv).join(','));

    return [header, ...lines].join('\n');
  }

  global.LMoneyParser = {
    normalizeDate,
    parseMoney,
    parseCsvToMatrix,
    parseTabularMatrix,
    parseStatementLines,
    parseFile,
    parseRawText,
    deduplicate,
    exportMasterCSV,
    inferAccountFromFilename
  };
})(window);
