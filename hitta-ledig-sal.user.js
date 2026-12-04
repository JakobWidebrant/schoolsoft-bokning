// ==UserScript==
// @name         SchoolSoft – Hitta ledig sal
// @namespace    jakob.widebrant.schoolsoft
// @version      1.1
// @description  Sök igenom alla salar på en gång och se vilka som är lediga för en viss tid. Föreslår även nästan-lediga salar och uppdelning av långa pass över flera salar.
// @author       Jakob
// @match        https://sms.schoolsoft.se/nti/jsp/teacher/*
// @run-at       document-idle
// @grant        none
// ==/UserScript==

(function () {
  'use strict';

  // ---------------------------------------------------------------------
  // Rum som går att boka enligt SchoolSofts egen "Boka en sal"-lista.
  // "checked:false" = ej förbockad som standard (t.ex. Kurator är inte
  // en lektionssal). Du kan ändra listan här om skolan lägger till/tar
  // bort salar.
  // ---------------------------------------------------------------------
  const ROOMS = [
    { id: 2081, name: '204', checked: true },
    { id: 2079, name: '213', checked: true },
    { id: 2078, name: '215', checked: true },
    { id: 2075, name: '306', checked: true },
    { id: 2076, name: '314', checked: true },
    { id: 2074, name: '316', checked: true },
    { id: 2073, name: '318', checked: true },
    { id: 2071, name: '325', checked: true },
    { id: 2068, name: '406', checked: true },
    { id: 3013, name: '407: Grupprum', checked: true },
    { id: 2067, name: '410', checked: true },
    { id: 2066, name: '421', checked: true },
    { id: 2065, name: '426', checked: true },
    { id: 2281, name: 'Fotostudio', checked: true },
    { id: 3004, name: 'IT-prepprum', checked: true },
    { id: 2062, name: 'K1', checked: true },
    { id: 2060, name: 'K2', checked: true },
    { id: 2304, name: 'K3: Kårrum', checked: true },
    { id: 2061, name: 'K4: TE4', checked: true },
    { id: 2080, name: 'Kemilabb', checked: true },
    { id: 2072, name: 'Konferenssal', checked: true },
    { id: 2070, name: 'Kurator', checked: false },
    { id: 2077, name: 'Lanlabb', checked: true },
    { id: 2059, name: 'Musikrum', checked: true },
    { id: 2083, name: 'Musikstudio', checked: true },
    { id: 2303, name: 'Prepprum 318', checked: true },
    { id: 2249, name: 'Tempel of Silence', checked: true },
    { id: 3009, name: 'VR-labb', checked: true },
  ];

  const BASE_URL = 'https://sms.schoolsoft.se/nti/jsp/teacher/right_teacher_lesson_book.jsp';
  const STORAGE_KEY = 'hitta-ledig-sal-settings-v1';
  const DAY_NAMES = ['Sön', 'Mån', 'Tis', 'Ons', 'Tor', 'Fre', 'Lör']; // index = Date.getDay()

  const ROW_MINUTES = 5; // SchoolSoft delar upp varje halvtimme i 6 delrader
  const DEFAULT_TOLERANCE = 10; // minuter som en sal får sakna i början/slutet för att räknas som "nästan ledig"
  const DEFAULT_MIN_SEGMENT = 30; // minsta delpass (minuter) när ett pass delas upp över flera salar
  const MAX_PLANS = 3; // max antal uppdelningsförslag
  const MAX_SEGMENTS = 4; // max antal salar i ett uppdelningsförslag
  const CACHE_TTL_MS = 3 * 60 * 1000; // hämtade schemasidor återanvänds i 3 minuter

  // ---------------------------------------------------------------------
  // Hjälpfunktioner
  // ---------------------------------------------------------------------

  // ISO 8601-veckonummer (samma system som "v32" i SchoolSoft)
  function isoWeek(date) {
    const d = new Date(Date.UTC(date.getFullYear(), date.getMonth(), date.getDate()));
    const dayNum = d.getUTCDay() || 7;
    d.setUTCDate(d.getUTCDate() + 4 - dayNum);
    const yearStart = new Date(Date.UTC(d.getUTCFullYear(), 0, 1));
    return Math.ceil(((d - yearStart) / 86400000 + 1) / 7);
  }

  function timeToMinutes(str) {
    const [h, m] = str.split(':').map(Number);
    return h * 60 + m;
  }

  function minutesToTime(min) {
    const h = Math.floor(min / 60);
    const m = min % 60;
    return String(h).padStart(2, '0') + ':' + String(m).padStart(2, '0');
  }

  function cleanText(txt) {
    return (txt || '').replace(/\u00a0/g, ' ').trim();
  }

  // Löser upp en <table> med rowspan/colspan till ett 2D-rutnät av celler,
  // så att varje position [rad][kolumn] alltid har rätt innehåll,
  // oavsett hur cellerna är sammanslagna i HTML-koden.
  function resolveTableGrid(table) {
    const rows = Array.from(table.rows);

    // Rubrikraden expanderas med colspan så att varje kolumn får sin etikett.
    const headerCols = [];
    Array.from(rows[0].cells).forEach((cell) => {
      const text = cleanText(cell.textContent);
      const span = Math.max(1, cell.colSpan || 1);
      for (let k = 0; k < span; k++) headerCols.push(text);
    });
    const numCols = headerCols.length;

    const pending = new Array(numCols).fill(null).map(() => ({ remaining: 0, text: '' }));
    const grid = [];

    for (let r = 1; r < rows.length; r++) {
      const gridRow = new Array(numCols).fill('');
      const cells = Array.from(rows[r].cells);
      let cellPtr = 0;
      let c = 0;
      while (c < numCols) {
        if (pending[c].remaining > 0) {
          gridRow[c] = pending[c].text;
          pending[c].remaining--;
          c++;
          continue;
        }
        const cell = cells[cellPtr++];
        if (!cell) {
          c++;
          continue;
        }
        const text = cleanText(cell.textContent);
        const colSpan = Math.max(1, cell.colSpan || 1);
        const rowSpan = Math.max(1, cell.rowSpan || 1);
        for (let k = 0; k < colSpan && c + k < numCols; k++) {
          gridRow[c + k] = text;
          if (rowSpan > 1) pending[c + k] = { remaining: rowSpan - 1, text };
        }
        c += colSpan;
      }
      grid.push(gridRow);
    }
    return { headerCols, grid };
  }

  function findScheduleTable(doc) {
    const tables = Array.from(doc.querySelectorAll('table'));
    return tables.find(
      (t) => t.rows.length > 1 && t.rows[0].cells.length > 1 && cleanText(t.rows[0].cells[0].textContent) === 'Tid'
    );
  }

  // Analyserar en hämtad schemasida för en sal och returnerar alla upptagna
  // intervall (i minuter sedan midnatt) för en given veckodag, samt vilket
  // tidsspann tabellen faktiskt visar.
  // Returnerar { status:'ok', busy:[{s,e,text}], tableStart, tableEnd } eller { status:'error', reason }.
  function analyzeRoomHtml(html, jsDay) {
    const doc = new DOMParser().parseFromString(html, 'text/html');

    // Om sessionen gått ut hamnar man på inloggningssidan istället för schemat.
    if (doc.querySelector('input[type=password]')) {
      return { status: 'error', reason: 'Inloggning verkar ha gått ut – ladda om sidan och logga in igen' };
    }

    const table = findScheduleTable(doc);
    if (!table) {
      return { status: 'error', reason: 'Kunde inte hitta schematabellen' };
    }

    const { headerCols, grid } = resolveTableGrid(table);

    // Hitta kolumnen/kolumnerna för veckodagen via rubriktexten ("Mån", "Tis" ...).
    // Faller tillbaka på position (Tid, Mån, Tis, ... Sön) om rubrikerna inte känns igen.
    const dayName = DAY_NAMES[jsDay].toLowerCase();
    let dayCols = [];
    headerCols.forEach((h, c) => {
      if (c > 0 && h.toLowerCase().startsWith(dayName)) dayCols.push(c);
    });
    if (dayCols.length === 0) {
      const pos = jsDay === 0 ? 7 : jsDay;
      if (pos >= headerCols.length) {
        return { status: 'error', reason: 'Vald veckodag finns inte i schemat (helg?)' };
      }
      dayCols = [pos];
    }

    // Tid för varje rad: tidslabeln (t.ex. "6:00") ligger i första kolumnen och
    // sträcker sig över flera rader. Vi ankrar vid varje ny label och räknar
    // ROW_MINUTES per rad därifrån.
    const times = new Array(grid.length).fill(null);
    let anchorIdx = -1;
    let anchorMin = 0;
    let lastLabel = null;
    for (let r = 0; r < grid.length; r++) {
      const label = grid[r][0];
      if (/^\d{1,2}:\d{2}$/.test(label) && label !== lastLabel) {
        anchorIdx = r;
        anchorMin = timeToMinutes(label);
        lastLabel = label;
      }
      if (anchorIdx >= 0) times[r] = anchorMin + (r - anchorIdx) * ROW_MINUTES;
    }
    const known = times.filter((t) => t !== null);
    if (known.length === 0) {
      return { status: 'error', reason: 'Kunde inte tolka tidskolumnen' };
    }
    const tableStart = known[0];
    const tableEnd = known[known.length - 1] + ROW_MINUTES;

    // Upptagna intervall: sammanhängande rader med samma text slås ihop.
    const busy = [];
    let cur = null;
    for (let r = 0; r < grid.length; r++) {
      const t = times[r];
      if (t === null) continue;
      const text = dayCols
        .map((c) => grid[r][c])
        .filter(Boolean)
        .join(' / ');
      if (text) {
        if (cur && cur.text === text && cur.e === t) {
          cur.e = t + ROW_MINUTES;
        } else {
          cur = { s: t, e: t + ROW_MINUTES, text };
          busy.push(cur);
        }
      } else {
        cur = null;
      }
    }

    return { status: 'ok', busy, tableStart, tableEnd };
  }

  // ---------------------------------------------------------------------
  // Tidsintervall: lediga block, klassificering och uppdelning av pass
  // ---------------------------------------------------------------------

  // Lediga block inom [s, e] när de upptagna intervallen dragits bort.
  function freeBlocks(busy, s, e) {
    let blocks = [[s, e]];
    for (const b of busy) {
      const next = [];
      for (const [a, z] of blocks) {
        if (b.e <= a || b.s >= z) {
          next.push([a, z]);
          continue;
        }
        if (b.s > a) next.push([a, b.s]);
        if (b.e < z) next.push([b.e, z]);
      }
      blocks = next;
    }
    return blocks.sort((x, y) => x[0] - y[0]);
  }

  function conflictsTitle(conflicts) {
    return conflicts.map((b) => `${minutesToTime(b.s)}–${minutesToTime(b.e)} ${b.text}`).join('\n');
  }

  // Delar in en sal i: free (ledig hela passet), near (ledig utom några minuter
  // i början/slutet), busy, unknown eller error.
  function classifyRoom(data, reqStart, reqEnd, tol) {
    if (data.status !== 'ok') return data;

    if (data.tableStart > reqStart || data.tableEnd < reqEnd) {
      return { status: 'unknown', reason: 'Tiden ligger utanför schemats visade timmar' };
    }

    const blocks = freeBlocks(data.busy, reqStart, reqEnd);
    const conflicts = data.busy.filter((b) => b.e > reqStart && b.s < reqEnd);
    const duration = reqEnd - reqStart;

    if (blocks.length === 1 && blocks[0][0] === reqStart && blocks[0][1] === reqEnd) {
      return { status: 'free', blocks, conflicts: [] };
    }

    let near = null;
    for (const [a, b] of blocks) {
      const missStart = a - reqStart;
      const missEnd = reqEnd - b;
      const len = b - a;
      if (missStart <= tol && missEnd <= tol && len > 0 && len >= duration / 2) {
        if (!near || len > near.len) near = { missStart, missEnd, len };
      }
    }
    if (near) {
      return { status: 'near', blocks, conflicts, missStart: near.missStart, missEnd: near.missEnd };
    }

    return { status: 'busy', blocks, conflicts, reason: conflictsTitle(conflicts) };
  }

  // Föreslår hur ett pass kan delas upp över flera salar.
  // rds = sökresultat med .blocks (lediga block inom passet).
  // Varje delpass blir minst minSeg minuter. Först avgör en bakåtgående genomgång
  // från vilka tidpunkter passet går att fullborda, sedan väljer en framåtgående
  // girig sökning salen som räcker längst. Förslagen varieras genom att utesluta
  // tidigare förslags första sal.
  function findSplitPlans(rds, s, e, minSeg) {
    const effMin = Math.min(minSeg, e - s);
    const pts = [];
    for (let t = s; t < e; t += ROW_MINUTES) pts.push(t);
    pts.push(e);

    const cover = (rd, t) => rd.blocks.find(([a, b]) => a <= t && b > t);

    // can[t] = går det att täcka [t, e] med delpass på minst effMin minuter?
    const can = {};
    can[e] = true;
    for (let i = pts.length - 2; i >= 0; i--) {
      const t = pts[i];
      can[t] = false;
      for (const rd of rds) {
        const blk = cover(rd, t);
        if (!blk) continue;
        const reach = Math.min(blk[1], e);
        for (let j = pts.length - 1; j > i; j--) {
          const end = pts[j];
          if (end > reach) continue;
          if (end - t < effMin) break;
          if (can[end]) {
            can[t] = true;
            break;
          }
        }
        if (can[t]) break;
      }
    }

    function planOnce(bannedFirst) {
      if (!can[s]) return null;
      const segs = [];
      let t = s;
      let prev = null;
      while (t < e) {
        let best = null;
        for (const rd of rds) {
          if (segs.length === 0 && bannedFirst.has(rd.room.id)) continue;
          const blk = cover(rd, t);
          if (!blk) continue;
          const reach = Math.min(blk[1], e);
          let end = null;
          for (let j = pts.length - 1; j > 0; j--) {
            const cand = pts[j];
            if (cand <= t) break;
            if (cand > reach) continue;
            if (cand - t < effMin) break;
            if (can[cand]) {
              end = cand;
              break;
            }
          }
          if (end === null) continue;

          const sameFloor = prev && prev.name[0] === rd.room.name[0] ? 1 : 0;
          if (
            !best ||
            end > best.end ||
            (end === best.end && sameFloor > best.sameFloor) ||
            (end === best.end && sameFloor === best.sameFloor && rd.room.name.localeCompare(best.rd.room.name, 'sv', { numeric: true }) < 0)
          ) {
            best = { rd, end, sameFloor };
          }
        }
        if (!best) return null;
        segs.push({ room: best.rd.room, s: t, e: best.end });
        t = best.end;
        prev = best.rd.room;
      }
      return segs;
    }

    const plans = [];
    const banned = new Set();
    const seen = new Set();
    for (let k = 0; k < MAX_PLANS * 3 && plans.length < MAX_PLANS; k++) {
      const p = planOnce(banned);
      if (!p) break;
      banned.add(p[0].room.id);
      if (p.length < 2 || p.length > MAX_SEGMENTS) continue;
      const sig = p.map((x) => `${x.room.id}@${x.s}`).join('|');
      if (seen.has(sig)) continue;
      seen.add(sig);
      plans.push(p);
    }
    return plans;
  }

  // ---------------------------------------------------------------------
  // Hämtning och sökning
  // ---------------------------------------------------------------------

  const htmlCache = new Map();

  async function fetchRoomHtml(room, week) {
    const key = `${room.id}:${week}`;
    const hit = htmlCache.get(key);
    if (hit && Date.now() - hit.t < CACHE_TTL_MS) return { html: hit.html };

    const url = `${BASE_URL}?room=${room.id}&week=${week}`;
    try {
      const res = await fetch(url, { credentials: 'include' });
      if (!res.ok) return { error: `HTTP ${res.status}` };
      const html = await res.text();
      // Cacha inte inloggningssidor
      if (!/type=["']?password/i.test(html)) htmlCache.set(key, { t: Date.now(), html });
      return { html };
    } catch (e) {
      return { error: 'Nätverksfel' };
    }
  }

  async function runSearch(dateStr, startStr, endStr, tol, selectedRooms, onProgress) {
    const date = new Date(dateStr + 'T00:00:00');
    const week = isoWeek(date);
    const jsDay = date.getDay();
    const reqStart = timeToMinutes(startStr);
    const reqEnd = timeToMinutes(endStr);

    const results = [];
    const CONCURRENCY = 6;
    let i = 0;
    let done = 0;

    async function worker() {
      while (i < selectedRooms.length) {
        const room = selectedRooms[i++];
        const fetched = await fetchRoomHtml(room, week);
        const data = fetched.error
          ? { status: 'error', reason: fetched.error }
          : analyzeRoomHtml(fetched.html, jsDay);
        results.push({ room, ...classifyRoom(data, reqStart, reqEnd, tol) });
        done++;
        onProgress(done, selectedRooms.length);
      }
    }

    const workers = Array.from({ length: Math.min(CONCURRENCY, selectedRooms.length) }, worker);
    await Promise.all(workers);
    return results;
  }

  // ---------------------------------------------------------------------
  // UI
  // ---------------------------------------------------------------------

  function loadSettings() {
    try {
      return JSON.parse(localStorage.getItem(STORAGE_KEY)) || {};
    } catch (e) {
      return {};
    }
  }

  function saveSettings(obj) {
    try {
      localStorage.setItem(STORAGE_KEY, JSON.stringify(obj));
    } catch (e) {
      /* ignoreras */
    }
  }

  function injectStyles() {
    const style = document.createElement('style');
    style.textContent = `
      #hls-fab {
        position: fixed; bottom: 24px; right: 24px; z-index: 999999;
        background: #1a3e8c; color: #fff; border: none; border-radius: 28px;
        padding: 14px 20px; font-size: 14px; font-family: sans-serif;
        box-shadow: 0 2px 10px rgba(0,0,0,0.3); cursor: pointer;
      }
      #hls-fab:hover { background: #14306e; }
      #hls-overlay {
        position: fixed; inset: 0; background: rgba(0,0,0,0.4); z-index: 999998;
        display: flex; align-items: center; justify-content: center;
      }
      #hls-panel {
        background: #fff; width: 560px; max-width: 92vw; max-height: 86vh; overflow-y: auto;
        border-radius: 10px; padding: 20px 24px; font-family: sans-serif; color: #222;
        box-shadow: 0 10px 40px rgba(0,0,0,0.35); position: relative;
      }
      #hls-panel h2 { margin: 0 0 12px; font-size: 18px; color: #1a3e8c; }
      #hls-panel label { display: block; font-size: 13px; margin: 10px 0 4px; font-weight: 600; }
      #hls-panel input[type=date], #hls-panel input[type=time], #hls-panel input[type=number] {
        font-size: 14px; padding: 6px 8px; border: 1px solid #ccc; border-radius: 5px; width: 100%;
        box-sizing: border-box;
      }
      .hls-row { display: flex; gap: 10px; }
      .hls-row > div { flex: 1; }
      #hls-rooms {
        border: 1px solid #ddd; border-radius: 6px; padding: 8px; max-height: 160px; overflow-y: auto;
        margin-top: 4px; font-size: 13px;
      }
      #hls-rooms label { font-weight: 400; display: flex; align-items: center; gap: 6px; margin: 3px 0; }
      #hls-room-toggle { font-size: 12px; color: #1a3e8c; cursor: pointer; text-decoration: underline; margin-left: 8px; }
      #hls-actions { margin-top: 16px; display: flex; gap: 10px; align-items: center; }
      #hls-search-btn {
        background: #1a3e8c; color: #fff; border: none; border-radius: 6px; padding: 10px 18px;
        font-size: 14px; cursor: pointer;
      }
      #hls-search-btn:disabled { opacity: 0.6; cursor: default; }
      #hls-close-btn {
        background: none; border: none; font-size: 20px; cursor: pointer; color: #888;
        position: absolute; top: 14px; right: 16px;
      }
      #hls-status { font-size: 13px; color: #666; }
      #hls-results { margin-top: 18px; }
      .hls-section { margin: 12px 0; }
      .hls-section > summary, .hls-section > h3 {
        font-size: 14px; font-weight: 700; margin: 0 0 6px; cursor: pointer;
      }
      .hls-section > h3 { cursor: default; }
      .hls-hint { font-size: 12px; color: #777; margin: 0 0 6px; }
      .hls-chip {
        display: inline-block; margin: 3px 4px 3px 0; padding: 5px 10px; border-radius: 14px; font-size: 13px;
      }
      .hls-free { background: #d9f2df; color: #1e6b34; }
      .hls-near { background: #fff1c9; color: #7a5a00; cursor: help; }
      .hls-busy { background: #fbdcdc; color: #8c1f1f; cursor: help; }
      .hls-unknown { background: #eee; color: #555; cursor: help; }
      .hls-near-row { font-size: 13px; margin: 2px 0; }
      .hls-note { color: #666; font-size: 12px; }
      .hls-plan { border: 1px solid #ddd; border-radius: 8px; padding: 8px 10px; margin: 6px 0; font-size: 13px; }
      .hls-plan-title { font-weight: 600; margin-bottom: 4px; }
      .hls-seg { display: inline-block; margin: 2px 0; }
      .hls-arrow { margin: 0 6px; color: #888; }
      .hls-empty { font-size: 13px; color: #888; }
    `;
    document.head.appendChild(style);
  }

  function el(tag, className, text) {
    const node = document.createElement(tag);
    if (className) node.className = className;
    if (text !== undefined) node.textContent = text;
    return node;
  }

  function buildPanel() {
    // Öppna aldrig två paneler samtidigt: klick på knappen när panelen är öppen stänger den.
    const existing = document.getElementById('hls-overlay');
    if (existing) {
      existing.remove();
      return;
    }

    const overlay = document.createElement('div');
    overlay.id = 'hls-overlay';

    const settings = loadSettings();
    const today = new Date().toLocaleDateString('sv-SE'); // YYYY-MM-DD i lokal tid
    const initialDate = settings.date && settings.date >= today ? settings.date : today;
    const tolValue = Number.isFinite(settings.tol) ? settings.tol : DEFAULT_TOLERANCE;
    const minSegValue = Number.isFinite(settings.minSeg) ? settings.minSeg : DEFAULT_MIN_SEGMENT;

    overlay.innerHTML = `
      <div id="hls-panel">
        <button id="hls-close-btn" title="Stäng">✕</button>
        <h2>Hitta ledig sal</h2>
        <label for="hls-date">Datum</label>
        <input type="date" id="hls-date" value="${initialDate}">
        <div class="hls-row">
          <div>
            <label for="hls-start">Starttid</label>
            <input type="time" id="hls-start" step="300" value="${settings.start || '08:00'}">
          </div>
          <div>
            <label for="hls-end">Sluttid</label>
            <input type="time" id="hls-end" step="300" value="${settings.end || '09:00'}">
          </div>
        </div>
        <div class="hls-row">
          <div>
            <label for="hls-tol" title="Hur många minuter en sal får sakna i början och slutet och ändå föreslås">Tolerans (min)</label>
            <input type="number" id="hls-tol" min="0" max="60" step="5" value="${tolValue}">
          </div>
          <div>
            <label for="hls-minseg" title="Kortaste tid i en sal när passet delas upp över flera salar">Minsta delpass (min)</label>
            <input type="number" id="hls-minseg" min="5" max="240" step="5" value="${minSegValue}">
          </div>
        </div>
        <label>Salar att kontrollera <span id="hls-room-toggle">välj/avmarkera alla</span></label>
        <div id="hls-rooms"></div>
        <div id="hls-actions">
          <button id="hls-search-btn">Sök lediga salar</button>
          <span id="hls-status"></span>
        </div>
        <div id="hls-results"></div>
      </div>
    `;
    document.body.appendChild(overlay);

    const roomsDiv = overlay.querySelector('#hls-rooms');
    const savedRoomIds = settings.roomIds; // array av id, eller undefined = använd standard
    ROOMS.forEach((room) => {
      const checked = savedRoomIds ? savedRoomIds.includes(room.id) : room.checked;
      const id = `hls-room-${room.id}`;
      const wrap = document.createElement('label');
      wrap.innerHTML = `<input type="checkbox" id="${id}" data-room-id="${room.id}" ${checked ? 'checked' : ''}> ${room.name}`;
      roomsDiv.appendChild(wrap);
    });

    const onKey = (e) => {
      if (e.key === 'Escape') close();
    };
    function close() {
      overlay.remove();
      document.removeEventListener('keydown', onKey);
    }
    document.addEventListener('keydown', onKey);

    overlay.querySelector('#hls-close-btn').addEventListener('click', close);
    overlay.addEventListener('click', (e) => {
      if (e.target === overlay) close();
    });

    overlay.querySelector('#hls-room-toggle').addEventListener('click', () => {
      const boxes = Array.from(roomsDiv.querySelectorAll('input[type=checkbox]'));
      const anyUnchecked = boxes.some((b) => !b.checked);
      boxes.forEach((b) => (b.checked = anyUnchecked));
    });

    overlay.querySelector('#hls-search-btn').addEventListener('click', async () => {
      const dateStr = overlay.querySelector('#hls-date').value;
      const startStr = overlay.querySelector('#hls-start').value;
      const endStr = overlay.querySelector('#hls-end').value;
      const tol = Math.max(0, Math.min(60, Number(overlay.querySelector('#hls-tol').value) || 0));
      const minSeg = Math.max(5, Number(overlay.querySelector('#hls-minseg').value) || DEFAULT_MIN_SEGMENT);
      const statusEl = overlay.querySelector('#hls-status');
      const resultsEl = overlay.querySelector('#hls-results');
      const btn = overlay.querySelector('#hls-search-btn');

      if (!dateStr || !startStr || !endStr) {
        statusEl.textContent = 'Fyll i datum, starttid och sluttid.';
        return;
      }
      if (timeToMinutes(endStr) <= timeToMinutes(startStr)) {
        statusEl.textContent = 'Sluttiden måste vara efter starttiden.';
        return;
      }

      const checkedBoxes = Array.from(roomsDiv.querySelectorAll('input[type=checkbox]:checked'));
      const selectedRooms = checkedBoxes
        .map((b) => ROOMS.find((r) => r.id === Number(b.dataset.roomId)))
        .filter(Boolean);

      if (selectedRooms.length === 0) {
        statusEl.textContent = 'Välj minst en sal.';
        return;
      }

      saveSettings({
        date: dateStr,
        start: startStr,
        end: endStr,
        tol,
        minSeg,
        roomIds: selectedRooms.map((r) => r.id),
      });

      btn.disabled = true;
      resultsEl.innerHTML = '';
      statusEl.textContent = `Söker... 0/${selectedRooms.length}`;

      try {
        const results = await runSearch(dateStr, startStr, endStr, tol, selectedRooms, (done, total) => {
          statusEl.textContent = `Söker... ${done}/${total}`;
        });
        renderResults(resultsEl, results, {
          reqStart: timeToMinutes(startStr),
          reqEnd: timeToMinutes(endStr),
          minSeg,
        });
        statusEl.textContent = `Klart (${new Date().toLocaleTimeString('sv-SE')})`;
      } catch (e) {
        statusEl.textContent = 'Något gick fel: ' + e.message;
      } finally {
        btn.disabled = false;
      }
    });

    return overlay;
  }

  function makeChip(className, text, title) {
    const chip = el('span', 'hls-chip ' + className, text);
    if (title) chip.title = title;
    return chip;
  }

  // En sektion: öppen (alltid synlig rubrik) eller hopfällbar <details>.
  function makeSection(titleText, collapsible, open) {
    if (!collapsible) {
      const sec = el('div', 'hls-section');
      sec.appendChild(el('h3', '', titleText));
      return sec;
    }
    const sec = el('details', 'hls-section');
    if (open) sec.open = true;
    sec.appendChild(el('summary', '', titleText));
    return sec;
  }

  function missText(r) {
    const parts = [];
    if (r.missStart) parts.push(`${r.missStart} min i början`);
    if (r.missEnd) parts.push(`${r.missEnd} min i slutet`);
    return 'saknar ' + parts.join(' och ');
  }

  function renderResults(container, results, params) {
    const byName = (a, b) => a.room.name.localeCompare(b.room.name, 'sv', { numeric: true });
    const free = results.filter((r) => r.status === 'free').sort(byName);
    const near = results
      .filter((r) => r.status === 'near')
      .sort((a, b) => a.missStart + a.missEnd - (b.missStart + b.missEnd) || byName(a, b));
    const busy = results.filter((r) => r.status === 'busy').sort(byName);
    const unknown = results.filter((r) => r.status === 'unknown' || r.status === 'error').sort(byName);
    const usable = results.filter((r) => r.blocks);

    container.innerHTML = '';

    // Om ingen sal gick att tolka (t.ex. utloggad) – visa ett tydligt meddelande istället för 27 grå chips.
    if (usable.length === 0 && unknown.length > 0) {
      container.appendChild(el('div', 'hls-empty', 'Kunde inte läsa något schema: ' + (unknown[0].reason || 'okänt fel')));
      return;
    }

    // 1. Lediga hela passet
    const freeSec = makeSection(`✅ Lediga hela passet (${free.length})`, false);
    if (free.length === 0) {
      freeSec.appendChild(el('div', 'hls-empty', 'Ingen sal är ledig hela passet.'));
    } else {
      free.forEach((r) => freeSec.appendChild(makeChip('hls-free', r.room.name)));
    }
    container.appendChild(freeSec);

    const openRest = free.length === 0;

    // 2. Nästan lediga
    const nearSec = makeSection(`🟡 Nästan lediga (${near.length})`, true, openRest);
    if (near.length === 0) {
      nearSec.appendChild(el('div', 'hls-empty', 'Inga salar som bara saknar några minuter i början/slutet.'));
    } else {
      nearSec.appendChild(el('p', 'hls-hint', 'Lediga, men upptagna en kort stund i början och/eller slutet. Håll muspekaren över salen för att se vad som ligger där.'));
      near.forEach((r) => {
        const row = el('div', 'hls-near-row');
        row.appendChild(makeChip('hls-near', r.room.name, conflictsTitle(r.conflicts)));
        row.appendChild(el('span', 'hls-note', missText(r)));
        nearSec.appendChild(row);
      });
    }
    container.appendChild(nearSec);

    // 3. Byt sal under passet (lediga hela passet-salar utelämnas, de vore ju bättre än att byta)
    const plans = findSplitPlans(
      usable.filter((r) => r.status !== 'free'),
      params.reqStart,
      params.reqEnd,
      params.minSeg
    );
    const planSec = makeSection(`🔀 Byt sal under passet (${plans.length} förslag)`, true, openRest);
    if (plans.length === 0) {
      planSec.appendChild(
        el('div', 'hls-empty', `Hittade ingen uppdelning med delpass på minst ${params.minSeg} min. Prova ett lägre värde på "Minsta delpass".`)
      );
    } else {
      plans.forEach((plan, idx) => {
        const card = el('div', 'hls-plan');
        card.appendChild(el('div', 'hls-plan-title', `Förslag ${idx + 1} – ${plan.length} salar, ${plan.length - 1} byte${plan.length - 1 > 1 ? 'n' : ''}`));
        plan.forEach((seg, i) => {
          if (i > 0) card.appendChild(el('span', 'hls-arrow', '→'));
          const wrap = el('span', 'hls-seg');
          wrap.appendChild(makeChip('hls-free', seg.room.name));
          wrap.appendChild(el('span', 'hls-note', `${minutesToTime(seg.s)}–${minutesToTime(seg.e)} (${seg.e - seg.s} min)`));
          card.appendChild(wrap);
        });
        planSec.appendChild(card);
      });
    }
    container.appendChild(planSec);

    // 4. Upptagna
    if (busy.length) {
      const busySec = makeSection(`❌ Upptagna salar (${busy.length})`, true, false);
      busy.forEach((r) => busySec.appendChild(makeChip('hls-busy', r.room.name, r.reason || 'Upptagen')));
      container.appendChild(busySec);
    }

    // 5. Kunde inte avgöra
    if (unknown.length) {
      const unknownSec = makeSection(`⚠️ Kunde inte avgöra (${unknown.length})`, true, false);
      unknown.forEach((r) => unknownSec.appendChild(makeChip('hls-unknown', r.room.name, r.reason || '')));
      container.appendChild(unknownSec);
    }
  }

  function init() {
    injectStyles();
    const fab = document.createElement('button');
    fab.id = 'hls-fab';
    fab.textContent = '🔎 Hitta ledig sal';
    fab.addEventListener('click', buildPanel);
    document.body.appendChild(fab);
  }

  if (document.readyState === 'loading') {
    document.addEventListener('DOMContentLoaded', init);
  } else {
    init();
  }
})();
