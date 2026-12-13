// Reads the riser ("one-line") pages of an nLight wiring diagram (Visual Controls PDF) into
// zones: [{ bridge, port, room, floor, devices: [{ n, model, tag, room, sl, fixture }] }].
//
// COORDINATES (zone.box, device.box, plan boxes): PDF viewport units at scale 1, exactly what pdf.js
// page.getViewport({ scale: 1 }) gives: origin at the TOP-LEFT corner of the page as displayed (page /Rotate applied),
// x to the right, y DOWN, 1 unit = 1/72 inch. box = [x0, y0, x1, y1] with x0 < x1 and y0 < y1. page is 1-based.
// To draw on a canvas rendered at scale s, multiply every number by s.
//
// How it reads: every page's text items keep their position. Zone headers ("63 B15 Port 4 - ROOM", "nLight - ROOM" ...) and
// devices ("NCM PDT 9 RJB" / "[OS1 - label]" / "#12, #13") are recognised from the text, then each device is put in the
// one-line it is DRAWN in: Visual Controls draws a one-line as a chain of devices with its numbered title (callout circle +
// header) underneath at the bottom-left, so a device belongs to the nearest title below it that starts left of it.
// Text order is only the fallback (plain-text input, or a device drawn where no title is below it).
// out.check says what was read and what looks wrong (callout numbers seen / missing, warnings in plain English).
const Riser = (() => {
  const STOP = new Set(["SPLITTER", "LOAD", "RED", "BLACK", "WHITE", "GRN", "CAT5e", "N H", "H", "N", "BLUE N", "VI GY", "BLK/ORG", "BLK/ORN", "0-10V DIM", "ORG 277V", "BLK- 120V/", "PS 150"]);
  // Zone headers: "BRG 2 Port 1 - ROOM", "B1 Port 2", "HUB 1 Port 4", or a standalone "1ST FLOOR - Room".
  const isHeader = (t, next) => {
    if (!next) return false;
    const m = t.match(/^(.{1,24}?)\s+Port\s+\d+\b/i);
    if (m && !/^(To|On|\[)/i.test(m[1]) && !/[\[\]]/.test(m[1])) return true;
    // (a comma is fine in an "nLight ... - ROOM" header: "nLight Air Standalone - LEARNING LAB A-D, 201A-D")
    // (long room lists are fine after "nLight ... -": "nLight Air Standalone - CO-WORKING OPEN OFFICE 170/174/FOCUS 180A 180B")
    return /\s-\s/.test(t) && !/^\[/.test(t) && (!/[,:]/.test(t) || /^nLight\b/i.test(t)) && t.length < (/^nLight\b/i.test(t) ? 110 : 70);
  };
  // The plan-sheet reference that often sits under a header ("LC 1.1", "E2.11", "E-401", "LC 1.0, LC 1.1"): not a floor, not a room.
  const SHEET = /^((LC|E)\s?-?\d+(\.\d+)?[A-Z]?(\s*\(.*\))?)(\s*,\s*(LC|E)\s?-?\d+(\.\d+)?[A-Z]?)*$/i;
  const NUMS = /^(#\d+(\s*,\s*#\d+)*(\s*,\s*#(\.{2,}|\u2026))?,?|#(\.{2,}|\u2026))$/; // "#12", "#609, #610, #..."
  // "Barcode Template" pages at the end of many Visual Controls diagrams: a device schedule, section by section
  // ("Bridge B1, Port 1" or a room name), then "Icon ID Tag ... Barcode", then one row per device "12 NCM PDT 9 ... ROOM".
  function barcodeTable(L) {
    const rows = []; let sec = "", on = false;
    for (let i = 0; i < L.length; i++) {
      const l = L[i];
      if (/^Icon ID\b/.test(l)) { sec = L[i - 1] || ""; on = true; continue; }
      if (!on) continue;
      if (/^Created in Visual Controls/i.test(l)) { on = false; continue; }
      const m = l.match(/^(\d{1,4})\s+(\S.*)$/);
      if (m) rows.push({ id: m[1], sec, rest: m[2] + " " + (/^\d{1,4}\s/.test(L[i + 1] || "") ? "" : (L[i + 1] || "")) });
      else if (rows.length) rows[rows.length - 1].rest += " " + l;
    }
    return rows;
  }
  const norm = s => String(s || "").toUpperCase().replace(/[^A-Z0-9]/g, "");
  const bpOf = r => r.sec.match(/^(?:Bridge\s+)?(.+?),\s*Port\s+(\d+)$/i);
  const isNetRow = r => /^(Not In Room|Network Devices)$/i.test(r.sec) || /\bN?BRG\b|NBRG|NECY/i.test(r.rest);
  // Riser pages drawn with the device numbers turned off: take the numbers from the Barcode Template table, zone by zone
  // (bridge + port, otherwise the room), matching on the model, then the tag. Table rows the riser never drew (a "#..."
  // list cut off by the PDF) are added to that zone, flagged tableOnly. Devices that get a number this way are flagged fromTable.
  function fillFromTable(zones, rows) {
    if (!rows.length || !zones.some(q => q.devices.some(d => !d.n))) return 0;
    const used = new Set(zones.flatMap(q => q.devices.map(d => d.n)).filter(Boolean)); let filled = 0;
    for (const q of zones) {
      if (!q.devices.some(d => !d.n)) continue;
      const free = rows.filter(r => !used.has(r.id) && !isNetRow(r));
      // a room-named section can still say the bridge and port on each row ("16 n FIXTURE L04 B1" / "PORT 2"): it must not disagree
      const agrees = r => { const p = (r.rest.match(/\bPORT\s*(\d+)\b/i) || [])[1], b = (r.rest.match(/\b(B\d{1,3})\b/) || [])[1];
        return (!p || !q.port || p === String(q.port)) && (!b || !/^B\d+$/i.test(q.bridge) || norm(b) === norm(q.bridge)); };
      const room = norm(q.room);
      let mine = free.filter(r => { const bp = bpOf(r); return bp ? norm(bp[1]) === norm(q.bridge) && bp[2] === String(q.port) : room && norm(r.sec) === room && agrees(r); });
      if (!mine.length && room.length > 2) mine = free.filter(r => { const a = norm(r.sec); return !bpOf(r) && a.length > 2 && (a.includes(room) || room.includes(a)) && agrees(r); });
      if (!mine.length) continue;
      const take = r => { used.add(r.id); filled++; return r.id; };
      for (const d of q.devices) {
        if (d.n) continue;
        const mm = norm(d.model).slice(0, 12), tg = norm(d.tag);
        const r = mine.find(r => !used.has(r.id) && mm && norm(r.rest).includes(mm))
          || mine.find(r => !used.has(r.id) && tg.length > 1 && norm(r.rest).includes(tg))
          || (d.fixture || d.truncated ? mine.find(r => !used.has(r.id) && /FIXTURE|LUMINAIRE/i.test(r.rest)) : null);
        if (r) { d.n = take(r); d.fromTable = true; }
      }
      // same number of unmatched riser devices and unused table rows in this zone (a "#..." list cut short, a model written
      // differently): pair them in drawing order. That is a guess, flagged byOrder.
      const bl = q.devices.filter(d => !d.n), left = mine.filter(r => !used.has(r.id));
      if (bl.length && bl.length === left.length) bl.forEach((d, k) => { d.n = take(left[k]); d.fromTable = true; d.byOrder = true; });
      for (const r of mine) if (!used.has(r.id)) q.devices.push({ n: take(r), model: r.rest.trim().slice(0, 40), tag: "", room: q.room, sl: "", fixture: /FIXTURE/i.test(r.rest), fromTable: true, tableOnly: true, ...(q.page ? { page: q.page } : {}) });
    }
    return filled;
  }

  // ----- geometry helpers -----
  const R = v => Math.round(v * 10) / 10;
  const union = (a, b) => !a ? b && b.slice() : !b ? a.slice() : [Math.min(a[0], b[0]), Math.min(a[1], b[1]), Math.max(a[2], b[2]), Math.max(a[3], b[3])];
  // a text line's own reading frame: X along the text, Y "down" across it (so rotated sheets read like upright ones)
  const toF = (b, ang) => { if (!b) return null; const r = ang * Math.PI / 180, c = Math.cos(r), s = Math.sin(r);
    const P = [[b[0], b[1]], [b[2], b[1]], [b[0], b[3]], [b[2], b[3]]].map(([x, y]) => [x * c + y * s, -x * s + y * c]);
    return [Math.min(...P.map(p => p[0])), Math.min(...P.map(p => p[1])), Math.max(...P.map(p => p[0])), Math.max(...P.map(p => p[1]))]; };
  const fromF = (b, ang) => { const r = ang * Math.PI / 180, c = Math.cos(r), s = Math.sin(r);
    const P = [[b[0], b[1]], [b[2], b[1]], [b[0], b[3]], [b[2], b[3]]].map(([X, Y]) => [X * c - Y * s, X * s + Y * c]);
    return [Math.min(...P.map(p => p[0])), Math.min(...P.map(p => p[1])), Math.max(...P.map(p => p[0])), Math.max(...P.map(p => p[1]))].map(R); };
  const snap = a => { const q = Math.round(a / 90) * 90; return Math.abs(a - q) < 8 ? (q === -180 ? 180 : q) : a; };
  // One text line from pdf.js items: text, page, box (viewport), font size, angle; items kept for sub-boxes.
  function mkLine(p, items) {
    let t = "", box = null, fs = 0; const angs = {}; const its = [];
    for (const it of items) { t += it.s; if (!it.s.trim()) continue; box = union(box, it.b); if (it.fs > fs) fs = it.fs; angs[it.a] = (angs[it.a] || 0) + it.s.length; its.push(it); }
    const a = +(Object.entries(angs).sort((x, y) => y[1] - x[1])[0] || [0])[0];
    return { t, p, box, fs, a, items: its };
  }
  // the items of a header line that belong to the header itself (a sheet title can share the line: "AMMO BREAKDOWN5 BRG 1 ...")
  function headerItems(o) {
    const its = o.items || []; if (its.length < 2) return its;
    const cl = [[its[its.length - 1]]];
    for (let k = its.length - 2; k >= 0; k--) {
      const a = toF(its[k].b, o.a), b = toF(cl[0][0].b, o.a), f = Math.max(its[k].fs, cl[0][0].fs);
      if (b[0] - a[2] < 2.5 * f && a[0] < b[2] && Math.abs(a[3] - b[3]) < f) cl[0].unshift(its[k]); else break;
    }
    return cl[0];
  }

  function parseLines(input, opt) {
    opt = opt || {};
    const zones = [], backbone = []; let z = null;
    const LO = [];
    for (const x of input || []) { const o = typeof x === "string" ? { t: x } : x; const t = String(o.t || "").replace(/\s+/g, " ").trim(); if (t) LO.push({ ...o, t }); }
    const L = LO.map(o => o.t), geo = LO.some(o => o.box);
    const zm = new Map(), dm = new Map(); let grp = 0; // bookkeeping: zone -> header line, device -> its drawn lines
    // Which bridges hang off which Eclypse: each "Network Riser - NECY2" page lists its bridges (B14, HUB 2 ...) before the title block.
    const necyOf = {}, necyNames = []; { let cur = null;
      for (const l of L) {
        const t = l.match(/^\d*\s*Network Riser\s*-\s*(N?ECY\s*\d+)\s*$/i);
        if (t) { cur = t[1].replace(/\s+/g, "").toUpperCase(); if (!necyNames.includes(cur)) necyNames.push(cur); continue; }
        if (cur && /^Drawing Type:/i.test(l)) { cur = null; continue; }
        if (cur && /^(B\d+|HUB\s*\d*|BRG\s*\d+)$/i.test(l)) necyOf[l.replace(/[\s_]+/g, " ").toUpperCase()] = cur;
      } }
    for (let i = 0; i < L.length; i++) {
      let t = L[i], m, callout = "";
      // "4 BRG 2 Port 1 - ROOM", or the number on its own line
      if ((m = t.match(/^(\d{1,3}) (.+)$/)) && isHeader(m[2], L[i + 1])) { t = m[2]; callout = m[1]; }
      else if (/^\d{1,3}$/.test(t) && isHeader(L[i + 1] || "", L[i + 2])) { callout = t; t = L[++i]; }
      // A sheet title can bleed onto the front of a header line ("AMMO BREAKDOWN5 BRG 1 Port 1 - Ammo Breakdown"):
      // pull the bridge-port-room header out of the middle when the line doesn't start clean.
      else if ((m = t.match(/(?:^|[^A-Za-z0-9[])((?:NBRG8?|BRIDGE|BRG|HUB)\s*\d+\s+Port\s+\d+\s*-\s*\S.*)$/i))) { callout = (t.slice(0, t.length - m[1].length).match(/(\d{1,3})\s*$/) || [, ""])[1]; t = m[1]; }
      else t = null;
      if (t) {
        const b = t.match(/^(.{1,24}?)\s+Port\s+(\d+)\s*(?:-\s*(.*))?$/i);
        const riser = /network riser|backbone/i.test(t) && !b; // (a room can be named "Backbone": "BRG 2 Port 7 - Backbone" is still a port)
        // "nLight - ROOM", "nLight Air - ROOM", "nLight Air R1 - ROOM", "nLight Air nECYD - ROOM", "nLight Air NECY1 - ROOM"
        const HDR = /^nLight(?:\s+(Air))?(?:\s+Standalone)?(?:\s+((?!-)[A-Za-z]{1,6}\d*))?\s+-\s+/i, hm = b ? null : t.match(HDR);
        const air = !!hm && !riser;
        z = b && !riser ? { bridge: b[1].trim(), port: b[2], room: (b[3] || "").trim(), floor: "", devices: [] }
              : { bridge: "", port: "", room: (hm ? t.replace(HDR, "") : t).trim(), floor: "", devices: [], riser, ...(air ? { standalone: true, airPage: !!hm[1], ...(hm[1] && hm[2] ? { airEcy: hm[2] } : {}) } : {}) };
        const zi = { h: i, c: callout, f: -1, k: zones.length, sched: /^Icon ID\b/.test(L[i + 1] || "") }; // (sched: a Barcode Template section title, not a one-line)
        const f = L[i + 1] || "";
        if (SHEET.test(f)) { z.sheet = f; zi.f = ++i; }
        else if (/^[A-Z0-9][A-Za-z0-9 .,\-\/&]{1,80}$/.test(f) && !STOP.has(f) && !/^(SPLITTER|NCM|NPOD|NPP|NPS|NWSX|NIO|ARP|x\d|Backbone$)/i.test(f) && !/^#/.test(f)) { z.floor = f; zi.f = ++i; }
        // "nLight - LEVEL 7 - Roomless Standalone": LEVEL 7 is the floor, there is no room
        if (/\s-\s*Roomless Standalone$/i.test(z.room)) { const pre = z.room.replace(/\s-\s*Roomless Standalone$/i, "").trim(); if (!z.floor || z.floor === pre) z.floor = SHEET.test(pre) ? "" : pre; z.room = ""; z.roomless = true; }
        if (callout) z.callout = +callout;
        zm.set(z, zi); zones.push(z); continue;
      }
      if (z && z.riser && /^#\d+$/.test(L[i + 1] || "") && /^[A-Z0-9][A-Z0-9 _\-]{0,15}$/i.test(L[i]) && !STOP.has(L[i]) && !/^(PS \d+|BY OTHERS|LAN)$/i.test(L[i])) {
        const win = L.slice(Math.max(0, i - 10), i).join(" ");
        if (/nBRG/i.test(win) || /PS 150|NECY|nECY/i.test(win + " " + L[i])) {
          const n = L[i + 1].slice(1), isB = /nBRG/i.test(L.slice(Math.max(0, i - 4), i).join(" "));
          if (!backbone.some(x => x.n === n || x.name === L[i])) backbone.push({ name: L[i], n, model: isB ? "nBRG 8" : "nECY" });
        }
      }
      if (!z || !L[i].startsWith("[")) continue;
      // a device: [model line] [TAG - label] #12, #13
      let j = i, br = L[i];
      while (!br.includes("]") && j + 1 < L.length && j - i < 3) br += " " + L[++j];
      const tm = br.match(/^\[(.+?)(?:\s+-\s+([^\]]*))?\]/); if (!tm) continue;
      const nums = []; let k = j + 1;
      // long number lists are cut off by the PDF ("#609, #610, #..."): keep the listed ones and note the list was truncated
      let trunc = false;
      while (k < L.length && NUMS.test(L[k])) { if (/#(\.{2,}|\u2026)/.test(L[k])) trunc = true; L[k].replace(/#(\d+)/g, (_, n) => nums.push(n)); k++; }
      const prev = L[i - 1] || "";
      const unnumbered = !nums.length; // some plans: "NCM PDT 9 RJB" then "[OS4]", no device numbers
      const g = ++grp;
      if (unnumbered && (z.standalone && !z.bridge)) { // nLight Air / standalone one-lines carry no SensorView numbers: list the devices by room so a sticker sheet can still be built
        if (z.standalone && !z.bridge) {
          const tag0 = tm[1].trim(), lab0 = (tm[2] || "").trim(), q = prev.match(/^x(\d+)(?:\s*-\s*.+)?$/i);
          const slAt = /^[a-z](\/[a-z])*$/.test(L[i - 2] || "") ? i - 2 : (!q && /^[a-z](\/[a-z])*$/.test(L[i - 3] || "") ? i - 3 : -1);
          const info = { g, t0: i, t1: j, n0: -1, n1: -1, m0: i - 1, m1: i - 1, s: slAt };
          if (q) { for (let c = 0; c < Math.min(+q[1], 60); c++) { const d = { n: "", model: z.airPage ? "nLight AIR fixture" : "Fixture", tag: tag0, room: lab0, sl: slAt === i - 2 ? L[i - 2] : "", fixture: true, air: !!z.airPage }; z.devices.push(d); dm.set(d, info); } }
          else if (!/^(n|nLIGHT AIR|ENABLED|FIXTURE|LOAD)$/i.test(prev) && prev.length < 40) { const d = { n: "", model: prev.replace(/\s+XX$/, ""), tag: tag0, room: lab0, sl: slAt >= 0 ? L[slAt] : "", fixture: false, air: !!z.airPage }; z.devices.push(d); dm.set(d, info); }
        }
        continue;
      }
      if (unnumbered && (z.riser || /^PORT\s*\d/i.test(tm[1]) || /^(SPARE|TO)\b/i.test(tm[1]) || (/[a-z]/.test(tm[1].replace(/\s*-.*$/, "")) && !/^[A-Z]{1,3}\d{1,3}[a-z]?$/i.test(tm[1].split(/\s+-\s+/)[0].trim())))) continue;
      // "x5" or "x5 - FIXTURE L04": a group of 5 fixtures (model after the dash)
      const xq = prev.match(/^x(\d+)(?:\s*-\s*(.+))?$/i), fixture = !!xq;
      let model = fixture ? (xq[2] || "") : prev, m0 = i - 1;
      if (!fixture && /^[A-Z]{2}( [A-Z]{2})?$/.test(prev) && L[i - 2]) { model = L[i - 2] + " " + prev; m0 = i - 2; } // wrapped model (ARP ... SC SM)
      let sl = "", slAt = -1;
      const back = fixture ? 1 : (model === prev ? 1 : 2);
      const a = L[i - back - 1] || "", b2 = L[i - back - 2] || "", c = L[i - back - 3] || "";
      if (a === "LOAD") { const cand = b2 !== "RED" ? b2 : c; if (!STOP.has(cand) && !/277V|120V|BLK|ORG|GRN|WHITE/.test(cand) && cand.length <= 24) { sl = cand; slAt = b2 !== "RED" ? i - back - 2 : i - back - 3; } } // power pack switch leg
      else if (!STOP.has(a) && a.length <= 14 && /^([a-z](\/[a-z])*|F\d+|[A-Z]?\d+[a-z]?)$/.test(a)) { sl = a; slAt = i - back - 1; } // switch letters
      const tag = tm[1].trim(), label = (tm[2] || "").trim();
      const info = { g, t0: i, t1: j, n0: nums.length ? j + 1 : -1, n1: nums.length ? k - 1 : -1, m0, m1: i - 1, s: slAt, trunc };
      for (const n of (unnumbered ? Array(fixture ? Math.min(+xq[1], 200) : 1).fill("") : nums)) { const d = { n, model: model.replace(/\s+XX$/, ""), tag, room: label, sl: sl.replace(/\.$/, ""), fixture }; z.devices.push(d); dm.set(d, info); }
      if (trunc && fixture) { const q = +xq[1]; for (let c2 = nums.length; c2 < Math.min(q, 200); c2++) { const d = { n: "", model: "", tag, room: label, sl: sl.replace(/\.$/, ""), fixture, truncated: true }; z.devices.push(d); dm.set(d, info); } } // "x23" fixtures, only 12 numbers shown: the rest get blank numbers
      i = unnumbered ? i : k - 1;
    }

    const warn = [], notes = { moved: 0, outside: 0, floorFixed: 0 };
    if (geo) placeByGeometry(zones, LO, zm, dm, warn, notes);

    // A header with no room ("63 B15 Port 4"): borrow the room from a device's tag ("[DP1 - Room 97]"). That is the designer's
    // tag, not the zone name, and can be wrong, so say where it came from (roomFromTag) and let the tools ask to check it.
    for (const zz of zones) if (!zz.room) { const d = zz.devices.find(d => d.room); zz.room = d ? d.room : (zz.floor || ""); if (d && !zz.standalone) zz.roomFromTag = d.tag || "device"; }
    const out = zones.filter(zz => zz.devices.length && !zz.riser);
    const table = barcodeTable(L);
    out.tableRows = table.length; out.fromTable = fillFromTable(out, table); // how many device numbers came from the Barcode Template pages
    out.backbone = backbone;
    if (Object.keys(necyOf).length) { out.necyOf = necyOf; out.necyNames = necyNames; }
    out.ecyCount = Math.max(necyNames.length, backbone.filter(x => x.model === "nECY").length); // how many Eclypses the plan shows (0 = unknown)
    if (opt.blankRiser) for (const zz of out) if (zz.bridge) for (const d of zz.devices) { d.trueN = d.n; d.n = ""; } // (test only: hide the riser numbers to score the plan pairing)
    if (opt.plan) applyPlan(out, opt.plan, warn, opt);
    out.check = buildCheck(out, zones, LO, zm, table, warn, notes, opt);
    return out;
  }

  // ----- geometry: put every device in the one-line it is drawn in, give zones and devices a page + box -----
  function placeByGeometry(zones, LO, zm, dm, warn, notes) {
    const hdr = []; // header geometry per zone
    for (const z of zones) {
      const zi = zm.get(z), o = LO[zi.h]; if (!o || !o.box || zi.sched) continue;
      const its = headerItems(o); let hb = null; for (const it of its) hb = union(hb, it.b);
      if (zi.c && LO[zi.h - 1] && LO[zi.h - 1].t === zi.c && LO[zi.h - 1].box && LO[zi.h - 1].p === o.p) hb = union(hb, LO[zi.h - 1].box); // the callout number on its own line
      const F = toF(hb, o.a), fs = Math.max(...its.map(it => it.fs), 1);
      // the line under the header (floor or plan sheet) must sit right under it; if text order picked something else, look below the header
      if (zi.f >= 0) { const fo = LO[zi.f], ff = fo && fo.box && toF(fo.box, o.a);
        if (!ff || fo.p !== o.p || ff[1] < F[1] || ff[1] - F[3] > 1.5 * fs || ff[0] - F[0] > 6 * fs || F[0] - ff[0] > 6 * fs) { zi.fBad = true; } }
      hdr.push({ z, zi, p: o.p, a: snap(o.a), F, fs, box: hb });
      z.page = o.p;
    }
    // every device group (one drawn symbol: "x5" fixtures are one group)
    const groups = new Map();
    for (const z of zones) for (const d of z.devices) { const info = dm.get(d); if (!info) continue; if (!groups.has(info.g)) groups.set(info.g, { info, z, devs: [] }); groups.get(info.g).devs.push(d); }
    for (const G of groups.values()) {
      const { info } = G, to = LO[info.t0]; if (!to || !to.box) continue;
      const ang = snap(to.a), lines = [];
      for (let q = info.t0; q <= info.t1; q++) lines.push(q);
      for (let q = info.m0; q <= info.m1; q++) if (q >= 0) lines.push(q);
      if (info.n0 >= 0) for (let q = info.n0; q <= info.n1; q++) lines.push(q);
      if (info.s >= 0) lines.push(info.s);
      let FB = null; const fs = to.fs || 6;
      for (const q of lines) { const o = LO[q]; if (!o || !o.box || o.p !== to.p) continue; const f = toF(o.box, ang); if (q === info.s && FB && (f[2] < FB[0] - 15 * fs || f[0] > FB[2] + 15 * fs)) continue; FB = union(FB, f); }
      const TF = toF(to.box, ang), cx = (TF[0] + TF[2]) / 2;
      if (info.n0 < 0) FB[1] = Math.min(FB[1], TF[1] - 9 * fs); // no number above it: leave room for the symbol drawn above the model text
      G.page = to.p; G.box = fromF([FB[0] - fs * 0.5, FB[1] - fs * 0.5, FB[2] + fs * 0.5, FB[3] + fs * 0.5], ang);
      // Is the title it follows in the PDF a place it can be drawn? (same page, the title below it and starting left of it,
      // and no other title of that column in between). Visual Controls writes each one-line as one block, so text order is
      // right almost always; the drawing only overrules it when text order is impossible.
      const usable = h => h.p === to.p && h.a === ang && !h.z.riser && !h.zi.sched;
      const below = h => usable(h) && h.F[1] >= TF[3] - 0.5 * fs && h.F[0] - 2 * h.fs <= cx;
      const own = hdr.find(h => h.z === G.z);
      const blocked = h0 => hdr.some(h => h !== h0 && below(h) && h.F[1] < h0.F[1] - h0.fs && h.F[0] >= h0.F[0] - h0.fs);
      if (own && below(own) && !blocked(own)) continue;
      // otherwise: the nearest row of titles below it, then the right-most title in that row that starts left of it
      const cand = hdr.filter(below);
      let best = null;
      if (cand.length) {
        const dmin = Math.min(...cand.map(h => h.F[1] - TF[3]));
        best = cand.filter(h => h.F[1] - TF[3] <= dmin + 2 * h.fs).sort((x, y) => y.F[0] - x.F[0])[0];
      }
      if (!best) { if (hdr.some(usable)) { notes.outside++; G.outside = true; } continue; }
      if (best.z !== G.z) { G.from = G.z; G.z = best.z; notes.moved++; }
    }
    // apply moves, keeping each zone's devices in drawing order (left to right along the chain)
    const byZone = new Map(zones.map(z => [z, []]));
    for (const G of groups.values()) byZone.get(G.z).push(G);
    for (const z of zones) {
      const gs = byZone.get(z); if (!gs.length && !z.devices.length) continue;
      const loose = z.devices.filter(d => !dm.get(d)); // (no bookkeeping: cannot happen today, kept for safety)
      const moved = gs.some(G => G.from) || [...groups.values()].some(G => G.from === z);
      if (moved) {
        gs.sort((x, y) => x.info.t0 - y.info.t0);
        z.devices = gs.flatMap(G => G.devs).concat(loose);
      }
      for (const G of gs) for (const d of G.devs) { if (G.page) d.page = G.page; if (G.box) d.box = G.box; if (G.from) d.movedFrom = (G.from.bridge ? G.from.bridge + " Port " + G.from.port : G.from.room) || "?"; }
      if (gs.some(G => G.from)) z.reassigned = gs.filter(G => G.from).reduce((a, G) => a + G.devs.length, 0);
    }
    // zone boxes: title + the devices drawn above it + the "To B5 Port 2 / On Backbone" label at its left
    for (const h of hdr) {
      const z = h.z; let F = h.F;
      const zi = h.zi; if (zi.f >= 0 && !zi.fBad && LO[zi.f].box) F = union(F, toF(LO[zi.f].box, h.a));
      for (const d of z.devices) if (d.box && d.page === h.p) F = union(F, toF(d.box, h.a));
      // backbone label of this one-line: nearest "To <bridge> Port <n>" above the title, left of the first device
      const lab = [];
      LO.forEach((o, q) => { if (o.p !== h.p || !o.box || !/^To\s.+\sPort\s*\d+$/i.test(o.t)) return; const f = toF(o.box, h.a);
        if (f[1] < h.F[1] && f[1] > F[1] - 4 * h.fs && f[0] >= h.F[0] - 6 * h.fs && f[2] <= F[2]) lab.push({ o, q, f }); });
      if (lab.length) { const L0 = lab.sort((a, b) => b.f[1] - a.f[1])[0]; h.label = L0.o.t; F = union(F, L0.f); const on = LO[L0.q + 1]; if (on && on.box && /^On Backbone$/i.test(on.t)) F = union(F, toF(on.box, h.a)); }
      z.box = fromF([F[0] - h.fs * 0.3, F[1] - h.fs * 0.3, F[2] + h.fs * 0.3, F[3] + h.fs * 0.3], h.a);
      // the title text (callout, "B5 Port 1 - ROOM", the floor line under it): the scan PDF keeps its ID boxes off it
      { let tb = h.box; if (zi.f >= 0 && !zi.fBad && LO[zi.f].box) tb = union(tb, LO[zi.f].box); const p = h.fs * 0.2; z.tbox = [tb[0] - p, tb[1] - p, tb[2] + p, tb[3] + p]; }
      if (h.label && z.bridge) { const m = h.label.match(/^To\s+(.+?)\s+Port\s*(\d+)$/i); if (m && (norm(m[1]) !== norm(z.bridge) || m[2] !== String(z.port))) warn.push(`Page ${h.p}: one-line "${z.bridge} Port ${z.port}" starts with the cable label "${h.label}" - check which port it is.`); }
    }
    return hdr;
  }

  // ----- completeness check -----
  function buildCheck(out, zones, LO, zm, table, warn, notes, opt) {
    const W = warn.slice();
    const devs = out.flatMap(z => z.devices), drawn = devs.filter(d => !d.tableOnly);
    // callout numbers: zone headers + other numbered titles drawn in the title font on riser pages
    const seen = new Map(), unread = []; // n -> what
    for (const z of zones) if (z.callout && !zm.get(z).sched) seen.set(z.callout, z.riser ? "riser" : "zone"); // (not the schedule's section titles)
    const rp = new Set(zones.map(z => z.page).filter(Boolean));
    if (LO.some(o => o.box)) {
      const byP = new Map(); for (const o of LO) if (rp.has(o.p)) { if (!byP.has(o.p)) byP.set(o.p, []); byP.get(o.p).push(o); }
      for (const [, Ls] of byP) {
        const tf = Ls.filter(o => /^\[/.test(o.t)).map(o => o.fs).sort((a, b) => a - b), ref = tf.length >= 2 ? tf[tf.length >> 1] : 0; if (!ref) continue;
        Ls.forEach((o, q) => { if (o.fs < ref * 1.45 || o.fs > ref * 2.6) return;
          const m = o.t.match(/^(\d{1,3})(?:\s+(.*))?$/); if (!m) return;
          // a lone number that ends the title before it on the same baseline ("... - Open Work Area" "116") is a room number
          const pv = Ls[q - 1];
          if (!m[2] && pv && pv.box && o.box && pv.a === o.a && Math.abs(pv.fs - o.fs) < 0.2 * o.fs) {
            const A = toF(o.box, o.a), P = toF(pv.box, pv.a);
            if (Math.abs(P[3] - A[3]) < 0.5 * o.fs && A[0] >= P[2] - o.fs && A[0] - P[2] < 2 * o.fs) return;
          }
          const rest = m[2] || ((Ls[q + 1] && Ls[q + 1].fs >= ref * 1.45) ? Ls[q + 1].t : "");
          if (!/[A-Za-z]{2}/.test(rest) || /^\d+\/\d+|=|'/.test(rest)) return;
          if (seen.has(+m[1])) return;
          seen.set(+m[1], /network riser|backbone/i.test(rest) ? "riser" : "other");
          // a numbered one-line title that was not read as a one-line: its devices end up under a neighbour
          if (/\s-\s|\bPort\s+\d/i.test(rest)) unread.push(`${m[1]} "${rest.slice(0, 60)}" (page ${o.p})`); });
      }
    }
    if (unread.length) W.push(`One-line title${unread.length > 1 ? "s" : ""} ${unread.slice(0, 8).join(", ")}${unread.length > 8 ? " and " + (unread.length - 8) + " more" : ""} could not be read as ${unread.length > 1 ? "one-lines" : "a one-line"}; ${unread.length > 1 ? "their" : "its"} devices may be listed under the one-line next to ${unread.length > 1 ? "them" : "it"}.`);
    const callouts = [...seen.keys()].sort((a, b) => a - b), max = callouts.length ? callouts[callouts.length - 1] : 0, missing = [];
    for (let k = 1; k <= max; k++) if (!seen.has(k)) missing.push(k);
    if (missing.length && callouts.length >= 3) W.unshift(`One-line callout number${missing.length > 1 ? "s" : ""} ${fmtList(missing)} ${missing.length > 1 ? "are" : "is"} not in this PDF (the callouts go up to ${max}). A page may be missing or unreadable.`);
    // headers that came out with no devices
    const empty = zones.filter(z => !z.riser && !z.devices.length && !zm.get(z).sched);
    for (const z of empty) W.push(`${zname(z)} has no devices on the drawing${z.page ? " (page " + z.page + ")" : ""}.`);
    // the same bridge + port twice
    const bp = new Map(); for (const z of out) if (z.bridge && z.port) { const k = norm(z.bridge) + ":" + z.port; bp.set(k, (bp.get(k) || []).concat(z)); }
    for (const [, zs] of bp) if (zs.length > 1) W.push(`${zs[0].bridge} Port ${zs[0].port} is drawn ${zs.length} times (${zs.map(z => z.page ? "page " + z.page : (z.room || "?")).join(", ")}). Its devices are listed under each.`);
    // device-number lists the PDF cut off and the table could not fill
    const cut = out.filter(z => z.devices.some(d => d.truncated && !d.n));
    for (const z of cut) { const k = z.devices.filter(d => d.truncated && !d.n).length; W.push(`${zname(z)}: the drawing cut off the device-number list ("#..."); ${k} device number${k > 1 ? "s are" : " is"} unknown.`); }
    if (notes.outside) W.push(`${notes.outside} device group${notes.outside > 1 ? "s are" : " is"} drawn where no one-line title is below ${notes.outside > 1 ? "them" : "it"}; ${notes.outside > 1 ? "they were" : "it was"} kept with the title before ${notes.outside > 1 ? "them" : "it"} in the PDF.`);
    // numbered drawing with some devices left without a number
    const numbered = drawn.filter(d => d.n).length;
    const netBlank = out.filter(z => z.bridge).flatMap(z => z.devices.filter(d => !d.n));
    if (numbered && netBlank.length) W.push(`${netBlank.length} networked device${netBlank.length > 1 ? "s have" : " has"} no device number on the drawing or in its schedule.`);
    // device numbers: anything between 1 and the highest that never shows up (riser, backbone or schedule)
    const nums = new Set(devs.map(d => +d.n).filter(Boolean)); (out.backbone || []).forEach(b => b.n && nums.add(+b.n)); table.forEach(r => nums.add(+r.id));
    let numGaps = [];
    if (nums.size >= 5) { const mx = Math.max(...nums); for (let k = 1; k <= mx; k++) if (!nums.has(k)) numGaps.push(k); if (numGaps.length > nums.size * 0.2) numGaps = null; }
    if (numGaps && numGaps.length) W.push(`Device number${numGaps.length > 1 ? "s" : ""} ${fmtList(numGaps)} ${numGaps.length > 1 ? "are" : "is"} not on the risers${table.length ? " or the schedule" : ""}.`);
    if (opt.planInfo && opt.planInfo.note) W.push(opt.planInfo.note);
    if (!out.length) { W.length = 0; W.push("No nLight wiring-diagram one-lines were found in this PDF."); callouts.length = 0; missing.length = 0; }
    return { callouts, missing, oneLines: zones.filter(z => !z.riser && z.callout).length, zonesRead: out.length, devicesRead: devs.length, numbered: devs.filter(d => d.n).length,
      fromTable: devs.filter(d => d.fromTable).length, tableOnly: devs.filter(d => d.tableOnly).length, scheduleRows: table.filter(r => !isNetRow(r)).length,
      ...(numGaps && numGaps.length ? { numberGaps: numGaps } : {}), reassigned: notes.moved || 0, warnings: W };
  }
  const zname = z => z.bridge ? `${z.bridge} Port ${z.port}${z.room ? " - " + z.room : ""}` : (z.room || z.floor || "one-line") + (z.callout ? ` (callout ${z.callout})` : "");
  function fmtList(a) { // [3,4,5,9] -> "#3-#5, #9"
    const r = []; for (let k = 0; k < a.length; k++) { let e = k; while (e + 1 < a.length && a[e + 1] === a[e] + 1) e++; r.push(e > k + 1 ? `#${a[k]}-#${a[e]}` : e === k + 1 ? `#${a[k]}, #${a[e]}` : `#${a[k]}`); k = e; }
    return r.length > 12 ? r.slice(0, 12).join(", ") + ` and ${r.length - 12} more` : r.join(", ");
  }

  // ----- floor-plan device numbers (risers drawn without device numbers) -----
  // On the plan pages every device symbol has its number under it ("nCP 9" / "#171") and the CAT5e runs are drawn as curves
  // from symbol centre to symbol centre, starting at an arrow labelled "To B15 P4 on Backbone". Following the drawn cables from
  // that arrow gives the devices of that bridge port. They are paired with the riser's devices of the same port only when the
  // counts and device kinds agree. A device is fromPlan when it is the only one of its kind on the port (or one symbol drawn
  // "x5"), or when all devices of its kind are written exactly alike on the riser (planSet: the numbers are exact as a set).
  // Otherwise the number stays blank: planGuess + planOptions (+ planLikely when the switch-leg words point to one symbol).
  // Nothing is filled when the plan and the riser disagree. Tested on 16 numbered diagrams with the numbers hidden: 0 wrong.
  const TO_BB = /\bTo\s+(.+?)\s+(?:\(#(\d+)\)\s+)?P(?:ort)?\s*(\d+)\s+on\s+Backbone\b/ig;
  const TO_DEV = /\bTo\s+(\S.*?)\s*\(#(\d+)\)\s+on\s+(?!Backbone)/ig;
  const bkey = s => { const m = norm(s).replace(/^(NBRG8?|BRIDGE|BRG|BR)(?=\w)/, "B").replace(/^B(?=HUB)/, ""); return m.replace(/^B0+(?=\d)/, "B"); };
  function fam(s, fx) { // coarse device kind, the same words for riser models and plan symbol text
    const t = " " + String(s || "").toUpperCase().replace(/\$/g, "WS") + " ";
    if (fx) return "FX";
    if (/\b(N?WSXA?|WSX)\b|\bNWSX|\bRWSX|\bWSXA\b/.test(t)) return "WS";
    if (/\bN?POD|\bRPOD|\bPOD\b|\bN?TCH\b/.test(t)) return "POD"; // nPOD TCH touch screen: "nTCH" on plans
    if (/\bN?CM\b|\bNCM|\bN?CP\b|\bCMR\b|\bRCM|\bNCMR|\bOS\d/.test(t)) return "OS";
    if (/\bN?IO\b|\bNIO/.test(t)) return "IO";
    if (/\bARP\b|\bNLTAIR|\bPANEL\b/.test(t)) return "ARP";
    if (/\bN?PS\s?\d|\bNPS\b/.test(t)) return "PS";
    if (/\bN?P(P|D|PL)\b|\bNPP|\bPP\s?(SH\s?)?\d|\bRPP|\bPCD\b|\bNP\s+PL|\bNPD\b|\bNSP/.test(t)) return "PP";
    return "?";
  }
  function planPaths(ol, OPS, V) { // stroked open paths of a page: [{c: colour+width, a: [x,y], b: [x,y]}] in viewport units
    const mul = (m, n) => [m[0] * n[0] + m[2] * n[1], m[1] * n[0] + m[3] * n[1], m[0] * n[2] + m[2] * n[3], m[1] * n[2] + m[3] * n[3], m[0] * n[4] + m[2] * n[5] + m[4], m[1] * n[4] + m[3] * n[5] + m[5]];
    let ctm = V.slice(), color = "0,0,0", lw = 1; const st = [], out = []; let pend = [];
    for (let i = 0; i < ol.fnArray.length; i++) {
      const fn = ol.fnArray[i], a = ol.argsArray[i];
      if (fn === OPS.save || fn === OPS.paintFormXObjectBegin) { st.push([ctm, color, lw]); if (fn === OPS.paintFormXObjectBegin && a && a[0]) ctm = mul(ctm, a[0]); }
      else if (fn === OPS.restore || fn === OPS.paintFormXObjectEnd) { const s = st.pop(); if (s) [ctm, color, lw] = s; }
      else if (fn === OPS.transform) ctm = mul(ctm, a);
      else if (fn === OPS.setStrokeRGBColor) color = typeof a[0] === "string" ? a[0] : Array.from(a).slice(0, 3).join(",");
      else if (fn === OPS.setLineWidth) lw = a[0];
      else if (fn === OPS.constructPath) {
        const ops = a[0], args = a[1]; let k = 0, cur = null;
        const T = (x, y) => [ctm[0] * x + ctm[2] * y + ctm[4], ctm[1] * x + ctm[3] * y + ctm[5]];
        for (const op of ops) {
          if (op === OPS.moveTo) { cur = { a: T(args[k], args[k + 1]), b: null, n: 0 }; k += 2; pend.push(cur); }
          else if (op === OPS.lineTo) { if (cur) { cur.b = T(args[k], args[k + 1]); cur.n++; } k += 2; }
          else if (op === OPS.curveTo) { if (cur) { cur.b = T(args[k + 4], args[k + 5]); cur.n++; } k += 6; }
          else if (op === OPS.curveTo2 || op === OPS.curveTo3) { if (cur) { cur.b = T(args[k + 2], args[k + 3]); cur.n++; } k += 4; }
          else if (op === OPS.closePath) { if (cur) cur.closed = true; }
          else if (op === OPS.rectangle) { k += 4; cur = null; }
        }
      }
      else if (fn === OPS.stroke || fn === OPS.closeStroke) { for (const s of pend) if (s.b && !s.closed && fn === OPS.stroke) { s.c = color + "/" + R(lw * Math.hypot(ctm[0], ctm[1])); out.push(s); } pend = []; }
      else if (fn === OPS.fill || fn === OPS.eoFill || fn === OPS.endPath || fn === OPS.fillStroke || fn === OPS.eoFillStroke || fn === OPS.closeFillStroke || fn === OPS.closeEOFillStroke) pend = [];
    }
    return out;
  }
  // one plan page -> symbols (#n), backbone arrows, device-continuation arrows, cable edges
  function planPage(p, items, paths) {
    const its = items.filter(it => it.b && it.s.trim());
    const syms = [], tos = [];
    // the symbol text ("nCP" / "9", switch legs, fixture tags) above each "#n": every text item goes to the one number under it
    const labs = its.filter(L => /^#\d{1,4}$/.test(L.s.trim())), mine = new Map(labs.map(L => [L, []]));
    for (const i of its) {
      if (/^#/.test(i.s.trim())) continue;
      const ix = (i.b[0] + i.b[2]) / 2; let best = null, bd = 1e9;
      for (const L of labs) { const f = L.fs || 6, cx = (L.b[0] + L.b[2]) / 2; if (Math.abs(ix - cx) >= 2.5 * f || i.b[3] > L.b[1] + 0.5 || i.b[3] <= L.b[1] - 5 * f) continue;
        const d = Math.hypot(ix - cx, i.b[3] - L.b[1]); if (d < bd) { bd = d; best = L; } }
      if (best) mine.get(best).push(i);
    }
    for (const L of labs) {
      const m = L.s.trim().match(/^#(\d{1,4})$/);
      const cx = (L.b[0] + L.b[2]) / 2, f = L.fs || 6;
      const ab = mine.get(L);
      let bx = null; for (const i of ab) bx = union(bx, i.b);
      const c = bx ? [(bx[0] + bx[2]) / 2, (bx[1] + bx[3]) / 2] : [cx, L.b[1] - 1.2 * f];
      const r = Math.max(2.5 * f, bx ? Math.hypot(bx[2] - bx[0], bx[3] - bx[1]) / 2 + f : 0);
      syms.push({ n: m[1], c, r, f, text: ab.sort((x, y) => x.b[1] - y.b[1]).map(i => i.s.trim()).join(" "), box: union(bx || [c[0] - f, c[1] - f, c[0] + f, c[1] + f], L.b).map(R) });
    }
    for (const L of its) {
      const s = L.s; let m; const found = [];
      TO_BB.lastIndex = 0; while ((m = TO_BB.exec(s))) found.push({ k: "bb", bridge: m[1].trim(), bn: m[2] || "", port: m[3], at: m.index, len: m[0].length });
      TO_DEV.lastIndex = 0; while ((m = TO_DEV.exec(s))) if (!found.some(x => x.at === m.index)) found.push({ k: "dev", n: m[2], at: m.index, len: m[0].length });
      for (const x of found) { const w = L.b[2] - L.b[0], a0 = L.b[0] + w * x.at / s.length, a1 = L.b[0] + w * (x.at + x.len) / s.length; tos.push({ ...x, p, box: [a0, L.b[1], a1, L.b[3]], f: L.fs || 6 }); }
    }
    if (!syms.length || !tos.length) return null;
    const snap = e => {
      let best = null, bd = 1e9;
      for (const S of syms) { const d = Math.hypot(S.c[0] - e[0], S.c[1] - e[1]); if (d <= S.r && d < bd) { bd = d; best = { k: "n", id: "n:" + S.n }; } }
      for (const T of tos) { const dx = Math.max(T.box[0] - e[0], 0, e[0] - T.box[2]), dy = Math.max(T.box[1] - e[1], 0, e[1] - T.box[3]), d = Math.hypot(dx, dy); if (d <= 2 * T.f && d < bd) { bd = d; best = T.k === "bb" ? { k: "bb", id: "bb:" + p + ":" + tos.indexOf(T), T } : { k: "n", id: "n:" + T.n }; } }
      return best;
    };
    // the cable colour(s): the stroke colour/width whose paths mostly run between symbols and arrows
    const byC = new Map(); for (const P of paths) { if (!byC.has(P.c)) byC.set(P.c, []); byC.get(P.c).push(P); }
    const edges = [];
    for (const [, Ps] of byC) {
      if (Ps.length > 5000) continue;
      const sn = Ps.map(P => [snap(P.a), snap(P.b)]), both = sn.filter(([x, y]) => x && y && x.id !== y.id).length;
      if (both < 2 || both < 0.5 * Ps.length) continue;
      sn.forEach(([x, y]) => { if (x && y && x.id !== y.id) edges.push([x.id, y.id]); });
    }
    return { p, syms, tos, edges };
  }
  async function readPlan(doc, pdfjs, planPages, pageItems, tick) {
    const OPS = pdfjs.OPS, res = [];
    if (!OPS) return res;
    for (const p of planPages) {
      if (tick) { tick(); await new Promise(r => setTimeout(r, 0)); }
      try {
        const pg = await doc.getPage(p), vp = pg.getViewport({ scale: 1 }), ol = await pg.getOperatorList();
        const r = planPage(p, pageItems.get(p) || [], planPaths(ol, OPS, vp.transform));
        if (r) res.push(r);
        if (pg.cleanup) try { pg.cleanup(); } catch (e) {}
      } catch (e) {}
    }
    return res;
  }
  function applyPlan(out, plan, warn, opt) {
    const adj = new Map(), symOf = new Map(), bbs = [];
    const link = (a, b) => { if (!adj.has(a)) adj.set(a, new Set()); if (!adj.has(b)) adj.set(b, new Set()); adj.get(a).add(b); adj.get(b).add(a); };
    for (const P of plan) { for (const S of P.syms) if (!symOf.has("n:" + S.n)) symOf.set("n:" + S.n, { ...S, p: P.p }); P.tos.forEach((T, k) => { if (T.k === "bb") bbs.push({ id: "bb:" + P.p + ":" + k, T }); }); for (const [a, b] of P.edges) link(a, b); }
    const info = { arrows: bbs.length, cables: plan.reduce((a, P) => a + P.edges.length, 0), symbols: symOf.size, ports: 0, filled: 0, guessed: 0, skipped: [] };
    // devices on each backbone arrow's cable
    const runs = [];
    for (const B of bbs) {
      if (!adj.has(B.id)) continue;
      const seen = new Set([B.id]), order = [], q = [B.id];
      while (q.length) { const x = q.shift(); for (const y of adj.get(x) || []) { if (seen.has(y) || y.startsWith("bb:")) continue; seen.add(y); order.push(y); q.push(y); } }
      runs.push({ B, order });
    }
    const owner = new Map(); for (const r of runs) for (const n of r.order) owner.set(n, (owner.get(n) || []).concat(r));
    const zonesBy = new Map(); for (const z of out) if (z.bridge && z.port) { const k = bkey(z.bridge) + ":" + z.port; zonesBy.set(k, (zonesBy.get(k) || []).concat(z)); }
    const byPort = new Map(); for (const r of runs) { const k = bkey(r.B.T.bridge) + ":" + r.B.T.port; byPort.set(k, (byPort.get(k) || []).concat(r)); }
    for (const [k, rs] of byPort) {
      const zs = zonesBy.get(k); if (!zs || zs.length !== 1) continue;
      const z = zs[0], used = new Set(z.devices.map(d => String(d.n)).filter(Boolean));
      const R0 = z.devices.filter(d => !d.n && !d.tableOnly && !d.air); if (!R0.length) continue;
      info.ports++;
      const nodes = [...new Set(rs.flatMap(r => r.order))].filter(n => symOf.has(n) && !used.has(n.slice(2)));
      if (nodes.some(n => owner.get(n).some(r => !rs.includes(r)))) { info.skipped.push(`${z.bridge} Port ${z.port}: the plan cable runs into another port's cable`); continue; }
      // a fixture is either an "x5" group or one fixture written by its type tag ("2VTL4 EZB N100 / A2", "FIXTURE L01 / L01"):
      // a tagged riser device that is no known control device is taken as a fixture of that tag
      const fxLike = d => d.fixture || (!!norm(d.tag || "") && fam(d.model + " " + d.tag) === "?");
      const fxTags = new Set(z.devices.filter(fxLike).map(d => norm(d.tag)).filter(Boolean));
      // "L04" and "L04(EM)" are one kind here: plans and risers were seen to disagree on which fixtures are the emergency ones
      const fxK = t => "FX:" + (t.length > 3 ? t.replace(/EM$/, "") : t);
      const P = nodes.map(n => { const S = symOf.get(n), tk = S.text.split(/\s+/).map(norm), fx = fam(S.text) === "?" && tk.find(t => fxTags.has(t)); return { n: n.slice(2), S, f: fx ? fxK(fx) : fam(S.text) }; });
      if (P.length !== R0.length) { info.skipped.push(`${z.bridge} Port ${z.port}: the floor plan shows ${P.length} device${P.length === 1 ? "" : "s"} on this cable, the riser ${R0.length}`); continue; }
      const cnt = a => a.reduce((m, x) => (m[x] = (m[x] || 0) + 1, m), {});
      const kindR = d => fxLike(d) ? fxK(norm(d.tag)) : fam(d.model + " " + d.tag);
      const fr = cnt(R0.map(kindR)), fp = cnt(P.map(x => x.f));
      // one device on the port and one symbol on its cable: the same device, even when one side's kind is not known
      // (a panel written "HLK SM / PL1" on the riser, "ARP" on the plan)
      if (P.length === 1 && (kindR(R0[0]) === "?" || P[0].f === "?")) { const d = R0[0], x = P[0]; d.n = x.n; d.planPage = x.S.p; d.planBox = x.S.box; d.fromPlan = true; info.filled++; continue; }
      if (JSON.stringify(Object.entries(fr).sort()) !== JSON.stringify(Object.entries(fp).sort())) { info.skipped.push(`${z.bridge} Port ${z.port}: the device kinds on the plan and the riser do not match`); continue; }
      // Pair kind by kind. Riser devices drawn as one symbol ("x5" fixtures) are one unit: their numbers are a set.
      // One unit of a kind: it gets that kind's numbers. Several units of a kind: only the words written next to the symbols
      // (switch legs "L02, A", fixture tags) can tell them apart; when they do not, the numbers are left blank and the
      // device lists the possible numbers (planGuess + planOptions). Drawing order is NOT used: tested, it is not reliable.
      const GEN = /^(N?CP|N?CM|CMR|N?POD|N?PD|NPP|PP|PL|ADX|PDX|A\dPD|N?WSXA?|WSXA|NWSXA|XA|ER|PCD|SH|TCH|AKEY|KEY|N?PS|N?IO|PC|ARP|KIT|EM|EFP|D|DX|LV|RJB|NP|\d{1,2}|NORMAL|SENSE)$/;
      const toks = s => String(s || "").toUpperCase().replace(/\$/g, "WS").split(/[^A-Z0-9]+/).filter(t => t && !GEN.test(t));
      for (const f of Object.keys(fr)) {
        const Rf = R0.filter(d => kindR(d) === f), Pf = P.filter(x => x.f === f);
        const units = []; for (const d of Rf) { const k = d.box ? d.box.join() : "u" + units.length; let u = units.find(u => u.k === k); if (!u) units.push(u = { k, ds: [], t: new Set() }); u.ds.push(d); toks(d.sl).concat(fxLike(d) ? toks(d.tag) : []).forEach(t => u.t.add(t)); }
        let plan = null;
        if (units.length === 1) plan = [[units[0], Pf]];
        else {
          const got = new Map(units.map(u => [u, []])); let ok = true;
          const ptk = new Map(Pf.map(x => [x, new Set(toks(x.S.text))]));
          for (const x of Pf) {
            const pt = [...ptk.get(x)], sc = units.map(u => pt.filter(t => u.t.has(t)).length), best = Math.max(...sc);
            const at = sc.map((s, i) => s === best ? i : -1).filter(i => i >= 0);
            // proof: a word (2+ characters) written by this symbol only and on this riser device only
            if (best < 1 || at.length !== 1 || !pt.some(t => t.length > 1 && units[at[0]].t.has(t) && units.filter(u => u.t.has(t)).length === 1 && Pf.filter(y => ptk.get(y).has(t)).length === 1)) { ok = false; break; }
            got.get(units[at[0]]).push(x);
          }
          if (ok && units.every(u => got.get(u).length === u.ds.length)) plan = units.map(u => [u, got.get(u)]);
        }
        const opts = Pf.map(x => x.n).sort((a, b) => a - b);
        // several devices of this kind, but all written exactly alike on the riser (same model, tag, switch leg, room): the rows
        // are interchangeable, so the set of numbers is exact even though which symbol is which is not known (planSet)
        const sig = d => [d.model, d.tag, d.sl, d.room, d.fixture].map(v => norm(v || "")).join("|");
        const same = units.length > 1 && Rf.every(d => sig(d) === sig(Rf[0]));
        if (same) { const xs = Pf.slice().sort((a, b) => a.n - b.n); Rf.forEach((d, i) => { const x = xs[i]; d.n = x.n; d.planPage = x.S.p; d.planBox = x.S.box; d.fromPlan = true; d.planSet = true; d.planOptions = opts; info.filled++; }); }
        else if (plan && units.length === 1) for (const [u, xs] of plan) u.ds.forEach((d, i) => { const x = xs[i]; d.n = x.n; d.planPage = x.S.p; d.planBox = x.S.box; d.fromPlan = true; info.filled++; });
        // told apart only by the switch-leg / fixture words: the plan and the riser can disagree there (tested: a few designers'
        // drawings do), so it stays a guess: number blank, the likely one in planLikely
        else for (const d of Rf) { d.planGuess = true; d.planOptions = opts; if (plan) { const pr = plan.find(([u]) => u.ds.includes(d)), x = pr[1][pr[0].ds.indexOf(d)]; d.planLikely = x.n; d.planPage = x.S.p; d.planBox = x.S.box; } info.guessed++; }
      }
    }
    out.plan = info;
    if (info.filled) warn.push(`${info.filled} device number${info.filled > 1 ? "s" : ""} came from the floor plans (the riser has none): found by following the drawn cable from each "To B.. P.. on Backbone" arrow.`);
    if (info.guessed) warn.push(`${info.guessed} device${info.guessed > 1 ? "s" : ""} on ports paired with the floor plan could not be told apart for sure from same-kind devices on that port; ${info.guessed > 1 ? "their numbers are" : "its number is"} left blank (planOptions lists the possible numbers, planLikely the plan's best match - a guess).`);
    for (const s of info.skipped.slice(0, 20)) warn.push(s + " - numbers left blank.");
    if (info.skipped.length > 20) warn.push(`${info.skipped.length - 20} more ports could not be paired with the floor plan.`);
  }

  // ----- PDF -----
  async function readPage(pg) {
    const vp = pg.getViewport({ scale: 1 }), V = vp.transform, tc = await pg.getTextContent();
    const ap = (x, y) => [V[0] * x + V[2] * y + V[4], V[1] * x + V[3] * y + V[5]];
    const items = [];
    for (const it of tc.items) {
      const s = it.str || "", T = it.transform || [1, 0, 0, 1, 0, 0];
      const f0 = Math.hypot(T[2], T[3]) || 1, hx = Math.hypot(T[0], T[1]) || 1, ux = T[0] / hx, uy = T[1] / hx, vx = T[2] / f0, vy = T[3] / f0, w = it.width || 0, h = it.height || f0;
      let b = null, a = 0;
      if (s.trim()) {
        const c = [ap(T[4], T[5]), ap(T[4] + ux * w, T[5] + uy * w), ap(T[4] + vx * h, T[5] + vy * h), ap(T[4] + ux * w + vx * h, T[5] + uy * w + vy * h)];
        b = [Math.min(...c.map(q => q[0])), Math.min(...c.map(q => q[1])), Math.max(...c.map(q => q[0])), Math.max(...c.map(q => q[1]))].map(R);
        const o = ap(T[4], T[5]), d = ap(T[4] + ux, T[5] + uy); a = Math.round(Math.atan2(d[1] - o[1], d[0] - o[0]) * 180 / Math.PI);
      }
      items.push({ s, b, fs: R(f0), a, eol: !!it.hasEOL });
    }
    return { w: vp.width, h: vp.height, items };
  }
  // opts (optional): { plan: "auto" (default: read the floor plans only when the risers have no device numbers) | "always" | "off" }
  async function fromPdf(pdfjs, data, onProgress, opts) { // onProgress(page, pages) lets the page show how far along it is
    opts = opts || {};
    const doc = await pdfjs.getDocument({ data: data.slice() }).promise;
    const lines = [], pages = [], planItems = new Map();
    let out;
    try {
      for (let p = 1; p <= doc.numPages; p++) {
        if (onProgress) { try { onProgress(p, doc.numPages); } catch (e) {} if (p % 5 === 1) await new Promise(r => setTimeout(r, 0)); } // let the screen repaint
        const pg = await doc.getPage(p), P = await readPage(pg);
        pages.push({ p, w: P.w, h: P.h });
        let cur = [];
        for (const it of P.items) { cur.push(it); if (it.eol) { lines.push(mkLine(p, cur)); cur = []; } }
        if (cur.length) lines.push(mkLine(p, cur));
        // a floor plan page: "To B2 P4 on Backbone" arrows and "#n" device numbers (keep its text for the plan pairing)
        if (opts.plan !== "off" && P.items.some(it => /\bTo\s.+\sP(ort)?\s*\d+\s+on\s+Backbone\b/i.test(it.s)) && P.items.filter(it => /^#\d+$/.test(it.s.trim())).length >= 3) planItems.set(p, P.items);
        if (pg.cleanup) try { pg.cleanup(); } catch (e) {}
      }
      out = parseLines(lines, { pages, blankRiser: opts.blankRiser });
      // risers with no device numbers (and no schedule to fill them): try the floor plans
      const need = out.some(z => z.bridge && z.devices.some(d => !d.n && !d.air));
      if (planItems.size && (opts.plan === "always" || (need && opts.plan !== "off"))) {
        let k = 0;
        const plan = await readPlan(doc, pdfjs, [...planItems.keys()], planItems, () => { if (onProgress) try { onProgress(doc.numPages, doc.numPages, ++k, planItems.size); } catch (e) {} });
        if (plan.length) out = parseLines(lines, { pages, plan, blankRiser: opts.blankRiser });
      }
    } finally { try { Promise.resolve(doc.destroy()).catch(() => {}); } catch (e) {} } // free the worker's copy of the PDF (wiring diagrams can be 15+ MB)
    out.pages = pages.map(p => ({ w: R(p.w), h: R(p.h) })); // page sizes (viewport units, scale 1): out.pages[page - 1]
    return out;
  }
  // One plain summary of out.check for the import screens (the same words in every tool):
  // { head: "Read 154 one-lines and 491 devices (...)", warnings: [...] }, and reportHtml() for a small block under the file name.
  function report(z) {
    const c = z && z.check; if (!c) return null;
    const devs = z.flatMap(q => q.devices || []), plan = devs.filter(d => d.fromPlan && d.n).length, guess = devs.filter(d => d.planGuess && !d.n).length;
    const extra = [c.numbered ? `${c.numbered} with a device number` : "no device numbers on the drawing", plan ? `${plan} of those from the floor plans` : "", guess ? `${guess} left blank where the floor plan was not certain` : ""].filter(Boolean).join(", ");
    return { head: `Read ${c.zonesRead} one-line${c.zonesRead === 1 ? "" : "s"} and ${c.devicesRead} device${c.devicesRead === 1 ? "" : "s"} (${extra}).`, warnings: c.warnings || [] };
  }
  function reportHtml(z) {
    const r = report(z); if (!r) return "";
    const e = s => String(s).replace(/[&<>"]/g, ch => ({ "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;" }[ch]));
    return `<div class="small tk-wdcheck">${e(r.head)}</div>` + (r.warnings.length
      ? `<details class="tk-wdwarn" style="margin-top:4px"><summary style="cursor:pointer;color:var(--t-warn,#8a5d00);font-weight:600" title="What the reader found odd on this drawing. Check these on the PDF.">${r.warnings.length} thing${r.warnings.length > 1 ? "s" : ""} to check on this drawing</summary><ul style="margin:4px 0 0 18px;padding:0">${r.warnings.map(w => `<li class="small">${e(w)}</li>`).join("")}</ul></details>`
      : `<div class="small" style="color:var(--t-good,#237a4b)">Nothing odd found reading it: every numbered one-line is there.</div>`);
  }
  return { parseLines, fromPdf, report, reportHtml };
})();
if (typeof module !== "undefined") module.exports = Riser;
