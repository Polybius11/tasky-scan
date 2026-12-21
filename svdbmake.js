/* TaskySvdb: makes a SensorView database file (.svdb) from what an Eclypse serves without signing in
   (/ngw/devices.xml, labels.json, network_topology.txt, and when SensorView has written them profiles.xml,
   control_channels.xml, super_channels.xml). No dependencies; works in a browser (Tasky Scan) and in node (tests).

   How: tools/svdbtpl.js holds an EMPTY SensorView database (sensor.mdb, Jet 4) with room set aside in the tables
   Tasky fills. It has no indexes or relationships, no users and no private settings. makeMdb() writes rows into
   the set-aside pages; pack7z() wraps sensor.mdb in a 7-Zip archive (Deflate) the way SensorView expects.
   SensorView's restore copies only the data tables (devices, gateways, zones, ...), never its logins or settings. */
(function (root) {
  "use strict";
  const PS = 4096, LVAL = 0x4C41564C;
  const FILL = ["Devices", "Gateways", "Zones", "ZoneDevices", "ZoneChannels", "Buttons", "PhysicalButtons", "Profiles", "GatewayProfiles", "ProfileSchedules", "ProfileCommands", "GlobalChannels", "SuperChannels"];

  /* ---------- little helpers ---------- */
  const u16 = (b, o) => b[o] | b[o + 1] << 8;
  const u32 = (b, o) => (b[o] | b[o + 1] << 8 | b[o + 2] << 16) + b[o + 3] * 16777216;
  const w16 = (b, o, v) => { b[o] = v & 255; b[o + 1] = v >> 8 & 255; };
  const w32 = (b, o, v) => { b[o] = v & 255; b[o + 1] = v >>> 8 & 255; b[o + 2] = v >>> 16 & 255; b[o + 3] = v >>> 24 & 255; };
  const utf16 = s => { const o = new Uint8Array(s.length * 2); for (let i = 0; i < s.length; i++) w16(o, i * 2, s.charCodeAt(i)); return o; };
  const fromUtf16 = (b, o, n) => { let s = ""; for (let i = 0; i < n; i += 2) s += String.fromCharCode(u16(b, o + i)); return s; };
  function oleDate(d) { // local time -> days since 1899-12-30
    return Date.UTC(d.getFullYear(), d.getMonth(), d.getDate(), d.getHours(), d.getMinutes(), d.getSeconds()) / 864e5 + 25569;
  }

  /* ---------- reading the template ---------- */
  function rows(b, pg) { const p = pg * PS, n = u16(b, p + 12), out = []; let end = PS;
    for (let i = 0; i < n; i++) { const raw = u16(b, p + 14 + 2 * i), st = raw & 0x1fff; out.push({ st, end, del: !!(raw & 0x4000), ovf: !!(raw & 0x8000) }); end = st; }
    return out; }
  function tdef(b, page) {
    let buf = b.subarray(page * PS, page * PS + PS), nx = u32(buf, 4);
    while (nx) { const c = b.subarray(nx * PS, nx * PS + PS), m = new Uint8Array(buf.length + PS - 8); m.set(buf); m.set(c.subarray(8), buf.length); buf = m; nx = u32(c, 4); }
    const t = { page, numCols: u16(buf, 45), numVar: u16(buf, 43), numRealIdx: u32(buf, 51), cols: [] };
    let o = 63 + 12 * t.numRealIdx;
    for (let i = 0; i < t.numCols; i++, o += 25) t.cols.push({ type: buf[o], num: u16(buf, o + 5), varIdx: u16(buf, o + 7), flags: buf[o + 15], fixOff: u16(buf, o + 21), len: u16(buf, o + 23) });
    for (const c of t.cols) { const l = u16(buf, o); c.name = fromUtf16(buf, o + 2, l); o += 2 + l; }
    t.fixLen = Math.max(0, ...t.cols.filter(c => c.flags & 1 && c.type !== 1).map(c => c.fixOff + c.len));
    return t;
  }
  function catalog(b) { // table name -> tdef, from MSysObjects (its tdef is page 2)
    const sys = tdef(b, 2), names = {};
    const nCol = sys.cols.find(c => c.name === "Name"), iCol = sys.cols.find(c => c.name === "Id"), tCol = sys.cols.find(c => c.name === "Type");
    for (let pg = 1; pg < b.length / PS; pg++) {
      if (b[pg * PS] !== 1 || u32(b, pg * PS + 4) !== 2) continue;
      for (const r of rows(b, pg)) { if (r.del) continue;
        let rp = pg, rr = r;
        // a row flagged 0x8000 is a whole row here (AppData, Channels, HomeScreenSettings: 90-170 bytes); only a 4-byte one is a
        // pointer to the row elsewhere (row number (1) + page (3))
        if (r.ovf && r.end - r.st <= 4) {
          const ptr = u32(b, pg * PS + r.st); rp = ptr >>> 8; rr = (rp > 0 && rp < b.length / PS) ? rows(b, rp)[ptr & 0xff] : null;
          if (!rr || rr.del) continue; }
        const v = readRow(b.subarray(rp * PS + rr.st, rp * PS + rr.end), sys, [nCol, iCol, tCol]);
        if (v.Type === 1 && v.Name && !/^MSys/.test(v.Name)) names[v.Name] = (v.Id & 0xffffff); }
    }
    const out = {}; for (const n in names) out[n] = tdef(b, names[n]);
    return out;
  }
  // Jet 4 "compressed" text (after FF FE): one byte per character, a 00 byte switches to two-byte characters and back
  function unJet(rb, a, z) { let s = "", one = true;
    for (let i = a; i < z;) { if (rb[i] === 0) { one = !one; i++; continue; }
      if (one) { s += String.fromCharCode(rb[i]); i++; } else { if (i + 1 >= z) break; s += String.fromCharCode(rb[i] | rb[i + 1] << 8); i += 2; } }
    return s; }
  function readRow(rb, t, want) { // small reader for fixed ints and plain text (enough for MSysObjects + self-checks)
    const nc = u16(rb, 0), bm = (nc + 7) >> 3, end = rb.length - 1, nvar = u16(rb, end - bm - 1), out = {};
    const off = i => u16(rb, end - bm - 3 - i * 2);
    for (const c of want || t.cols) {
      const has = c.num < nc && (rb[rb.length - bm + (c.num >> 3)] >> (c.num & 7) & 1);
      if (c.type === 1) { out[c.name] = !!has; continue; }
      if (!has) { out[c.name] = null; continue; }
      if (c.flags & 1) { const o = 2 + c.fixOff; out[c.name] = c.type === 3 ? (u16(rb, o) << 16 >> 16) : c.type === 4 ? (u32(rb, o) | 0) : c.type === 2 ? rb[o] : null; }
      else if (c.varIdx < nvar) { const a = off(c.varIdx), z = off(c.varIdx + 1); out[c.name] = c.type === 10 ? (rb[a] === 0xff && rb[a + 1] === 0xfe ? unJet(rb, a + 2, z) : fromUtf16(rb, a, z - a)) : null; }
    }
    return out;
  }
  const poolPages = (b, tpage) => { const o = []; for (let pg = 1; pg < b.length / PS; pg++) if (b[pg * PS] === 1 && u32(b, pg * PS + 4) === tpage) o.push(pg); return o; };
  const lvalPages = b => { const o = []; for (let pg = 1; pg < b.length / PS; pg++) if (b[pg * PS] === 1 && u32(b, pg * PS + 4) === LVAL) o.push(pg); return o; };
  function emptyPage(b, pg) { b.fill(0, pg * PS + 8, pg * PS + PS); w16(b, pg * PS + 2, PS - 14); }

  /* prepare(): turns a filled template (made on the PC with Jet) into the empty one that ships. */
  function prepare(mdb) {
    const b = new Uint8Array(mdb), cat = catalog(b);
    for (const n of FILL) { const t = cat[n]; if (!t) throw new Error("template has no " + n); for (const pg of poolPages(b, t.page)) emptyPage(b, pg); w32(b, t.page * PS + 16, 0); w32(b, t.page * PS + 20, 0); }
    for (const pg of lvalPages(b)) emptyPage(b, pg);
    return b;
  }

  /* ---------- writing rows ---------- */
  let CUT = []; // names cut by encodeRow while one file is made
  function encodeRow(t, rec, putLval) {
    const nc = t.numCols, bm = (nc + 7) >> 3, mask = new Uint8Array(bm), fixed = new Uint8Array(t.fixLen);
    const vars = []; // by varIdx
    for (const c of t.cols) {
      const v = rec[c.name], set = () => { mask[c.num >> 3] |= 1 << (c.num & 7); };
      if (c.type === 1) { if (v) set(); continue; }
      if (v === null || v === undefined) continue;
      set();
      if (c.type === 15) { // GUID, stored the Microsoft way (first three parts little-endian)
        const h = String(v).replace(/[^0-9a-f]/gi, ""), g = new Uint8Array(16), at = [3, 2, 1, 0, 5, 4, 7, 6, 8, 9, 10, 11, 12, 13, 14, 15];
        if (h.length !== 32) throw new Error(c.name + " is not a GUID: " + v);
        for (let i = 0; i < 16; i++) g[at[i]] = parseInt(h.substr(i * 2, 2), 16);
        if (c.flags & 1) fixed.set(g, c.fixOff); else vars[c.varIdx] = g;
        continue;
      }
      if (c.flags & 1) {
        const o = c.fixOff, dv = new DataView(fixed.buffer);
        if (c.type === 2) fixed[o] = v & 255;
        else if (c.type === 3) dv.setInt16(o, v, true);
        else if (c.type === 4) dv.setInt32(o, v, true);
        else if (c.type === 6) dv.setFloat32(o, v, true);
        else if (c.type === 7) dv.setFloat64(o, v, true);
        else if (c.type === 8) dv.setFloat64(o, v instanceof Date ? oleDate(v) : v, true);
        else throw new Error("unsupported fixed column " + c.name);
      } else {
        // a name longer than SensorView's column (labels 20, names 50): cut to fit, as SensorView would, and listed (make().cut)
        if (c.type === 10) { let s = String(v); const max = c.len / 2; if (s.length > max) { const was = s; s = s.slice(0, max); if (/[\ud800-\udbff]$/.test(s)) s = s.slice(0, -1); CUT.push({ col: c.name, from: was, to: s }); } vars[c.varIdx] = utf16(s); }
        // memo: an empty one is "inline, length 0" (flag 0x80, as SensorView writes it); an all-zero header points Jet at page 0,
        // which reads fine but makes any change to the row fail (SensorView's import updates AppData: "Failed to migrate AppData", Dec 19 2026)
        else if (c.type === 12) { const d = utf16(String(v)), h = new Uint8Array(12); if (d.length) { const ptr = putLval(d); w32(h, 0, d.length); h[3] = ptr.single ? 0x40 : 0; w32(h, 4, ptr.ptr); } else h[3] = 0x80; vars[c.varIdx] = h; }
        else throw new Error("unsupported column " + c.name);
      }
    }
    const nvar = t.numVar; let len = 2 + fixed.length; const offs = [];
    for (let i = 0; i < nvar; i++) { offs.push(len); len += vars[i] ? vars[i].length : 0; }
    offs.push(len); // end of data
    const total = len + 2 * (nvar + 1) + 2 + bm, r = new Uint8Array(total);
    w16(r, 0, nc); r.set(fixed, 2);
    for (let i = 0; i < nvar; i++) if (vars[i]) r.set(vars[i], offs[i]);
    const end = total - 1;
    for (let i = 0; i <= nvar; i++) w16(r, end - bm - 3 - i * 2, offs[i]);
    w16(r, end - bm - 1, nvar); r.set(mask, total - bm);
    return r;
  }
  function pager(b, pages, what) { // packs rows into pages; returns pointer (page<<8 | row)
    let k = 0;
    return function put(row, needEmpty) {
      for (;;) {
        if (k >= pages.length) throw new Error("FULL:" + what);
        const p = pages[k] * PS, n = u16(b, p + 12), free = u16(b, p + 2);
        if (needEmpty && n) { k++; continue; }
        if (n < 255 && row.length + 2 <= free) {
          const end = n ? (u16(b, p + 14 + 2 * (n - 1)) & 0x1fff) : PS, st = end - row.length;
          b.set(row, p + st); w16(b, p + 14 + 2 * n, st); w16(b, p + 12, n + 1); w16(b, p + 2, free - row.length - 2);
          return pages[k] * 256 + n;
        }
        k++;
      }
    };
  }
  function makeMdb(tpl, tables) {
    const b = new Uint8Array(tpl), cat = catalog(b), lv = lvalPages(b);
    const lvSmall = pager(b, lv, "long values"), CHUNK = PS - 14 - 2 - 4 - 4; // one chain row per page
    const lvTake = lv.slice(); // chains take whole empty pages from the end
    function putLval(d) {
      if (d.length <= PS - 14 - 2 - 64) return { single: true, ptr: lvSmall(d) };
      const parts = []; for (let i = 0; i < d.length; i += CHUNK) parts.push(d.subarray(i, i + CHUNK));
      let next = 0;
      for (let i = parts.length - 1; i >= 0; i--) {
        let pg; do { pg = lvTake.pop(); if (pg === undefined) throw new Error("FULL:long values"); } while (u16(b, pg * PS + 12));
        const row = new Uint8Array(parts[i].length + 4); w32(row, 0, next); row.set(parts[i], 4);
        next = pager(b, [pg], "long values")(row, true);
      }
      return { single: false, ptr: next };
    }
    // tables the shipped template keeps filled (AppData): emptied here first, then written like the others
    const more = Object.keys(tables).filter(n => !FILL.includes(n) && cat[n] && Array.isArray(tables[n]));
    for (const n of more) { for (const pg of poolPages(b, cat[n].page)) emptyPage(b, pg); w32(b, cat[n].page * PS + 16, 0); }
    for (const n of FILL.concat(more)) {
      const t = cat[n], list = tables[n] || [], put = pager(b, poolPages(b, t.page), n);
      for (const rec of list) put(encodeRow(t, rec, putLval));
      w32(b, t.page * PS + 16, list.length);
      const auto = t.cols.find(c => c.flags & 4);
      if (auto) w32(b, t.page * PS + 20, list.reduce((m, r) => Math.max(m, r[auto.name] || 0), 0));
    }
    return b;
  }

  /* ---------- 7-Zip container (one file, Deflate) ---------- */
  const CRC = (() => { const t = new Uint32Array(256); for (let n = 0; n < 256; n++) { let c = n; for (let k = 0; k < 8; k++) c = c & 1 ? 0xedb88320 ^ (c >>> 1) : c >>> 1; t[n] = c >>> 0; } return t; })();
  function crc32(b) { let c = 0xffffffff; for (let i = 0; i < b.length; i++) c = CRC[(c ^ b[i]) & 255] ^ (c >>> 8); return (c ^ 0xffffffff) >>> 0; }
  function num7(v) { // 7z NUMBER
    for (let i = 0; i < 8; i++) if (v < Math.pow(2, 7 * (i + 1))) {
      const out = [0], lo = v % Math.pow(2, 8 * i), hi = Math.floor(v / Math.pow(2, 8 * i));
      out[0] = (0xff00 >> i) & 0xff | hi; let x = lo; for (let k = 0; k < i; k++) { out.push(x % 256); x = Math.floor(x / 256); }
      return out;
    }
    const out = [0xff]; let x = v; for (let k = 0; k < 8; k++) { out.push(x % 256); x = Math.floor(x / 256); } return out;
  }
  async function deflateRaw(data) {
    if (typeof CompressionStream !== "undefined") {
      const s = new Blob([data]).stream().pipeThrough(new CompressionStream("deflate-raw"));
      return new Uint8Array(await new Response(s).arrayBuffer());
    }
    return new Uint8Array(require("zlib").deflateRawSync(data, { level: 9 }));
  }
  async function pack7z(name, data, when) {
    const packed = await deflateRaw(data), d = when || new Date();
    const ft = (d.getTime() + 11644473600000) * 10000; // FILETIME (100 ns since 1601)
    const fileTime = []; let x = ft; for (let k = 0; k < 8; k++) { fileTime.push(x % 256); x = Math.floor(x / 256); }
    const nm = Array.from(utf16(name)).concat([0, 0]), crc = crc32(data), c4 = [crc & 255, crc >>> 8 & 255, crc >>> 16 & 255, crc >>> 24 & 255];
    const h = [].concat(
      [0x01, 0x04, 0x06], num7(0), num7(1), [0x09], num7(packed.length), [0x00],
      [0x07, 0x0b], num7(1), [0x00, 0x01, 0x03, 0x04, 0x01, 0x08], [0x0c], num7(data.length), [0x00],
      [0x08, 0x0a, 0x01], c4, [0x00], [0x00],
      [0x05], num7(1), [0x11], num7(nm.length + 1), [0x00], nm,
      [0x14], num7(fileTime.length + 2), [0x01, 0x00], fileTime,
      [0x15], num7(6), [0x01, 0x00, 0x20, 0x00, 0x00, 0x00], [0x00], [0x00]);
    const head = new Uint8Array(h), sig = new Uint8Array(32);
    sig.set([0x37, 0x7a, 0xbc, 0xaf, 0x27, 0x1c, 0, 4]);
    const hc = crc32(head); let off = packed.length;
    for (let k = 0; k < 8; k++) { sig[12 + k] = off % 256; off = Math.floor(off / 256); }
    let hl = head.length; for (let k = 0; k < 8; k++) { sig[20 + k] = hl % 256; hl = Math.floor(hl / 256); }
    w32(sig, 28, hc); w32(sig, 8, crc32(sig.subarray(12, 32)));
    const out = new Uint8Array(32 + packed.length + head.length); out.set(sig); out.set(packed, 32); out.set(head, 32 + packed.length);
    return out;
  }

  /* ---------- Eclypse files -> SensorView tables ---------- */
  const attr = (s, n) => { const m = new RegExp("\\b" + n + "=\"([^\"]*)\"").exec(s || ""); return m ? m[1] : null; };
  const tag = (s, n) => { const m = new RegExp("<" + n + "\\b([^>]*?)(?:/>|>([\\s\\S]*?)</" + n + ">)").exec(s || ""); return m ? { a: m[1], body: m[2] || "" } : null; };
  const txt = (s, n) => { const t = tag(s, n); return t ? t.body.trim() : null; };
  const unx = s => s == null ? s : s.replace(/&lt;/g, "<").replace(/&gt;/g, ">").replace(/&quot;/g, "\"").replace(/&apos;/g, "'").replace(/&amp;/g, "&");
  const COMP = { 0x0A: "AirRev3Loader", 0x0B: "AirRev3Application", 0x0C: "BluetoothRev3Loader", 0x0D: "BluetoothRev3Application", 0x10: "STM32H7Application", 0x11: "STM32H7Bootloader" };
  function parseXml(xml) {
    const g = tag(xml, "Gateway"); if (!g) throw new Error("no Gateway in devices.xml");
    const gw = { id: attr(g.a, "ID"), model: attr(g.a, "Model"), date: attr(g.a, "DateCode"), mac: attr(g.a, "MacAddress"), label: unx(txt(g.body, "Label")) || "" };
    const f = tag(g.body, "Firmware"); gw.app = attr(f && f.a, "App"); gw.kernel = attr(f && f.a, "Kernel");
    gw.caps = txt(g.body, "Capabilities") || "";
    const l = tag(g.body, "Location"); gw.lat = parseFloat(attr(l && l.a, "LatitudeNorth")); gw.lon = parseFloat(attr(l && l.a, "LongitudeEast")); gw.tz = attr(l && l.a, "TimeZone") || "";
    const ts = tag(g.body, "TimeServer"); gw.ntp = attr(ts && ts.a, "IP"); const ws = tag(g.body, "WebServer"); gw.port = parseInt(attr(ws && ws.a, "Port") || "443", 10);
    const devs = []; const re = /<(Device|Device-offline)\s([^>]*)>([\s\S]*?)<\/\1>/g; let m;
    while ((m = re.exec(xml))) {
      const a = m[2], body = m[3], off = m[1] !== "Device", p = tag(body, "Parent"), fw = tag(body, "Firmware"), st = tag(body, "Settings");
      const d = { id: attr(a, "ID"), model: attr(a, "Model"), date: attr(a, "DateCode"), scheme: attr(a, "Scheme"), mask: attr(a, "Mask"), label: unx(txt(body, "Label")) || "",
        parent: attr(p && p.a, "ID"), port: parseInt(attr(p && p.a, "Port"), 10), app: attr(fw && fw.a, "App"), boot: attr(fw && fw.a, "Boot"), caps: txt(body, "Capabilities") || "", settings: null, state: off ? 2 : 0, comps: null }; // offline = 2, as SensorView writes on its first connect (2050 = offline after having been online in that database)
      if (fw && fw.body) { // firmware parts (touch screens); SensorView keeps them by name. Unknown part types: leave out.
        const cs = []; const cre = /<Component\b([^>]*)\/?>/g; let c, ok = true;
        while ((c = cre.exec(fw.body))) { const n = COMP[parseInt(attr(c[1], "Type"), 16)]; if (!n) { ok = false; break; } cs.push({ Component: n, Version: attr(c[1], "Version"), Branch: attr(c[1], "Branch") }); }
        if (ok && cs.length) d.comps = JSON.stringify(cs);
      }
      if (st) { const s = { Default: txt(st.body, "Default"), Master: txt(st.body, "Master"), Global: [] }; const gre = /<Global\s+Pole="(\d+)"\s*>([^<]*)<\/Global>/g; let q; while ((q = gre.exec(st.body))) s.Global[+q[1] - 1] = q[2].trim(); d.settings = s; }
      devs.push(d);
    }
    return { gw, devs };
  }
  const isBridge = m => /^nBRG/i.test(m || "");
  const modelName = m => String(m || "").trim().replace(/\s+/g, "-");
  // Button rows SensorView makes for keypads and touch screens (seen in 59 real SensorView files): one per Global pole.
  function buttonsFor(m, poles) {
    let n = 0, mode = () => 0;
    if (/^nPOD-TOUCH/i.test(m)) { n = 32; mode = i => i <= 2 ? 6 : 4; }
    else if (/^nTS-/i.test(m)) { n = 256; mode = () => 4; }
    else if (/^nPODM-2S/i.test(m)) n = 2;
    else if (/^nPODM-4S/i.test(m)) n = 4;
    else if (/^(nPOD-KEY|nIO-|nRP-Main)/i.test(m)) n = 1;
    if (!n) return [];
    if (poles > 0 && !/^(nPOD-TOUCH|nTS-|nPODM-[24]S)/i.test(m)) n = poles; // an nPODM-4S has 5 poles but 4 buttons (SensorView)
    const out = []; for (let i = 1; i <= n; i++) out.push({ i, mode: mode(i) }); return out;
  }
  // network_topology.txt lists every device the Eclypse knows, offline ones too (devices.xml has online ones only)
  function parseTopology(t) {
    const out = {}, stack = [], ports = []; if (!t) return out;
    for (const line of String(t).split(/\r?\n/)) {
      const m = /^(\|?-*)\s*(.*)$/.exec(line); if (!m || !m[2]) continue;
      const depth = (m[1].match(/-/g) || []).length, body = m[2].trim();
      const pm = /^Port\s+(\d+)/i.exec(body); if (pm) { ports[depth] = +pm[1]; continue; }
      const dm = /^([0-9A-F]{8})\s+-\s+(.*?)\s+-\s*(.*?)\s*(?:-\s*OFFLINE)?\s*$/i.exec(body); if (!dm) continue;
      stack[depth] = dm[1].toUpperCase();
      out[stack[depth]] = { id: stack[depth], model: dm[2].trim(), label: dm[3].trim(), offline: /-\s*OFFLINE\s*$/i.test(body), parent: depth >= 2 ? stack[depth - 2] : null, port: depth >= 2 ? ports[depth - 1] : null };
    }
    return out;
  }
  function fromEclypse(o) {
    const { gw, devs } = parseXml(o.xml), now = o.now || new Date(), ip = o.ip || "192.168.0.1";
    const topo = parseTopology(o.topology), have = new Set(devs.map(d => d.id).concat([gw.id])), sameModel = {};
    for (const d of devs) sameModel[modelName(d.model)] = sameModel[modelName(d.model)] || d;
    for (let changed = true; changed;) { changed = false; // bridges the device list skipped: take them from the topology
      for (const d of devs.slice()) if (d.parent && !have.has(d.parent) && topo[d.parent]) {
        const t = topo[d.parent], like = sameModel[modelName(t.model)] || {};
        devs.push({ id: t.id, model: t.model, date: "", scheme: like.scheme || (isBridge(t.model) ? "5" : "0"), mask: like.mask || (isBridge(t.model) ? "1" : "0"), label: t.label, parent: t.parent, port: t.port, app: "", boot: null, caps: "", settings: null, state: t.offline ? 2050 : 0 });
        have.add(t.id); changed = true; }
    }
    const labels = {}; for (const z of (o.labels && o.labels.zones) || []) labels[z.bridge + ":" + z.port] = z.label || "";
    const kids = {}; for (const d of devs) (kids[d.parent] = kids[d.parent] || []).push(d);
    for (const k in kids) kids[k].sort((a, b) => a.id < b.id ? -1 : a.id > b.id ? 1 : 0);
    const T = { Devices: [], Gateways: [], Zones: [], ZoneDevices: [], ZoneChannels: [], Buttons: [], PhysicalButtons: [], Profiles: [], GatewayProfiles: [], ProfileSchedules: [], ProfileCommands: [], GlobalChannels: [], SuperChannels: [] };
    const zoneOf = {}; let bac = 3, zid = 0, bid = 0;
    // a device label holds 20 characters in SensorView (and on the Eclypse): a longer one is cut and listed (make().cut)
    T._cut = []; const cut20 = v => { v = String(v || ""); if (v.length <= 20) return v; let c = v.slice(0, 20); if (/[\ud800-\udbff]$/.test(c)) c = c.slice(0, -1); T._cut.push({ col: "UserLabel", from: v, to: c }); return c; };
    // whole degrees + minutes; south and east are negative degrees (LatDNorth / LongDWest, as TaskyPush.plan reads them back)
    const deg = (v, flip) => { const a = Math.abs(v); let dd = Math.floor(a), mm = Math.round((a - dd) * 60); if (mm === 60) { dd++; mm = 0; } return [dd && (v < 0) !== !!flip ? -dd : dd, mm]; };
    const [latD, latM] = isFinite(gw.lat) ? deg(gw.lat) : [0, 0], [lonD, lonM] = isFinite(gw.lon) ? deg(gw.lon, true) : [0, 0];
    const v4 = /^\d{1,3}(\.\d{1,3}){3}$/.test(ip); // an Eclypse reached by name: the name goes in Hostname (IPV4Address holds 15 characters)
    const gwLab = cut20(gw.label) || null;
    T.Devices.push({ DeviceID: gw.id, BacnetBaseID: bac++, Scheme: 7, Mask: 3, ModelName: gw.model === "nECY" ? "nECY" : modelName(gw.model), ParentGatewayID: null, ParentID: null, Port: null,
      TimeFirstDiscovered: now, TimeLastDiscovered: now, FirmwareVersion: gw.app || "", LoaderFirmwareVersion: null, AlternateFirmwareVersion: gw.kernel || null, DateCode: gw.date || "",
      DeviceState: 0, IPV4Address: v4 ? ip : "", Hostname: v4 ? "" : ip, CapabilitiesString: gw.caps, UserLabelCurrent: gwLab, UserLabelAuthority: gwLab, BacnetEnabled: false, EncryptionFlags: 0 });
    T.Gateways.push({ DeviceID: gw.id, MacAddr: gw.mac ? gw.mac.toLowerCase() : null, Ignore: false, LatDNorth: latD, LatMNorth: latM, LongDWest: lonD, LongMWest: lonM, TimeZone: gw.tz,
      NtpServerCurrent: gw.ntp, NtpServerAuthority: gw.ntp, JaceID: null, WebServerPort: gw.port, AirSiteID: null, SuperChannelsInitialized: /<Super-Channels\b/.test(o.superChannels || "") });
    const walked = new Set();
    (function walk(pid) {
      for (const d of kids[pid] || []) { walked.add(d.id);
        const lab = cut20(d.label) || null, m = modelName(d.model);
        T.Devices.push({ DeviceID: d.id, BacnetBaseID: bac++, Scheme: parseInt(d.scheme, 16) || 0, Mask: parseInt(d.mask, 16) || 0, ModelName: m, ParentGatewayID: gw.id, ParentID: d.parent, Port: d.port,
          TimeFirstDiscovered: now, TimeLastDiscovered: now, FirmwareVersion: d.app || "", LoaderFirmwareVersion: d.boot || null, AlternateFirmwareVersion: "", DateCode: d.date || "",
          DeviceState: d.state || 0, CapabilitiesString: d.caps, NumericFirmwareVersion: d.comps || null, UserLabelCurrent: lab, UserLabelAuthority: lab, BacnetEnabled: false, EncryptionFlags: 0,
          DisplayNameCurrent: /^nPOD-TOUCH/i.test(m) ? d.id.replace(/^0+/, "") : null, DisplayNameAuthority: /^nPOD-TOUCH/i.test(m) ? d.id.replace(/^0+/, "") : null });
        if (!isBridge(d.model)) {
          const key = d.parent + ":" + d.port;
          if (!zoneOf[key]) {
            zoneOf[key] = ++zid; const zl = (labels[key] || "").slice(0, 50);
            T.Zones.push({ ZoneID: zid, BacnetBaseID: zid, ZoneName: zl, ZoneNameCurrent: zl, ParentDeviceID: d.parent, Port: d.port, TimeOfModification: now, BacnetEnabled: false });
          }
          let js = null, poles = 0;
          if (d.settings) { // same key order and omissions as SensorView
            const s = {}, g = d.settings.Global.filter(x => x != null); poles = g.length;
            if (d.settings.Default) s.Default = d.settings.Default;
            if (d.settings.Master && d.settings.Master.length > 4) s.Master = d.settings.Master;
            if (g.length) s.Global = g;
            let a = s;
            if (/^nGWY/i.test(m)) a = { Default: s.Default };
            else if (d.settings.Master && d.settings.Master.length <= 4) a = Object.assign({}, s, { Master: "0000" });
            // as SensorView stores them (seen on every one in a real Eclypse export): an nRP's Authority Master is the first 21
            // bytes, and an nCM-ADCX's Authority Default has bit 0x40 of byte 16 cleared
            if (/^nRP$/i.test(m) && s.Master && s.Master.length > 42) a = Object.assign({}, a, { Master: s.Master.slice(0, 42) });
            if (/^nCM-ADCX/i.test(m) && s.Default && s.Default.length >= 34) a = Object.assign({}, a, { Default: s.Default.slice(0, 32) + (parseInt(s.Default.substr(32, 2), 16) & 0xBF).toString(16).toUpperCase().padStart(2, "0") + s.Default.slice(34) });
            js = JSON.stringify({ V: 1, Current: s, Authority: a });
          }
          T.ZoneDevices.push({ DeviceID: d.id, ZoneID: zoneOf[key], SettingsJson: js, FixtureID: 0 });
          for (const btn of buttonsFor(m, poles)) { bid++; T.Buttons.push({ ButtonID: bid, ButtonName: "", ButtonState: 0, ButtonIndex: btn.i, ButtonMode: btn.mode, SceneExpirationValue: 15, IsMasterControlButton: false }); T.PhysicalButtons.push({ ButtonID: bid, ParentDeviceID: d.id }); }
        }
        walk(d.id);
      }
    })(gw.id);
    T._left = devs.filter(d => !walked.has(d.id)).map(d => d.id); // under a bridge the Eclypse's files don't have: not in the file
    let zc = 0;
    // channel names SensorView gave a port's local channels (control_channels.xml, written to the Eclypse by SensorView)
    const chName = {}, TYPE = { switch: 1, occupancy: 2, photocell: 3 };
    for (const m of String(o.channels || "").match(/<Local-Channel\b[^>]*>/g) || []) {
      const ty = TYPE[(attr(m, "Type") || "").toLowerCase()]; if (ty) chName[attr(m, "ParentID") + ":" + attr(m, "Port") + ":" + ty + ":" + attr(m, "ChannelNumber")] = unx(attr(m, "Label") || ""); }
    for (const z of T.Zones) for (let type = 1; type <= 3; type++) for (let ch = 1; ch <= 16; ch++)
      T.ZoneChannels.push({ ZoneChannelID: ++zc, ZoneID: z.ZoneID, ZoneChannelNumber: ch, ControlSignalType: type, ZoneChannelName: chName[z.ParentDeviceID + ":" + z.Port + ":" + type + ":" + ch] || "", SuperChannelNumber: null });
    // global channels (a switch or sensor controlling relays on other ports, bridges or Eclypses): SensorView's ChannelID is
    // type * 256 + channel number - 1; its SuperChannelNumber is its own key (not on the Eclypse): a new SensorView database numbers
    // them 65536, 65537, ... in the order of control_channels.xml (bench, Dec 19 2026: B, A, C -> 65536, 65537, 65538)
    for (const m of String(o.channels || "").match(/<Global-Channel\b[^>]*>/g) || []) {
      const ty = TYPE[(attr(m, "Type") || "").toLowerCase()], num = parseInt(attr(m, "ChannelNumber"), 10); if (!ty || !(num > 0)) continue;
      const sc = 65536 + T.SuperChannels.length;
      T.GlobalChannels.push({ ChannelID: ty * 256 + num - 1, GatewayID: gw.id, SuperChannelNumber: sc });
      T.SuperChannels.push({ SuperChannelNumber: sc, ChannelName: unx(attr(m, "Label") || "").slice(0, 50), ChannelType: ty });
    }
    profiles(o.profiles, gw.id, T);
    // SensorView's own settings rows, as in a new SensorView database (no password: the gateway password row stays blank there too)
    T.AppData = [{ Key: "GatewayPassword", Value: "" }, { Key: "IsFirstRun", Value: "False" }, { Key: "LastBacnetXmlChange", Value: "2026-12-03T11:52:14" }];
    return T;
  }

  // profiles.xml (written to the Eclypse by SensorView): profiles, their schedules and the command each device gets
  const xmlDate = (d, t) => { const m = /^(\d+)-(\d+)-(\d+)/.exec(d || ""), n = /^(\d+):(\d+):?(\d*)/.exec(t || "0:0"); return m ? new Date(+m[1], m[2] - 1, +m[3], n ? +n[1] : 0, n ? +n[2] : 0, n && n[3] ? +n[3] : 0) : null; };
  const isoDate = s => { const m = /^(\d+)-(\d+)-(\d+)T(\d+):(\d+):(\d+)/.exec(s || ""); return m ? new Date(+m[1], m[2] - 1, +m[3], +m[4], +m[5], +m[6]) : null; };
  function profiles(xml, gwId, T) {
    let legacy = 0;
    const list = String(xml || "").match(/<Profile\b[\s\S]*?<\/Profile>/g) || [];
    list.forEach((p, i) => {
      const head = /<Profile\b[^>]*>/.exec(p)[0], id = (attr(head, "ID") || "").replace(/[{}]/g, "").toLowerCase(); if (!id) return;
      const bac = i + 1, when = isoDate(attr(head, "LastModified")), blink = /^true$/i.test(attr(head, "BlinkWarning") || "") || /<BlinkWarning\b[^>]*>\s*true/i.test(p);
      T.Profiles.push({ ProfileID: id, BacnetID: bac, ProfileName: unx(attr(head, "Name") || ""), TimeOfModification: when, HasBlinkWarning: blink, GlobalOrdering: bac });
      T.GatewayProfiles.push({ GatewayID: gwId, ProfileID: id, ProfileState: 1, Priority: parseInt(attr(head, "Priority"), 10) || 0, CurrentBacnetID: bac });
      (p.match(/<Schedule\b[\s\S]*?<\/Schedule>/g) || []).forEach((sc, k) => {
        const st = tag(sc, "StartTime"), en = tag(sc, "EndTime"), rec = (tag(sc, "Recurrence") || {}).a || "";
        // a time, or sunrise (type 1) / sunset (type 2) with an offset such as PT30M or -PT30M
        const at = a => { a = a || ""; const sr = attr(a, "SunriseOffset"), ss = attr(a, "SunsetOffset"), off = sr != null ? sr : ss;
          const m = /^(-?)PT(?:(\d+)H)?(?:(\d+)M)?(?:(\d+)S)?$/.exec(off || ""), min = m ? (m[1] ? -1 : 1) * ((+m[2] || 0) * 60 + (+m[3] || 0)) : 0;
          return { when: xmlDate(attr(a, "Date"), off != null ? "0:0" : attr(a, "Time")), type: sr != null ? 1 : ss != null ? 2 : 0, min }; };
        // "only once" has no Recurrence line: SensorView's database says NONE
        const A = at(st && st.a), E = at(en && en.a), stop = attr(rec, "StopAfterDate"), cnt = attr(rec, "StopAfterCount");
        T.ProfileSchedules.push({ ProfileID: id, ScheduleID: k + 1, LegacyScheduleID: ++legacy,
          StartTime: A.when, StartTimeType: A.type, StartTimeOffsetMinutes: A.min, EndTime: E.when, EndTimeType: E.type, EndTimeOffsetMinutes: E.min,
          RecurrenceString: attr(rec, "Value") || "NONE", ExpirationDate: stop ? xmlDate(stop, "0:0") : new Date(1980, 0, 1),
          RecurrenceCount: cnt ? parseInt(cnt, 10) || 0 : 0, TimeOfCreation: when });
      });
      for (const c of p.match(/<Command\b[^>]*>/g) || []) { // packet: A5, device (4), Eclypse (4), length, 4C, the command, CRC (2)
        const pk = (attr(c, "Packet") || "").toUpperCase(); if (pk.length < 30) continue;
        T.ProfileCommands.push({ ProfileID: id, DeviceID: pk.slice(2, 10), CommandString: pk.slice(22, -4) });
      }
    });
    // SensorView's list order (GlobalOrdering) on a new database: oldest LastModified first (bench, Dec 19 2026: 4 profiles; a
    // guess from those 4), the file's order when equal. BacnetID stays the file's order (matched).
    T.Profiles.map((p, i) => ({ p, i, t: p.TimeOfModification ? +p.TimeOfModification : Infinity }))
      .sort((a, b) => a.t - b.t || a.i - b.i).forEach((x, k) => { x.p.GlobalOrdering = k + 1; });
  }

  const b64 = s => { if (typeof atob === "function") { const t = atob(s), o = new Uint8Array(t.length); for (let i = 0; i < t.length; i++) o[i] = t.charCodeAt(i); return o; } return new Uint8Array(Buffer.from(s, "base64")); };
  async function inflate(gz) {
    if (typeof DecompressionStream !== "undefined") return new Uint8Array(await new Response(new Blob([gz]).stream().pipeThrough(new DecompressionStream("gzip"))).arrayBuffer());
    return new Uint8Array(require("zlib").gunzipSync(gz));
  }
  async function template() { const s = (root.TASKY_SVDB_TPL) || (typeof require === "function" ? require("./svdbtpl.js") : null); if (!s) throw new Error("svdbtpl.js not loaded"); return inflate(b64(s)); }
  /* make({xml, labels, ip}) -> Uint8Array of the .svdb */
  // cut: names too long for SensorView, cut to fit; left: devices the file can't hold (their bridge is in neither devices.xml
  // nor network_topology.txt, e.g. a pasted device list): ids
  async function make(o) { const T = fromEclypse(o), left = T._left || [], pre = T._cut || []; delete T._left; delete T._cut; CUT = []; const mdb = makeMdb(await template(), T), cut = pre.concat(CUT); CUT = [];
    return { svdb: await pack7z("sensor.mdb", mdb, o.now), tables: T, mdb, cut, left }; }

  const api = { prepare, makeMdb, pack7z, fromEclypse, parseXml, parseTopology, make, crc32, catalog, readRow };
  if (typeof module === "object" && module.exports) module.exports = api; else root.TaskySvdb = api;
})(typeof window !== "undefined" ? window : globalThis);
