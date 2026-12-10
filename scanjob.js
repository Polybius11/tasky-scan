/* Tasky lite / Tasky Scan: the shared barcode-scan job core (window.TaskyScanJob).
   ONE library and ONE file format for the desktop "Barcode scanner" tool (app/pages/scanner.html) and the phone/iPad web app
   "Tasky Scan" (mobile/tasky-scan/). app/assemble.py copies this file into both, so they can never drift apart.

   A scan job is built from an nLight wiring diagram (Riser.fromPdf, tools/riser.js) and lists every device drawn on the risers,
   Eclypse > bridge > port > devices in daisy-chain (drawing) order, plus the bridges and Eclypses themselves. Scanning a sticker
   puts the 8-character device ID on a device. Files move freely between the desktop, phones and the other Tasky tools:

   JOB (JSON, versioned)
   { format:"tasky-scan", v:1, id, job, createdAt, updatedAt, source:{name, size, pages:[{w,h}]},
     ecys:[{key, name}],
     zones:[{ key, ecy, bridge, port, room, floor, sheet, callout, page, box, net?, standalone?, img?:{rect, s, w, h, crc, len},
              devices:[{ key, n, model, tag, room, sl, kind:"relay|switch|sensor|other", page, box, net?, extra?, removed?,
                         scan?:{id, at, by, how:"usb|camera|photo|ai|typed"}, conflict?:[{id, at, by, how}],
                         skip?:{note, at, by, cleared?}, rej?:[{id, at, by}] }] }],
     log:[{at, by, what, key, id}] }
   - Keys are stable (bridge + port + device number, or tag + occurrence in drawing order), so files from two phones line up.
   - rej = IDs taken off a device (undo, moved, replaced, conflict resolved): a merge never brings them back unless that ID is
     scanned there again later.
   - zone.img = the clean crop of the riser page around that one-line (grayscale JPEG, viewport units, rect = [x0,y0,x1,y1] on page).

   FILES
   - Scan PDF: the riser pages (zone crops placed where they are on the sheet) with the scans stamped on as vector boxes, a summary
     and a device table at the back, and the whole job JSON embedded in the PDF's XMP metadata between TASKYSCAN1: and
     :TASKYSCAN1END (base64 UTF-8). The clean JPEG crops are found again by their CRC-32, so re-opening a scan PDF gives the clean
     drawings back without doubled stamps. Any Tasky tool can find the job by a plain byte search (no PDF library needed).
   - Sticker data .json: {format:"tasky-scan-stickers", v:1, rows:[standard Tasky sticker rows], scanJob:{the job}} - the Checklist,
     Sticker Sheet Form, SensorView Plus and Diagnostic Reader read "rows"; the scanners read "scanJob".
   Never invents device IDs: an ID only ever comes from a scan, a photo read, an accepted AI proposal or one typed by hand. */
(function (root) {
  "use strict";
  var V = 1, MARK_A = "TASKYSCAN1:", MARK_B = ":TASKYSCAN1END";
  var nk = function (s) { return String(s == null ? "" : s).toUpperCase().replace(/[^A-Z0-9]/g, ""); };
  var now = function () { return new Date().toISOString(); };
  var clone = function (o) { return o == null ? o : JSON.parse(JSON.stringify(o)); };
  var rid = function () { return Date.now().toString(36) + Math.random().toString(36).slice(2, 8); };
  var sleep0 = function () { return new Promise(function (r) { setTimeout(r, 0); }); };

  /* ---------- strings (English + Spanish) ---------- */
  var LANG = "en";
  var S = {
    en: { port: "Port", bridge: "Bridge", eclypse: "Eclypse", standalone: "Standalone (not networked)", net: "Network devices",
      sensor: "sensors", "switch": "switches", relay: "relays / packs", other: "other",
      bad: "That code is not an nLight device ID (8 characters 0-9 / A-F, starting with 0) or an nLight AIR nLA (4 characters). It read: ", form: "That is a Tasky form row code, not a device sticker.", empty: "Nothing was read.",
      itself: "its own sticker", extra: "Extra device (not on the drawing)" },
    es: { port: "Puerto", bridge: "Puente", eclypse: "Eclypse", standalone: "Independiente (sin red)", net: "Equipos de red",
      sensor: "sensores", "switch": "interruptores", relay: "relés / packs", other: "otros",
      bad: "Ese código no es un ID de equipo nLight (8 caracteres 0-9 / A-F, empieza con 0) ni un nLA de nLight AIR (4 caracteres). Se leyó: ", form: "Ese es un código de fila de formulario de Tasky, no la etiqueta de un equipo.", empty: "No se leyó nada.",
      itself: "su propia etiqueta", extra: "Equipo extra (no está en el plano)" }
  };
  function t(k) { return (S[LANG] && S[LANG][k]) || S.en[k] || k; }

  /* ---------- barcode text -> device ID ----------
     Same rules as the Device Checklist's sticker reader (web/site/out.html Scan.idOf): the QR code's A= value, or a plain 8-hex ID
     starting with 0 (barcode). Also the "nLW:" value printed with QR stickers. Anything else is refused with a clear message. */
  // opt.typed: the text was typed by a person (or is an ID already read), so a bare "5831" is taken as an nLA. A camera / USB
  // scanner never gives a bare 4-character code from an AIR sticker (it reads the QR), so there a short code is a misread.
  function parseCode(text, opt) {
    var s = String(text == null ? "" : text).replace(/[\u0000-\u001f]/g, " ").trim(), m;
    if (!s) return { error: "empty", message: t("empty") };
    if ((m = /[?&]A=([0-9A-Fa-f]{8})(?![0-9A-Fa-f])/.exec(s))) return { id: m[1].toUpperCase() };
    // nLight AIR sticker QR: https://ps.abl.link/qr/?sn=*278A9281C2F0472407413&B=BC026EEF5831 -> the nLA = last 4 of B (5831),
    // printed as "nLA: 5831". SensorView names an AIR device "<nLA>_<group>" (5831_589), so the nLA is the AIR device's ID here.
    if (/[?&]sn=/i.test(s) && (m = /[?&]B=([0-9A-Fa-f]{4,})(?![0-9A-Fa-f])/.exec(s))) return { id: m[1].slice(-4).toUpperCase(), air: true };
    // from an AIR sticker: "nLA 5831", or a bare "5831" when typed
    if ((m = /^nLA\s*[:#]?\s*([0-9A-Fa-f]{4})$/i.exec(s)) || (opt && opt.typed && (m = /^([0-9A-Fa-f]{4})$/.exec(s)))) return { id: m[1].toUpperCase(), air: true };
    if ((m = /\bnLW\s*[:=]?\s*([0-9A-Fa-f]{8})(?![0-9A-Fa-f])/i.exec(s))) return { id: m[1].toUpperCase() };
    if (/^DCB:/i.test(s)) return { error: "form", message: t("form"), text: s };
    var u = s.toUpperCase().replace(/\s+/g, "");
    if (/^0[0-9A-F]{7}$/.test(u)) return { id: u };
    return { error: "bad", message: t("bad") + JSON.stringify(s.slice(0, 40)), text: s };
  }
  // a wired device ID (8 hex) or an nLight AIR nLA (4 hex)
  var isId = function (id) { return /^(?:[0-9A-F]{8}|[0-9A-F]{4})$/.test(String(id || "")); };
  var isNla = function (id) { return /^[0-9A-F]{4}$/.test(String(id || "")); };
  // how an ID is written on paper: an nLA says so ("nLA 5831")
  var showId = function (id) { return isNla(id) ? "nLA " + id : String(id || ""); };

  /* ---------- device kind ---------- */
  function kindOf(model, tag) {
    var m = nk(model), g = nk(tag);
    if (/^NBRG|^NECY/.test(m)) return "other";
    if (/^[NR]PP|^[NR]SP\d|^NPANEL|^N?ARP|RELAYPACK|^NPWDMX/.test(m)) return "relay";
    if (/^[NR]POD|^[NR]WSX|^NTS\d|^[NR]WS\d/.test(m)) return "switch";
    if (/^[NR]CM|^[NR]WV|^[NR]LSXR|^[NR]ES|ADCX|^NOS/.test(m)) return "sensor";
    if (/^(NPS|NIO|FIXTURE|NLIGHTAIRFIXTURE)/.test(m)) return "other";
    if (/^(DP|DE|PP|RP|PE|P)\d/.test(g)) return "relay";
    if (/^(SW|SO|WS|KS)\d/.test(g)) return "switch";
    if (/^(OS|DL|PC|OC|LS)\d/.test(g)) return "sensor";
    return "other";
  }
  var KIND_ORDER = { relay: 0, "switch": 1, sensor: 2, other: 3 };
  // nLight AIR or wired, from the drawing: "air" / "wired" / "" (not known: blank or generic model, fixtures)
  function linkOf(z, d) {
    var m = nk(d && d.model);
    if ((d && d.air) || (z && z.air) || /^NLIGHTAIR/.test(m) || /^R(PP|SP|POD|WSX?|CM|WV|LSXR|ES|IO|PS)/.test(m)) return "air";
    if (/^N(?!LIGHTAIR)[A-Z]/.test(m) && !/^NECY|^NBRG/.test(m)) return "wired";
    return "";
  }
  // an ID that cannot be this device's: an nLA (AIR) on a wired device, or an 8-character wired ID on an AIR device -> "nla" / "wired" / ""
  function idClash(job, key, id) {
    var o = index(job).dev.get(key); if (!o) return "";
    var l = linkOf(o.z, o.d);
    if (isNla(id) && l === "wired") return "nla";
    if (/^[0-9A-F]{8}$/.test(String(id || "")) && l === "air") return "wired";
    return "";
  }

  /* ---------- bridges / Eclypses ---------- */
  var bn = function (s) { return String(s || "").replace(/[\s_]+/g, " ").trim().toUpperCase(); };
  var isEcyName = function (s) { return /^\s*N?ECY[A-Z]?\s*\d*\s*$/i.test(String(s || "")); };
  function bridgeRank(name) { // ECY ports first, then B1, B2 ... by number, hubs last
    var k = nk(name), m;
    if (isEcyName(name)) return [0, 0, k];
    if (/^HUB/.test(k)) return [2, +(k.replace(/\D/g, "") || 0), k];
    if ((m = /(\d+)/.exec(k))) return [1, +m[1], k];
    return [1, 9999, k];
  }
  var cmpArr = function (a, b) { for (var i = 0; i < Math.max(a.length, b.length); i++) { if (a[i] === b[i]) continue; if (a[i] === undefined) return -1; if (b[i] === undefined) return 1; return a[i] < b[i] ? -1 : 1; } return 0; };

  /* ---------- building a job from the wiring diagram ---------- */
  // devices of one zone in drawing order: rows from top to bottom, then left to right (the daisy chain on a one-line)
  function chainOrder(devs) {
    if (!devs.length || devs.some(function (d) { return !d.box; }) || new Set(devs.map(function (d) { return d.page; })).size > 1) return devs.slice();
    var hs = devs.map(function (d) { return d.box[3] - d.box[1]; }).sort(function (a, b) { return a - b; }), h = hs[hs.length >> 1] || 10;
    var srt = devs.map(function (d, i) { return { d: d, i: i, cy: (d.box[1] + d.box[3]) / 2 }; }).sort(function (a, b) { return a.cy - b.cy || a.i - b.i; });
    var rows = [];
    srt.forEach(function (o) { var r = rows[rows.length - 1]; if (r && Math.abs(o.cy - r.cy) <= 0.5 * h) { r.items.push(o); r.cy = r.items.reduce(function (a, x) { return a + x.cy; }, 0) / r.items.length; } else rows.push({ cy: o.cy, items: [o] }); });
    var out = [];
    rows.forEach(function (r) { r.items.sort(function (a, b) { return a.d.box[0] - b.d.box[0] || a.i - b.i; }); r.items.forEach(function (o) { out.push(o.d); }); });
    return out;
  }
  function zoneSort(job) {
    var ecyIdx = {}; (job.ecys || []).forEach(function (e, i) { ecyIdx[e.key] = i; });
    var rank = function (z) {
      if (!z.ecy) return [9, 0, 0, z.page || 0, z.callout || 0, z.key];
      var br = z.net === "ecy" ? [-1, 0, ""] : bridgeRank(z.bridge);
      return [ecyIdx[z.ecy] == null ? 8 : ecyIdx[z.ecy], br[0], br[1], br[2], z.net ? -1 : (+z.port || 999), z.key];
    };
    job.zones.sort(function (a, b) { return cmpArr(rank(a), rank(b)); });
  }
  function fromRiser(zones, opt) {
    opt = opt || {};
    var job = { format: "tasky-scan", v: V, id: "ts-" + rid(), job: opt.job || String(opt.name || "Scan job").replace(/\.pdf$/i, ""), createdAt: now(), updatedAt: now(),
      source: { name: opt.name || "", size: opt.size || 0, pages: (zones.pages || []).map(function (p) { return { w: p.w, h: p.h }; }) }, ecys: [], zones: [], log: [] };
    var nOf = zones.necyOf || null, names = (zones.necyNames || []).slice();
    if (nOf) Object.keys(nOf).forEach(function (k) { if (names.indexOf(nOf[k]) < 0) names.push(nOf[k]); });
    zones.forEach(function (z) { if (z.bridge && isEcyName(z.bridge)) { var e = nk(z.bridge); if (names.indexOf(e) < 0) names.push(e); } });
    var anyBridge = zones.some(function (z) { return z.bridge; });
    if (!names.length && anyBridge) names = ["ECY"];
    names.sort(function (a, b) { return String(a).localeCompare(String(b), undefined, { numeric: true }); });
    job.ecys = names.map(function (n) { return { key: n, name: n === "ECY" ? "Eclypse" : n }; });
    var ecyOf = function (z) {
      if (!z.bridge) return "";
      if (isEcyName(z.bridge)) return nk(z.bridge);
      if (nOf && nOf[bn(z.bridge)]) return nOf[bn(z.bridge)];
      return names.length === 1 ? names[0] : (names[0] || "ECY");
    };
    var used = {};
    zones.forEach(function (z) {
      if (!z.devices || !z.devices.length) return;
      var base = z.bridge ? "B:" + nk(z.bridge) + ":P" + (z.port || "") : "S:" + (nk(z.room || z.floor || z.sheet) || "ROOM") + ":" + (z.callout || "");
      var key = base; if (used[key]) { var k2 = 2; while (used[base + "~" + k2]) k2++; key = base + "~" + k2; } used[key] = 1;
      var zz = { key: key, ecy: ecyOf(z), bridge: z.bridge || "", port: z.port || "", room: z.room || "", floor: z.floor || "", devices: [] };
      if (z.sheet) zz.sheet = z.sheet; if (z.callout) zz.callout = z.callout; if (z.page) zz.page = z.page; if (z.box) zz.box = z.box.slice(); if (z.tbox) zz.tbox = z.tbox.slice();
      if (!z.bridge) zz.standalone = true; if (z.airPage) zz.air = true; if (z.roomFromTag) zz.roomFromTag = z.roomFromTag;
      var occ = {};
      chainOrder(z.devices).forEach(function (d) {
        var dk;
        if (d.n) dk = key + "/N" + d.n;
        else { var tk = nk(d.tag || d.model) || "D"; occ[tk] = (occ[tk] || 0) + 1; dk = key + "/" + tk + "." + occ[tk]; }
        while (zz.devices.some(function (x) { return x.key === dk; })) dk += "'";
        var dev = { key: dk, n: d.n || "", model: d.model || (d.fixture ? "Fixture" : ""), tag: d.tag || "", room: d.room || "", sl: d.sl || "", kind: kindOf(d.model, d.tag) };
        if (d.page) dev.page = d.page; if (d.box) dev.box = d.box.slice(); if (d.fixture) dev.fixture = true; if (d.air) dev.air = true; if (d.tableOnly) dev.tableOnly = true; if (d.byOrder) dev.byOrder = true;
        zz.devices.push(dev);
      });
      job.zones.push(zz);
    });
    // the bridges and Eclypses have stickers too: one "network" zone each
    var seenB = {};
    var netBridge = function (bridge, ecy) {
      var sk = nk(bridge).replace(/^(?:BRG|BRIDGE)0*(\d+)$/, "B$1").replace(/^B0+(\d)/, "B$1"); // "BRG 3" on the riser page = "B3" on the one-lines
      if (!bridge || isEcyName(bridge) || seenB[sk]) return; seenB[sk] = 1;
      var key = "NET:B:" + nk(bridge);
      job.zones.push({ key: key, ecy: ecy, bridge: bridge, port: "", room: "", floor: "", net: "bridge", devices: [{ key: key + "/BRG", n: "", model: /^HUB/i.test(nk(bridge)) ? "nBRG 8 (hub)" : "nBRG 8", tag: bridge, room: "", sl: "", kind: "other", net: "bridge" }] });
    };
    job.zones.slice().forEach(function (z) { netBridge(z.bridge, z.ecy); });
    // bridges and hubs on the network riser page that have no rooms of their own (a hub that only feeds other bridges): stickers too
    if (nOf) Object.keys(nOf).forEach(function (b) { netBridge(b, nOf[b]); });
    job.ecys.forEach(function (e) {
      var key = "NET:E:" + e.key;
      job.zones.push({ key: key, ecy: e.key, bridge: "", port: "", room: "", floor: "", net: "ecy", devices: [{ key: key + "/ECY", n: "", model: "nECY", tag: e.name, room: "", sl: "", kind: "other", net: "ecy" }] });
    });
    zoneSort(job);
    return job;
  }

  /* ---------- lookups ---------- */
  function index(job) {
    var dev = new Map(), zone = new Map(), byId = new Map();
    job.zones.forEach(function (z) { zone.set(z.key, z); z.devices.forEach(function (d) { dev.set(d.key, { z: z, d: d });
      if (d.removed) return; var ids = []; if (d.scan) ids.push(d.scan.id); (d.conflict || []).forEach(function (c) { ids.push(c.id); });
      ids.forEach(function (id) { if (!byId.has(id)) byId.set(id, []); if (byId.get(id).indexOf(d.key) < 0) byId.get(id).push(d.key); }); }); });
    return { dev: dev, zone: zone, byId: byId };
  }
  function zoneTitle(z) {
    if (z.net === "ecy") return t("eclypse") + " " + (z.devices[0] && z.devices[0].tag || z.ecy) + " (" + t("itself") + ")";
    if (z.net === "bridge") return t("bridge") + " " + z.bridge + " (" + t("itself") + ")";
    if (z.bridge) return z.bridge + " " + t("port") + " " + z.port + (z.room ? " - " + z.room : "");
    return (z.room || z.floor || z.sheet || "Room") + (z.air ? " (nLight AIR)" : "");
  }
  function devName(d) { return d.extra ? t("extra") + (d.model ? ": " + d.model : "") : [d.tag, d.model].filter(Boolean).join(" ") + (d.n ? " #" + d.n : ""); }
  function where(job, key, ix) { ix = ix || index(job); var o = ix.dev.get(key); if (!o) return key; var z = o.z, d = o.d;
    return (z.net ? zoneTitle(z) : (z.bridge ? z.bridge + " " + t("port") + " " + z.port : (z.room || z.floor || "Room")) + " " + (d.extra ? t("extra") : (d.tag || d.model) + (d.n ? " #" + d.n : ""))); }

  /* ---------- device state ---------- */
  function status(d) {
    if (d.removed) return "removed";
    if (d.scan) return d.conflict && d.conflict.length ? "conflict" : "scanned";
    if (d.skip && !d.skip.cleared) return String(d.skip.note || "").trim() ? "skipped" : "skipnote";
    return "todo";
  }
  var isDone = function (d) { var s = status(d); return s === "scanned" || s === "conflict" || s === "skipped"; };
  function liveDevs(z) { return z.devices.filter(function (d) { return !d.removed; }); }
  function stats(job, zonesSub) {
    var ix = index(job), st = { total: 0, done: 0, scanned: 0, skipped: 0, skipNoNote: 0, conflicts: 0, dupes: 0, extras: 0, left: { sensor: 0, "switch": 0, relay: 0, other: 0 }, byKind: { sensor: 0, "switch": 0, relay: 0, other: 0 } };
    (zonesSub || job.zones).forEach(function (z) { liveDevs(z).forEach(function (d) {
      var s = status(d);
      if (s === "conflict") st.conflicts++;
      if ((d.scan && ix.byId.get(d.scan.id).length > 1)) st.dupes++;
      if (d.extra) { st.extras++; return; }
      st.total++; st.byKind[d.kind] = (st.byKind[d.kind] || 0) + 1;
      if (s === "scanned" || s === "conflict") { st.done++; st.scanned++; } else if (s === "skipped") { st.done++; st.skipped++; } else { st.left[d.kind] = (st.left[d.kind] || 0) + 1; if (s === "skipnote") st.skipNoNote++; }
    }); });
    st.pct = st.total ? Math.floor(1000 * st.done / st.total) / 10 : 0;
    st.leftTotal = st.total - st.done;
    return st;
  }
  // settle one device: drop rejected readings, one reading per ID (the first), the earliest is the scan, the rest are conflicts
  function settle(d, recs) {
    var rej = d.rej || [];
    var ok = recs.filter(function (r) { return r && isId(r.id) && !rej.some(function (x) { return x.id === r.id && x.at >= r.at; }); });
    var byId = {};
    ok.forEach(function (r) { var c = byId[r.id]; if (!c || r.at < c.at || (r.at === c.at && String(r.by || "") < String(c.by || ""))) byId[r.id] = clone(r); });
    var list = Object.keys(byId).map(function (k) { return byId[k]; }).sort(function (a, b) { return a.at < b.at ? -1 : a.at > b.at ? 1 : a.id < b.id ? -1 : 1; });
    if (list.length) d.scan = list[0]; else delete d.scan;
    if (list.length > 1) d.conflict = list.slice(1); else delete d.conflict;
    return d;
  }
  var recsOf = function (d) { return [d.scan].concat(d.conflict || []).filter(Boolean); };
  function addLog(job, e) { job.log = job.log || []; job.log.push(e); if (job.log.length > 6000) job.log.splice(0, job.log.length - 6000); job.updatedAt = e.at || now(); }
  function reject(d, id, ctx, at) { d.rej = (d.rej || []).filter(function (x) { return x.id !== id; }); d.rej.push({ id: id, at: at, by: ctx.by || "" }); }

  // put a scanned ID on a device. Returns {ok} | {same} | {dup:[keys]} (ID already elsewhere: nothing changed) | {replaced:oldId}
  function scanDevice(job, key, id, ctx) {
    ctx = ctx || {}; var at = ctx.at || now(), ix = index(job), o = ix.dev.get(key);
    if (!o) return { error: "nokey" }; if (!isId(id)) return { error: "bad" };
    var d = o.d;
    if (d.scan && d.scan.id === id && !(d.conflict || []).length) return { same: true };
    var elsewhere = (ix.byId.get(id) || []).filter(function (k) { return k !== key; });
    // ctx.force = moving it here (moveId); ctx.both = the user chose to keep it on both devices (two AIR devices can share an nLA)
    if (elsewhere.length && !ctx.force && !ctx.both) return { dup: elsewhere };
    var old = recsOf(d).map(function (r) { return r.id; }).filter(function (x) { return x !== id; });
    old.forEach(function (x) { reject(d, x, ctx, at); });
    d.rej = (d.rej || []).filter(function (x) { return x.id !== id; });
    var rec = { id: id, at: at, by: ctx.by || "", how: ctx.how || "typed" };
    settle(d, [rec]);
    if (d.skip && !d.skip.cleared) d.skip = { cleared: true, at: at, by: ctx.by || "" };
    addLog(job, { at: at, by: ctx.by || "", what: old.length ? "replace" : "scan", key: key, id: id, how: rec.how });
    return old.length ? { ok: true, replaced: old[0] } : { ok: true };
  }
  function moveId(job, fromKey, toKey, id, ctx) {
    ctx = ctx || {}; var at = ctx.at || now(), ix = index(job);
    // "move it here" = only here: take it off every other device that has it (after "write it anyway" it can be on two)
    [fromKey].concat(ix.byId.get(id) || []).forEach(function (k) { var f = k !== toKey && ix.dev.get(k); if (f && recsOf(f.d).some(function (r) { return r.id === id; })) { reject(f.d, id, ctx, at); settle(f.d, recsOf(f.d)); } });
    var r = scanDevice(job, toKey, id, Object.assign({}, ctx, { at: at, force: true }));
    addLog(job, { at: at, by: ctx.by || "", what: "move", key: toKey, id: id, from: fromKey });
    return r;
  }
  function skipDevice(job, key, note, ctx) {
    ctx = ctx || {}; var at = ctx.at || now(), o = index(job).dev.get(key); if (!o) return { error: "nokey" };
    o.d.skip = { note: String(note || "").trim().slice(0, 300), at: at, by: ctx.by || "" };
    addLog(job, { at: at, by: ctx.by || "", what: "skip", key: key, note: o.d.skip.note });
    return { ok: true };
  }
  function unskip(job, key, ctx) { ctx = ctx || {}; var at = ctx.at || now(), o = index(job).dev.get(key); if (!o) return; o.d.skip = { cleared: true, at: at, by: ctx.by || "" }; addLog(job, { at: at, by: ctx.by || "", what: "unskip", key: key }); }
  function clearScan(job, key, ctx) {
    ctx = ctx || {}; var at = ctx.at || now(), o = index(job).dev.get(key); if (!o) return;
    recsOf(o.d).forEach(function (r) { reject(o.d, r.id, ctx, at); }); settle(o.d, []);
    addLog(job, { at: at, by: ctx.by || "", what: "clear", key: key });
  }
  function keepId(job, key, id, ctx) { // resolve a conflict: keep this ID, the others are taken off
    ctx = ctx || {}; var at = ctx.at || now(), o = index(job).dev.get(key); if (!o) return;
    var recs = recsOf(o.d); recs.forEach(function (r) { if (r.id !== id) reject(o.d, r.id, ctx, at); }); settle(o.d, recs);
    addLog(job, { at: at, by: ctx.by || "", what: "keep", key: key, id: id });
  }
  function addExtra(job, zkey, kind, ctx) {
    ctx = ctx || {}; var at = ctx.at || now(), z = index(job).zone.get(zkey); if (!z) return null;
    var key = zkey + "/X" + rid();
    var names = { sensor: "Sensor", "switch": "Switch", relay: "Relay / power pack", other: "Other device" };
    z.devices.push({ key: key, n: "", model: names[kind] || names.other, tag: "", room: "", sl: "", kind: names[kind] ? kind : "other", extra: true, addedAt: at, addedBy: ctx.by || "" });
    addLog(job, { at: at, by: ctx.by || "", what: "extra", key: key });
    return key;
  }
  function removeExtra(job, key, ctx) { ctx = ctx || {}; var at = ctx.at || now(), o = index(job).dev.get(key); if (!o || !o.d.extra) return; o.d.removed = { at: at, by: ctx.by || "" }; addLog(job, { at: at, by: ctx.by || "", what: "remove", key: key }); }
  // undo support: a copy of some devices before a change, and putting them back (IDs that disappear are rejected so merges agree)
  function snapshot(job, keys) { var ix = index(job), s = {}; keys.forEach(function (k) { var o = ix.dev.get(k); s[k] = o ? clone(o.d) : null; }); return s; }
  function restore(job, snap, ctx) {
    ctx = ctx || {}; var at = ctx.at || now(), ix = index(job);
    Object.keys(snap).forEach(function (k) {
      var o = ix.dev.get(k), b = snap[k]; if (!o) return;
      var d = o.d;
      if (!b) { if (d.extra) d.removed = { at: at, by: ctx.by || "" }; return; }
      var nowIds = recsOf(d).map(function (r) { return r.id; }), keepIds = recsOf(b).map(function (r) { return r.id; });
      var skipNow = d.skip && !d.skip.cleared ? JSON.stringify(d.skip) : "", skipThen = b.skip && !b.skip.cleared ? JSON.stringify(b.skip) : "";
      // the readings and rejections from before the change; IDs added by the change are rejected now
      d.rej = (b.rej || []).slice(); if (!d.rej.length) delete d.rej;
      nowIds.forEach(function (id) { if (keepIds.indexOf(id) < 0) reject(d, id, ctx, at); });
      settle(d, recsOf(b));
      // the skip goes back too, with a fresh time so it also wins in a merge with a copy made in between
      if (skipNow !== skipThen) d.skip = skipThen ? Object.assign({}, b.skip, { at: at }) : { cleared: true, at: at, by: ctx.by || "" };
      if (b.removed) d.removed = clone(b.removed); else if (d.removed && d.extra) delete d.removed;
    });
    addLog(job, { at: at, by: ctx.by || "", what: "undo", key: Object.keys(snap)[0] || "" });
  }

  /* ---------- merge ----------
     Union of everything. A device scanned in only one file takes that scan; the same device with different IDs keeps both (a
     conflict, the earliest reading first); IDs rejected after they were read stay off; skips: the latest wins. Same result in any
     order, and merging the same file twice changes nothing. */
  function mergeDevice(x, y) {
    var rej = {}; (x.rej || []).concat(y.rej || []).forEach(function (r) { var k = r.id; if (!rej[k] || r.at > rej[k].at) rej[k] = r; });
    var out = clone(x);
    out.rej = Object.keys(rej).sort().map(function (k) { return rej[k]; }); if (!out.rej.length) delete out.rej;
    var sk = [x.skip, y.skip].filter(Boolean).sort(function (a, b) { return a.at < b.at ? 1 : a.at > b.at ? -1 : (JSON.stringify(a) < JSON.stringify(b) ? 1 : -1); })[0];
    if (sk) out.skip = clone(sk); else delete out.skip;
    var rm = [x.removed, y.removed].filter(Boolean).sort(function (a, b) { return a.at < b.at ? -1 : 1; })[0];
    if (rm) out.removed = clone(rm);
    ["page", "box"].forEach(function (f) { if (out[f] == null && y[f] != null) out[f] = clone(y[f]); });
    settle(out, recsOf(x).concat(recsOf(y)));
    return out;
  }
  function merge(a, b) {
    var out = clone(a), rep = { zonesAdded: 0, devicesAdded: 0, newScans: 0, newConflicts: 0, sameJob: a.id === b.id };
    var before = stats(a);
    var zi = new Map(out.zones.map(function (z) { return [z.key, z]; }));
    (b.ecys || []).forEach(function (e) { if (!out.ecys.some(function (x) { return x.key === e.key; })) out.ecys.push(clone(e)); });
    b.zones.forEach(function (zb) {
      var za = zi.get(zb.key);
      if (!za) { out.zones.push(clone(zb)); zi.set(zb.key, out.zones[out.zones.length - 1]); rep.zonesAdded++; return; }
      if (!za.img && zb.img) za.img = clone(zb.img);
      ["page", "box", "tbox"].forEach(function (f) { if (za[f] == null && zb[f] != null) za[f] = clone(zb[f]); });
      var di = new Map(za.devices.map(function (d, i) { return [d.key, i]; }));
      zb.devices.forEach(function (db) {
        if (!di.has(db.key)) { za.devices.push(clone(db)); di.set(db.key, za.devices.length - 1); rep.devicesAdded++; return; }
        var i = di.get(db.key); za.devices[i] = mergeDevice(za.devices[i], db);
      });
      // the same extra device added on two phones (same ID in the same zone): keep the first
      var ex = {}; za.devices.forEach(function (d) { if (!d.extra || d.removed || !d.scan) return; var k = d.scan.id;
        if (ex[k]) { var keep = ex[k].key < d.key ? ex[k] : d, drop = keep === d ? ex[k] : d; drop.removed = { at: drop.scan.at, by: "merge", dupOf: keep.key }; ex[k] = keep; } else ex[k] = d; });
      // extras in key order so both sides end up with the same list
      var reg = za.devices.filter(function (d) { return !d.extra; }), xs = za.devices.filter(function (d) { return d.extra; }).sort(function (p, q) { return p.key < q.key ? -1 : 1; });
      za.devices = reg.concat(xs);
    });
    var seen = {}; out.log = (a.log || []).concat(b.log || []).filter(function (e) { var k = JSON.stringify(e); if (seen[k]) return false; seen[k] = 1; return true; })
      .sort(function (p, q) { return p.at < q.at ? -1 : p.at > q.at ? 1 : 0; });
    if (out.log.length > 6000) out.log.splice(0, out.log.length - 6000);
    if (!out.source || !out.source.pages || !out.source.pages.length) out.source = clone(b.source);
    out.updatedAt = [a.updatedAt, b.updatedAt].sort().pop();
    zoneSort(out);
    var after = stats(out);
    rep.newScans = after.scanned - before.scanned; rep.newConflicts = after.conflicts - before.conflicts; rep.conflicts = after.conflicts;
    // how much of the other file lines up with this one (a different job would line up poorly)
    var keysA = new Set(); a.zones.forEach(function (z) { z.devices.forEach(function (d) { keysA.add(d.key); }); });
    var tot = 0, hit = 0; b.zones.forEach(function (z) { z.devices.forEach(function (d) { if (d.extra) return; tot++; if (keysA.has(d.key)) hit++; }); });
    rep.overlap = tot ? hit / tot : 1;
    return { job: out, report: rep };
  }
  // key = everything that matters, for "identical" checks between two copies
  function fingerprint(job) {
    var z = job.zones.map(function (z) { return [z.key, z.devices.map(function (d) { return [d.key, d.scan || null, d.conflict || null, d.skip || null, d.removed || null, (d.rej || []).map(function (r) { return r.id + "@" + r.at; }).sort()]; })]; });
    return JSON.stringify(z);
  }

  /* ---------- the sticker-data rows every other Tasky tool reads ---------- */
  var fmtAt = function (iso) { if (!iso) return ""; var d = new Date(iso); if (isNaN(d)) return String(iso); var p = function (n) { return String(n).padStart(2, "0"); };
    return d.getFullYear() + "-" + p(d.getMonth() + 1) + "-" + p(d.getDate()) + " " + p(d.getHours()) + ":" + p(d.getMinutes()); };
  function stickerRows(job) {
    var ix = index(job), rows = [], ecyName = {}; (job.ecys || []).forEach(function (e) { ecyName[e.key] = e.name; });
    job.zones.forEach(function (z) { liveDevs(z).forEach(function (d) {
      var s = status(d), notes = [];
      if (d.extra) notes.push("Extra device, not on the drawing");
      if (s === "skipped") notes.push("SKIPPED: " + d.skip.note);
      if (s === "skipnote") notes.push("Skipped (no note)");
      (d.conflict || []).forEach(function (c) { notes.push("[also read as " + c.id + " by " + (c.by || "?") + " " + fmtAt(c.at) + " - conflict, check the sticker]"); });
      if (d.scan) { var others = (ix.byId.get(d.scan.id) || []).filter(function (k) { return k !== d.key; }); if (others.length) notes.push("Same ID also scanned on " + others.map(function (k) { return where(job, k, ix); }).join(", ")); }
      if (s === "todo") notes.push("Not scanned yet");
      if (d.scan && isNla(d.scan.id)) notes.push("nLight AIR: ID = nLA (SensorView names it " + d.scan.id + "_<group>)");
      var base = { id: d.scan ? d.scan.id : "", nla: d.scan && isNla(d.scan.id) ? d.scan.id : "", by: d.scan ? d.scan.by : "", at: d.scan ? d.scan.at : "", how: d.scan ? d.scan.how : "", key: d.key, ecy: ecyName[z.ecy] || z.ecy || "" };
      if (z.net) rows.push(Object.assign({ id: base.id, bridge: "", port: "", area: "Network Devices", type: d.model, note: [z.net === "ecy" ? "Eclypse" : "Bridge"].concat(notes).join(" · "), dn: d.n || "", sl: "", photo: "", bname: z.net === "ecy" ? (d.tag || z.ecy) : z.bridge }, base, { id: base.id }));
      else rows.push(Object.assign({ id: base.id, bridge: z.bridge, port: z.port, area: z.room || z.floor || z.sheet || "", type: d.model, note: notes.join(" · "), dn: d.n || "", sl: d.sl || "", photo: "", tag: d.tag || "", floor: z.floor || "", room: d.room || "" }, base, { id: base.id }));
    }); });
    return rows;
  }
  function stickerJson(job) { return { format: "tasky-scan-stickers", v: V, note: "Tasky Scan: rows = sticker data (Device Checklist, Sticker Sheet Form, SensorView Plus, Diagnostic Reader). scanJob = the scan job, opened by the Barcode scanner and Tasky Scan.", job: job.job, exportedAt: now(), rows: stickerRows(job), scanJob: slim(job) }; }
  function slim(job) { var j = clone(job); return j; }
  // a scan job inside anything: the job itself, the sticker .json, or text of either
  function jobFromValue(v) {
    if (!v || typeof v !== "object") return null;
    if (v.format === "tasky-scan" && Array.isArray(v.zones)) return v;
    if (v.scanJob && v.scanJob.format === "tasky-scan") return v.scanJob;
    return null;
  }
  // for tools that take a scan job file: the job as standard sticker rows, or null
  function rowsFromValue(v) { var j = jobFromValue(v); return j ? stickerRows(j) : null; }
  // for the Sticker Sheet Form: the job as wiring-diagram zones (what Riser.fromPdf gives), devices carrying their scanned id
  function toRiserZones(job) {
    var zs = job.zones.filter(function (z) { return !z.net; }).map(function (z) {
      return { bridge: z.bridge, port: z.port, room: z.room, floor: z.floor, sheet: z.sheet, callout: z.callout, standalone: !!z.standalone, airPage: !!z.air,
        devices: liveDevs(z).map(function (d) { return { n: d.n, model: d.model, tag: d.tag, room: d.room, sl: d.sl, fixture: !!d.fixture, air: !!d.air, id: d.scan ? d.scan.id : "" }; }) };
    });
    var nOf = {}, names = []; job.zones.forEach(function (z) { if (z.bridge && z.ecy && z.ecy !== "ECY" && !isEcyName(z.bridge)) { nOf[bn(z.bridge)] = z.ecy; if (names.indexOf(z.ecy) < 0) names.push(z.ecy); } });
    if (names.length) { zs.necyOf = nOf; zs.necyNames = names; }
    zs.ecyCount = (job.ecys || []).length; zs.backbone = [];
    return zs;
  }

  /* ---------- small binary helpers ---------- */
  var CRC = null;
  function crc32(u8) { if (!CRC) { CRC = new Uint32Array(256); for (var n = 0; n < 256; n++) { var c = n; for (var k = 0; k < 8; k++) c = c & 1 ? 0xEDB88320 ^ (c >>> 1) : c >>> 1; CRC[n] = c >>> 0; } }
    var c2 = 0xFFFFFFFF; for (var i = 0; i < u8.length; i++) c2 = CRC[(c2 ^ u8[i]) & 255] ^ (c2 >>> 8); return (c2 ^ 0xFFFFFFFF) >>> 0; }
  function toB64(str) { var u = new TextEncoder().encode(str), s = ""; for (var i = 0; i < u.length; i += 0x8000) s += String.fromCharCode.apply(null, u.subarray(i, i + 0x8000)); return btoa(s); }
  function fromB64(b) { var s = atob(b), u = new Uint8Array(s.length); for (var i = 0; i < s.length; i++) u[i] = s.charCodeAt(i); return new TextDecoder().decode(u); }
  function latin1(u8) { var parts = [], CH = 0x8000; for (var i = 0; i < u8.length; i += CH) parts.push(String.fromCharCode.apply(null, u8.subarray(i, i + CH))); return parts.join(""); }
  function lastIndexOfBytes(u8, str) { var n = str.length, f = str.charCodeAt(0); outer: for (var i = u8.length - n; i >= 0; i--) { if (u8[i] !== f) continue; for (var k = 1; k < n; k++) if (u8[i + k] !== str.charCodeAt(k)) continue outer; return i; } return -1; }
  function indexOfBytes(u8, str, from) { var n = str.length, f = str.charCodeAt(0); outer: for (var i = from || 0; i <= u8.length - n; i++) { if (u8[i] !== f) continue; for (var k = 1; k < n; k++) if (u8[i + k] !== str.charCodeAt(k)) continue outer; return i; } return -1; }

  /* ---------- reading a scan job back out of a PDF ---------- */
  // the embedded job, or null (a wiring diagram, or any other PDF). Plain byte search: works in every tool, no PDF library.
  function jobFromPdfBytes(u8) {
    if (!(u8 instanceof Uint8Array)) u8 = new Uint8Array(u8);
    var i = lastIndexOfBytes(u8, MARK_A); if (i < 0) return null;
    var j = indexOfBytes(u8, MARK_B, i); if (j < 0) return null;
    try { var b = latin1(u8.subarray(i + MARK_A.length, j)).replace(/[^A-Za-z0-9+/=]/g, ""); var v = JSON.parse(fromB64(b)); return jobFromValue(v); } catch (e) { return null; }
  }
  // every JPEG image stream in a PDF, by CRC-32: {crc: Uint8Array}
  function jpegsFromPdf(u8) {
    var out = {}, pos = 0, s = null;
    while (true) {
      var k = indexOfBytes(u8, "stream", pos); if (k < 0) break;
      var nl = k + 6; if (u8[nl] === 13) nl++; if (u8[nl] !== 10) { pos = k + 6; continue; }
      if (u8[k - 1] === 100 /* d of endstream */) { pos = k + 6; continue; }
      var head = latin1(u8.subarray(Math.max(0, k - 700), k)), a = head.lastIndexOf("<<"), z = head.lastIndexOf(">>"), ob = head.lastIndexOf("obj");
      if (a < 0 || z < a || !/>>\s*$/.test(head)) { pos = k + 6; continue; }
      var dict = head.slice(ob >= 0 && ob < a ? ob : a);
      var L = /\/Length\s+(\d+)\b(?!\s+\d+\s+R)/.exec(dict);
      if (!L) { pos = nl + 1; continue; }
      var len = +L[1], st = nl + 1;
      if (/\/DCTDecode/.test(dict) && !/\/FlateDecode/.test(dict) && u8[st] === 0xFF && u8[st + 1] === 0xD8) { var data = u8.slice(st, st + len); out[crc32(data)] = data; }
      pos = st + len;
    }
    return out;
  }
  // open any file: {kind:"job", job, images:{zoneKey: Blob}} | {kind:"wd", bytes} | {kind:"error", message}
  async function readFile(file) {
    var name = file.name || "file", u8 = new Uint8Array(await file.arrayBuffer());
    if (/\.json$|\.txt$/i.test(name) || (u8[0] === 123 || u8[0] === 91)) {
      var v; try { v = JSON.parse(new TextDecoder().decode(u8).replace(/^﻿/, "")); } catch (e) { return { kind: "error", message: "That file is not readable JSON." }; }
      var j = jobFromValue(v); if (j) return { kind: "job", job: upgrade(j), images: {}, name: name };
      return { kind: "error", message: "That .json is not a Tasky scan job. (Sticker data from other tools has no drawing to scan on.)" };
    }
    if (u8[0] === 0x25 && u8[1] === 0x50 && u8[2] === 0x44 && u8[3] === 0x46) { // %PDF
      var job = jobFromPdfBytes(u8);
      if (!job) return { kind: "wd", bytes: u8, name: name };
      job = upgrade(job);
      var jp = jpegsFromPdf(u8), images = {};
      job.zones.forEach(function (z) { if (z.img && jp[z.img.crc]) images[z.key] = new Blob([jp[z.img.crc]], { type: "image/jpeg" }); });
      return { kind: "job", job: job, images: images, name: name, bytes: u8 };
    }
    return { kind: "error", message: "Open a wiring diagram PDF, a Tasky scan PDF, or a Tasky scan .json." };
  }
  function upgrade(job) { job = clone(job); job.v = job.v || 1; job.zones = job.zones || []; job.ecys = job.ecys || []; job.log = job.log || []; job.zones.forEach(function (z) { z.devices = z.devices || []; }); return job; }

  /* ---------- clean drawing crops from the wiring diagram (pdf.js) ---------- */
  function cropRect(job, z) {
    var pg = job.source.pages[(z.page || 1) - 1] || { w: 3456, h: 2592 };
    if (!z.box) return [0, 0, pg.w, pg.h];
    var f = fsOf(job, z.page), b = z.box;
    return [Math.max(0, b[0] - 2 * f), Math.max(0, b[1] - 6 * f), Math.min(pg.w, b[2] + 2 * f), Math.min(pg.h, b[3] + 1.5 * f)].map(function (v) { return Math.round(v * 10) / 10; });
  }
  async function renderZone(job, z, doc, opt) {
    opt = opt || {};
    if (!z.page) return null;
    var page = opt.page || await doc.getPage(z.page), r = cropRect(job, z), w = r[2] - r[0], h = r[3] - r[1];
    var maxPx = opt.maxPx || 3.0e6, s = Math.min(opt.scale || 2, Math.sqrt(maxPx / (w * h)), 4096 / Math.max(w, h));
    s = Math.round(s * 1000) / 1000;
    var vp = page.getViewport({ scale: s, offsetX: -r[0] * s, offsetY: -r[1] * s });
    var cv = document.createElement("canvas"); cv.width = Math.max(1, Math.round(w * s)); cv.height = Math.max(1, Math.round(h * s));
    var cx = cv.getContext("2d", { willReadFrequently: true }); cx.fillStyle = "#fff"; cx.fillRect(0, 0, cv.width, cv.height);
    await page.render({ canvasContext: cx, viewport: vp }).promise;
    var id = cx.getImageData(0, 0, cv.width, cv.height), p = id.data;
    for (var i = 0; i < p.length; i += 4) { var l = (p[i] * 77 + p[i + 1] * 150 + p[i + 2] * 29) >> 8; l = l > 235 ? 255 : l; p[i] = p[i + 1] = p[i + 2] = l; }
    cx.putImageData(id, 0, 0);
    var blob = await new Promise(function (res) { cv.toBlob(res, "image/jpeg", opt.quality || 0.62); });
    cv.width = cv.height = 1;
    var u8 = new Uint8Array(await blob.arrayBuffer());
    z.img = { rect: r, s: s, w: Math.round(w * s), h: Math.round(h * s), crc: crc32(u8), len: u8.length };
    return blob;
  }
  // render every zone that has no picture yet. images: {zoneKey: Blob}. onProgress(i, n)
  async function renderAll(job, doc, images, onProgress, opt) {
    var todo = job.zones.filter(function (z) { return z.page && !z.net && !images[z.key]; }), pages = {};
    for (var i = 0; i < todo.length; i++) {
      var z = todo[i]; if (onProgress) try { onProgress(i, todo.length, z); } catch (e) {}
      if (!pages[z.page]) { pages = {}; pages[z.page] = await doc.getPage(z.page); } // keep one page at a time (its drawing is reused)
      images[z.key] = await renderZone(job, z, doc, Object.assign({ page: pages[z.page] }, opt || {}));
      await sleep0();
    }
    if (onProgress) try { onProgress(todo.length, todo.length); } catch (e) {}
    return images;
  }

  /* ---------- the stamps: one layout for the screen and the PDF ---------- */
  var fsCache = new WeakMap();
  function fsOf(job, page) {
    var c = fsCache.get(job); if (!c) { c = {}; fsCache.set(job, c); }
    if (c[page] != null) return c[page];
    var hs = []; job.zones.forEach(function (z) { z.devices.forEach(function (d) { if (d.box && d.page === page) hs.push(d.box[3] - d.box[1]); }); });
    hs.sort(function (a, b) { return a - b; });
    var pw = (job.source.pages[(page || 1) - 1] || { w: 3456 }).w, f = hs.length ? hs[hs.length >> 1] / 14.7 : pw / 384;
    f = Math.max(pw / 600, Math.min(pw / 250, f));
    c[page] = f; return f;
  }
  function clip(s, n) { s = String(s || ""); return s.length > n ? s.slice(0, n - 1) + "~" : s; }
  function ascii(s) { return String(s == null ? "" : s).normalize ? String(s).normalize("NFD").replace(/[̀-ͯ]/g, "").replace(/[^\x20-\x7e]/g, "?") : String(s).replace(/[^\x20-\x7e]/g, "?"); }
  function wrapText(s, n, maxLines) { var w = String(s || "").split(/\s+/), lines = [], cur = ""; w.forEach(function (x) { if (!cur) cur = x; else if ((cur + " " + x).length <= n) cur += " " + x; else { lines.push(cur); cur = x; } }); if (cur) lines.push(cur);
    lines = lines.map(function (l) { return clip(l, n); }); if (lines.length > maxLines) { lines = lines.slice(0, maxLines); lines[maxLines - 1] = clip(lines[maxLines - 1] + " ...", n); } return lines; }
  var COL = { scanned: ["#1d7a3e", "#e9f7ee"], conflict: ["#c62828", "#fdeaea"], skipped: ["#5f6b78", "#f0f2f4"], skipnote: ["#8a96a3", "#ffffff"], dup: ["#c25e00", "#fff1e0"], extra: ["#1565c0", "#e8f1fc"], // extras are blue: found on site, not on the drawing
    on: ["#1d7a3e", "#e3f5e8"], off: ["#c62828", "#fde8e8"] }; // SensorView check (SV Plus): in the .svdb = online, not in it = offline
  // SensorView check: ix.sv(id, d) -> {on, wired} | null. A conflict counts as online when any of its IDs is in SensorView.
  function svOf(ix, d) { if (!ix || !ix.sv || !d.scan) return null; var rs = recsOf(d), hit = null; for (var i = 0; i < rs.length; i++) { var v = ix.sv(rs[i].id, d); if (v && v.on) { hit = v; hit.id = rs[i].id; break; } } return hit || { on: false }; }
  // what an extra device is, in the PDF (its kind was picked when it was added)
  var EXTRA_KIND = { sensor: "SENSOR", "switch": "SWITCH", relay: "RELAY / PACK", other: "DEVICE" };
  var extraWord = function (d) { return EXTRA_KIND[d && d.kind] || "DEVICE"; };
  // what one device's stamp says. F = the big ID font size (page units)
  function stampSpec(job, z, d, F, ix) {
    var s = status(d); if (s === "todo" || s === "removed") return null;
    var small = 0.5 * F, L = [], kind = s;
    var dupOf = d.scan ? (ix.byId.get(d.scan.id) || []).filter(function (k) { return k !== d.key; }) : [];
    var sv = svOf(ix, d), onOff = function () { if (!sv) return; kind = sv.on ? "on" : "off";
      L.push({ t: sv.on ? "ONLINE" : "OFFLINE", s: 0.8 * F, b: true }); if (sv.on) L.push({ t: "in SensorView", s: small });
      if (sv.on && sv.wired) L.push({ t: clip("WIRED TO " + ascii(sv.wired).toUpperCase(), 30), s: small, b: true }); };
    if (s === "scanned" || s === "conflict") {
      if (s === "conflict") {
        var ids = [d.scan].concat(d.conflict); L.push({ t: ids.map(function (r) { return showId(r.id); }).join(" | "), s: F, b: true });
        L.push({ t: "CONFLICT - CHECK STICKER", s: small, b: true });
        if (sv) { L.push({ t: sv.on ? "ONLINE: " + showId(sv.id) : "OFFLINE: NEITHER IN SV", s: 0.62 * F, b: true }); kind = "conflict"; }
        L.push({ t: clip(ids.map(function (r) { return ascii(r.by || "?"); }).join(" / "), 40), s: small });
      } else {
        L.push({ t: showId(d.scan.id), s: F, b: true });
        onOff();
        if (dupOf.length) { if (!sv) kind = "dup"; L.push({ t: clip("ALSO ON " + ascii(where(job, dupOf[0], ix)).toUpperCase(), 30), s: small, b: true }); }
        else if (d.extra) { if (!sv) kind = "extra"; L.push({ t: "EXTRA " + extraWord(d), s: 0.62 * F, b: true }); L.push({ t: "NOT ON THE DRAWING", s: small, b: true }); }
        L.push({ t: fmtAt(d.scan.at), s: small });
        if (d.scan.by) L.push({ t: clip(ascii(d.scan.by), 22), s: small });
      }
    } else if (s === "skipped") {
      L.push({ t: "SKIPPED", s: 0.62 * F, b: true });
      wrapText(ascii(d.skip.note), 24, 2).forEach(function (x) { L.push({ t: x, s: small }); });
      L.push({ t: clip(fmtAt(d.skip.at) + (d.skip.by ? " " + ascii(d.skip.by) : ""), 30), s: 0.44 * F });
    } else if (s === "skipnote") {
      L.push({ t: "SKIPPED - NO NOTE", s: 0.55 * F, b: true }); L.push({ t: "(does not count as done)", s: 0.44 * F });
    }
    var pad = 0.22 * F, w = 0, h = 0; L.forEach(function (l) { w = Math.max(w, l.t.length * 0.6 * l.s); h += l.s * 1.12; });
    return { kind: kind, lines: L, w: w + 2 * pad, h: h + 2 * pad, pad: pad, color: COL[kind] || COL.scanned };
  }
  var ov = function (a, b) { var x = Math.min(a[2], b[2]) - Math.max(a[0], b[0]), y = Math.min(a[3], b[3]) - Math.max(a[1], b[1]); return x > 0 && y > 0 ? x * y : 0; };
  // where every stamp on one page goes: Map(deviceKey -> {rect, anchor, spec}). Same input -> same output, on any device.
  var layCache = new WeakMap();
  // Where the drawing has ink (text, lines, symbols) on one page, from the drawing images: a grid of cells, c page units each,
  // with a summed-area table so "how many inked cells under this box" is quick. null when there are no images.
  async function inkMap(zs, images, pg, f) {
    var c = Math.max(0.35 * f, 1), nx = Math.ceil(pg.w / c), ny = Math.ceil(pg.h / c); if (nx * ny > 3e7) return null;
    var cell = new Uint8Array(nx * ny), any = false;
    for (var i = 0; i < zs.length; i++) {
      var z = zs[i], im = images[z.key];
      if ((!im || !z.img) && z.box) { // no picture: exportPdf draws a grey frame with a "(drawing not available …)" line at its top
        var mark = function (b) { for (var yb = Math.max(0, Math.floor(b[1] / c)); yb < Math.min(ny, Math.ceil(b[3] / c)); yb++) for (var xb = Math.max(0, Math.floor(b[0] / c)); xb < Math.min(nx, Math.ceil(b[2] / c)); xb++) cell[yb * nx + xb] = 1; any = true; };
        var B = z.box; mark([B[0], B[1], B[2], B[1] + 3.5 * f]); mark([B[0], B[1], B[0] + 1, B[3]]); mark([B[2] - 1, B[1], B[2], B[3]]); mark([B[0], B[3] - 1, B[2], B[3]]);
        continue;
      }
      if (typeof createImageBitmap !== "function") continue;
      var bmp; try { bmp = await createImageBitmap(im); } catch (e) { continue; }
      // read at the image's own resolution: shrinking it first loses thin lines (drawImage samples, it does not average)
      var r = z.img.rect, k0 = Math.min(1, Math.sqrt(1.6e7 / Math.max(1, bmp.width * bmp.height))), W = Math.max(1, Math.round(bmp.width * k0)), H = Math.max(1, Math.round(bmp.height * k0));
      var cv = document.createElement("canvas"); cv.width = W; cv.height = H; var g = cv.getContext("2d", { willReadFrequently: true });
      g.fillStyle = "#fff"; g.fillRect(0, 0, W, H); g.drawImage(bmp, 0, 0, W, H); if (bmp.close) bmp.close();
      var px = g.getImageData(0, 0, W, H).data, sx = (r[2] - r[0]) / W, sy = (r[3] - r[1]) / H;
      for (var y = 0; y < H; y++) for (var x = 0; x < W; x++) { var j = (y * W + x) * 4;
        if (px[j] * 0.3 + px[j + 1] * 0.59 + px[j + 2] * 0.11 < 228) { var cx = Math.floor((r[0] + (x + 0.5) * sx) / c), cy = Math.floor((r[1] + (y + 0.5) * sy) / c); if (cx >= 0 && cy >= 0 && cx < nx && cy < ny) { cell[cy * nx + cx] = 1; any = true; } } }
      await sleep0();
    }
    if (!any) return null;
    // a cell next to ink counts as ink too: an ID box keeps a little clear paper around every line and letter
    var dil = new Uint8Array(nx * ny);
    for (var y2 = 0; y2 < ny; y2++) for (var x2 = 0; x2 < nx; x2++) if (cell[y2 * nx + x2])
      for (var dy = -1; dy <= 1; dy++) for (var dx = -1; dx <= 1; dx++) { var yy2 = y2 + dy, xx2 = x2 + dx; if (yy2 >= 0 && xx2 >= 0 && yy2 < ny && xx2 < nx) dil[yy2 * nx + xx2] = 1; }
    cell = dil;
    var S = new Int32Array((nx + 1) * (ny + 1));
    for (var yy = 0; yy < ny; yy++) { var row = 0; for (var xx = 0; xx < nx; xx++) { row += cell[yy * nx + xx]; S[(yy + 1) * (nx + 1) + xx + 1] = S[yy * (nx + 1) + xx + 1] + row; } }
    return { c: c, nx: nx, ny: ny, count: function (b) { // inked cells under box b (page units)
      var e = 0.05 * c, x0 = Math.max(0, Math.floor((b[0] + e) / c)), y0 = Math.max(0, Math.floor((b[1] + e) / c)), x1 = Math.min(nx, Math.ceil((b[2] - e) / c)), y1 = Math.min(ny, Math.ceil((b[3] - e) / c));
      if (x1 <= x0 || y1 <= y0) return 0; var W1 = nx + 1; return S[y1 * W1 + x1] - S[y0 * W1 + x1] - S[y1 * W1 + x0] + S[y0 * W1 + x0]; } };
  }
  function layoutPage(job, page, ix, ink, keepOut) {
    ix = ix || index(job);
    var f = fsOf(job, page), F = 2.2 * f, g = 0.45 * f, pg = job.source.pages[(page || 1) - 1] || { w: 1e5, h: 1e5 };
    var zones = job.zones.filter(function (z) { return z.page === page && !z.net; });
    var boxes = []; zones.forEach(function (z) { z.devices.forEach(function (d) { if (d.box && !d.removed) boxes.push(d.box); }); });
    // drawing text an ID box must not cover: each one-line's title ("1ST FLOOR A Port 1 - LOADING AREA 115", the floor line).
    // Jobs read before the title was kept: the band under the devices, where the title sits on these drawings.
    var texts = []; zones.forEach(function (z) {
      if (z.tbox) { texts.push(z.tbox); return; }
      if (!z.box) return; var ds = z.devices.filter(function (d) { return d.box && !d.removed && !d.extra; }); if (!ds.length) return;
      var bot = Math.max.apply(null, ds.map(function (d) { return d.box[3]; }));
      if (z.box[3] - bot > 0.5 * f) texts.push([z.box[0], bot + 0.4 * f, z.box[2], z.box[3]]);
    });
    var placed = (keepOut || []).slice(), out = new Map(); // keepOut: the page's header bar
    zones.forEach(function (z) {
      var real = z.devices.filter(function (d) { return d.box && !d.removed; }), last = real[real.length - 1], ext = 0;
      z.devices.forEach(function (d) {
        if (d.removed) return;
        var anchor = d.box, virt = false;
        if (!anchor) { if (!d.extra || !z.box) return; // an extra device: a box ("+ SENSOR") after the last device of its one-line
          var sz = 5 * f, sw = 9 * f, x0 = (last ? last.box[2] : z.box[0]) + 3 * f + ext * (sw + 11 * f), y0 = last ? (last.box[1] + last.box[3]) / 2 - sz / 2 : z.box[1] + 2 * f; ext++;
          if (x0 + sw > pg.w - 2) { x0 = pg.w - sw - 2 - (ext - 1) * 3; }
          anchor = [x0, y0, x0 + sw, y0 + sz]; virt = true; boxes.push(anchor); }
        var spec = stampSpec(job, z, d, F, ix); if (!spec) { if (virt) out.set(d.key, { anchor: anchor, virt: true, spec: null, d: d }); return; }
        var w = spec.w, h = spec.h, cx = (anchor[0] + anchor[2]) / 2, cy = (anchor[1] + anchor[3]) / 2;
        var C = [[cx - w / 2, anchor[3] + g], [cx - w / 2, anchor[1] - g - h], [cx - w / 2, anchor[3] + 2 * g + h], [cx - w / 2, anchor[1] - 2 * g - 2 * h],
          [anchor[2] + g, cy - h / 2], [anchor[0] - g - w, cy - h / 2], [cx - w - g / 2, anchor[3] + g], [cx + g / 2, anchor[3] + g],
          [cx - w / 2, anchor[3] + 3 * g + 2 * h], [cx - w / 2, anchor[1] - 3 * g - 3 * h]];
        var best = null;
        if (ink) { // with the drawing's ink known: the closest spot with no ink and no other ID box, stepping outwards from the device
          var cc = ink.c * ink.c, clampR = function (x, y) { x = Math.max(2, Math.min(pg.w - w - 2, x)); y = Math.max(2, Math.min(pg.h - h - 2, y)); return [x, y, x + w, y + h]; };
          for (var k = 0; k < 48 && !(best && best.clean); k++) {
            var gp = g * (1 + 0.7 * k), xs = [cx - w / 2, anchor[0], anchor[2] - w, cx - w / 2 - 0.8 * w, cx - w / 2 + 0.8 * w], ys = [cy - h / 2, anchor[1], anchor[3] - h, cy - h / 2 - 0.8 * h, cy - h / 2 + 0.8 * h];
            var R = [];
            xs.forEach(function (x) { R.push(clampR(x, anchor[3] + gp)); R.push(clampR(x, anchor[1] - gp - h)); });
            ys.forEach(function (y) { R.push(clampR(anchor[2] + gp, y)); R.push(clampR(anchor[0] - gp - w, y)); });
            for (var q = 0; q < R.length; q++) {
              var rr = R[q], hit = ink.count(rr), clash = 0;
              placed.forEach(function (p) { clash += ov(rr, p); });
              boxes.forEach(function (b) { if (b === anchor || (b[0] === anchor[0] && b[1] === anchor[1])) return; clash += ov(rr, b) * 0.05; });
              if (ov(rr, anchor) > 0) clash += ov(rr, anchor);
              var s2 = hit * 10 + clash / cc * 10 + gp / ink.c * 0.05 + q * 1e-4;
              if (!best || s2 < best.sc) best = { r: rr, sc: s2, clean: hit === 0 && clash < 1e-6 };
              if (best.clean) break;
            }
          }
        }
        for (var i = 0; i < C.length && !ink; i++) {
          var x = Math.max(2, Math.min(pg.w - w - 2, C[i][0])), y = Math.max(2, Math.min(pg.h - h - 2, C[i][1])), r = [x, y, x + w, y + h], sc = i * 1e-3;
          placed.forEach(function (p) { sc += ov(r, p) * 10; });
          boxes.forEach(function (b) { if (b === anchor || (b[0] === anchor[0] && b[1] === anchor[1])) return; sc += ov(r, b); });
          texts.forEach(function (t) { sc += ov(r, t) * 3; });
          if (!best || sc < best.sc) best = { r: r, sc: sc };
          if (sc < 1) break;
        }
        placed.push(best.r);
        out.set(d.key, { rect: best.r.map(function (v) { return Math.round(v * 100) / 100; }), anchor: anchor, virt: virt, spec: spec, d: d });
      });
    });
    return out;
  }

  /* ---------- the scan PDF ---------- */
  function jsPDFCtor() { return (root.jspdf && root.jspdf.jsPDF) || root.jsPDF; }
  var hex = function (c) { return [parseInt(c.slice(1, 3), 16), parseInt(c.slice(3, 5), 16), parseInt(c.slice(5, 7), 16)]; };
  function drawStamp(doc, L, f) {
    var sp = L.spec, r = L.rect, a = L.anchor, c = hex(sp.color[0]), bg = hex(sp.color[1]);
    // leader from the stamp to the device, the device outlined
    doc.setDrawColor(c[0], c[1], c[2]); doc.setLineWidth(Math.max(0.6, 0.18 * f));
    if (sp.kind === "skipnote" || sp.kind === "skipped") doc.setLineDashPattern([1.2 * f, 0.8 * f], 0);
    doc.rect(a[0], a[1], a[2] - a[0], a[3] - a[1], "S");
    var ax = Math.max(a[0], Math.min(a[2], (r[0] + r[2]) / 2)), ay = r[1] >= a[3] ? a[3] : r[3] <= a[1] ? a[1] : (a[1] + a[3]) / 2;
    var sx = Math.max(r[0], Math.min(r[2], ax)), sy = r[1] >= a[3] ? r[1] : r[3] <= a[1] ? r[3] : (r[1] + r[3]) / 2;
    if (Math.hypot(ax - sx, ay - sy) > 0.5) doc.line(ax, ay, sx, sy);
    doc.setLineDashPattern([], 0);
    doc.setFillColor(bg[0], bg[1], bg[2]); doc.setLineWidth(Math.max(0.8, (sp.kind === "conflict" ? 0.4 : 0.26) * f));
    if (sp.kind === "skipnote") doc.setLineDashPattern([1.2 * f, 0.8 * f], 0);
    doc.rect(r[0], r[1], r[2] - r[0], r[3] - r[1], "FD"); doc.setLineDashPattern([], 0);
    var y = r[1] + sp.pad;
    sp.lines.forEach(function (l, i) {
      doc.setFont("courier", l.b ? "bold" : "normal"); doc.setFontSize(l.s);
      var col = i === 0 || l.b ? c : [40, 46, 54]; doc.setTextColor(col[0], col[1], col[2]);
      doc.text(l.t, r[0] + sp.pad, y + l.s * 0.86); y += l.s * 1.12;
    });
    if (L.virt) extraBox(doc, a, L.d, c, f);
  }
  // the box that stands in for an extra device on the drawing: "+ SENSOR" (blue), dashed until it is scanned
  function extraBox(doc, a, d, c, f) {
    c = c || hex(COL.extra[0]); var bg = hex(COL.extra[1]), w = a[2] - a[0], h = a[3] - a[1], word = extraWord(d).replace(" / PACK", "");
    doc.setDrawColor(c[0], c[1], c[2]); doc.setFillColor(bg[0], bg[1], bg[2]); doc.setLineWidth(Math.max(0.6, 0.2 * f));
    if (!(d && d.scan)) doc.setLineDashPattern([f, f], 0);
    doc.rect(a[0], a[1], w, h, "FD"); doc.setLineDashPattern([], 0);
    doc.setFont("helvetica", "bold"); doc.setTextColor(c[0], c[1], c[2]);
    var s1 = Math.min(1.7 * f, h * 0.38, (w * 0.8) / (7 * 0.62)), s2 = Math.min(1.5 * f, (w * 0.9) / Math.max(1, word.length * 0.62));
    doc.setFontSize(s1); doc.text("+ EXTRA", a[0] + w / 2, a[1] + h * 0.42, { align: "center" });
    doc.setFontSize(s2); doc.text(word, a[0] + w / 2, a[1] + h * 0.82, { align: "center" });
  }
  // SensorView check counts for some one-lines: scanned devices online / offline, devices not scanned (or skipped)
  function svCount(zs, ix) { var c = { on: 0, off: 0, todo: 0 }; zs.forEach(function (z) { liveDevs(z).forEach(function (d) { var v = svOf(ix, d); if (!v) { if (!d.extra) c.todo++; } else if (v.on) c.on++; else c.off++; }); }); return c; }
  // job + clean crops -> the scan PDF (Blob). opt: {by, title, onProgress(text, fraction), sv(id, d) -> {on, wired} (SV Plus's online / offline copy)}
  async function exportPdf(job, images, opt) {
    opt = opt || {}; var J = jsPDFCtor(); if (!J) throw new Error("The PDF writer (jsPDF) is not loaded.");
    var say = function (m, fr) { if (opt.onProgress) try { opt.onProgress(m, fr); } catch (e) {} };
    var ix = index(job), st = stats(job), stamp = fmtAt(now()), by = ascii(opt.by || "");
    ix.sv = typeof opt.sv === "function" ? opt.sv : null; // SV Plus: every scanned ID marked ONLINE (in the .svdb) or OFFLINE
    var pages = []; job.zones.forEach(function (z) { if (z.page && !z.net && pages.indexOf(z.page) < 0) pages.push(z.page); }); pages.sort(function (a, b) { return a - b; });
    var doc = null, first = true;
    var newPage = function (w, h) { var o = w > h ? "l" : "p"; if (first) { doc = new J({ unit: "pt", format: [w, h], orientation: o, compress: true }); first = false; } else doc.addPage([w, h], o); };
    for (var pi = 0; pi < pages.length; pi++) {
      var p = pages[pi], pg = job.source.pages[p - 1] || { w: 3456, h: 2592 }, f = fsOf(job, p);
      say("Drawing riser page " + (pi + 1) + " of " + pages.length, pi / (pages.length + 2));
      newPage(pg.w, pg.h);
      var zs = job.zones.filter(function (z) { return z.page === p && !z.net; });
      for (var zi = 0; zi < zs.length; zi++) {
        var z = zs[zi], im = images[z.key];
        if (im && z.img) { var u8 = new Uint8Array(await im.arrayBuffer()), r = z.img.rect; doc.addImage(u8, "JPEG", r[0], r[1], r[2] - r[0], r[3] - r[1], "z" + z.img.crc, "NONE"); }
        else if (z.box) { doc.setDrawColor(150); doc.setLineWidth(1); doc.rect(z.box[0], z.box[1], z.box[2] - z.box[0], z.box[3] - z.box[1], "S"); doc.setFont("helvetica", "normal"); doc.setFontSize(2 * f); doc.setTextColor(90); doc.text(ascii(zoneTitle(z)) + " (drawing not available in this file)", z.box[0] + f, z.box[1] + 2.5 * f); }
      }
      say("Finding blank spots for the IDs on page " + (pi + 1), (pi + 0.5) / (pages.length + 2));
      var ink = null; try { ink = await inkMap(zs, images, pg, f); } catch (e) { ink = null; }
      // the header line goes in a corner with no drawing under it (top left when it is blank, as before)
      var hs = 1.6 * f, ps = stats(job, zs), pc = ix.sv ? svCount(zs, ix) : null;
      var txt = pc ? ascii(job.job) + "  -  page " + p + "  -  SensorView check: " + pc.on + " online, " + pc.off + " offline" + (pc.todo ? ", " + pc.todo + " not scanned" : "") + " on this page  -  " + stamp + (by ? " by " + by : "") + "  -  Tasky lite SV Plus"
        : ascii(job.job) + "  -  page " + p + "  -  " + ps.done + " of " + ps.total + " done on this page  -  job " + st.pct + "% done  -  exported " + stamp + (by ? " by " + by : "") + "  -  Tasky Scan";
      doc.setFont("helvetica", "bold"); doc.setFontSize(hs); var tw = doc.getTextWidth(txt), hw = tw + hs, hh = hs * 1.6;
      var corners = [[4, 4], [4, pg.h - hh - 4], [pg.w - hw - 4, 4], [pg.w - hw - 4, pg.h - hh - 4]], hb = null;
      for (var ci = 0; ci < corners.length; ci++) { var hr = [corners[ci][0], corners[ci][1], corners[ci][0] + hw, corners[ci][1] + hh], n0 = ink ? ink.count(hr) : 0; if (!hb || n0 < hb.n) hb = { r: hr, n: n0 }; if (!n0) break; }
      var lay = layoutPage(job, p, ix, ink, [hb.r]);
      lay.forEach(function (L) { if (L.virt && !L.spec) extraBox(doc, L.anchor, L.d, null, f); });
      lay.forEach(function (L) { if (L.spec) drawStamp(doc, L, f); });
      // header line
      doc.setFont("helvetica", "bold"); doc.setFontSize(hs);
      doc.setFillColor(255, 255, 255); doc.setDrawColor(29, 40, 51); doc.setLineWidth(0.6); doc.rect(hb.r[0], hb.r[1], hw, hh, "FD"); doc.setTextColor(29, 40, 51); doc.text(txt, hb.r[0] + hs / 2, hb.r[1] + hs * 1.15);
      await sleep0();
    }
    say("Writing the device table", pages.length / (pages.length + 2));
    tablePages(job, ix, st, { newPage: newPage, get doc() { return doc; } }, stamp, by);
    var json = JSON.stringify(job);
    doc.setProperties({ title: ascii(job.job) + (ix.sv ? " - online / offline (SensorView check)" : " - Tasky Scan"), subject: "Tasky Scan job: " + st.done + " of " + st.total + " devices done (" + st.pct + "%)", keywords: "tasky-scan v" + V, creator: "Tasky lite / Tasky Scan" });
    doc.addMetadata(MARK_A + toB64(json) + MARK_B, "https://tasky.local/scan/1");
    say("Saving", 1);
    return doc.output("blob");
  }
  function tablePages(job, ix, st, P, stamp, by) {
    var W = 792, H = 612, M = 30, doc;
    P.newPage(W, H); doc = P.doc;
    var y = M, line = function (txt, size, bold, col) { doc.setFont("helvetica", bold ? "bold" : "normal"); doc.setFontSize(size); var c = col || [24, 33, 43]; doc.setTextColor(c[0], c[1], c[2]);
      doc.splitTextToSize(ascii(txt), W - 2 * M).forEach(function (l) { if (y > H - M - size) { P.newPage(W, H); doc = P.doc; y = M; doc.setFont("helvetica", bold ? "bold" : "normal"); doc.setFontSize(size); doc.setTextColor(c[0], c[1], c[2]); } doc.text(l, M, y + size); y += size * 1.45; }); };
    var ecyName = {}; (job.ecys || []).forEach(function (e) { ecyName[e.key] = e.name; });
    line(job.job + (ix.sv ? " - online / offline (SensorView check)" : " - barcode scan summary"), 18, true);
    line("Exported " + stamp + (by ? " by " + by : "") + " - wiring diagram: " + (job.source.name || "?") + " - job started " + fmtAt(job.createdAt), 9, false, [93, 107, 122]);
    y += 4;
    if (ix.sv) { // SV Plus: the scanned IDs checked against the SensorView database(s)
      var tc = svCount(job.zones, ix);
      line(tc.on + " online, " + tc.off + " offline (" + (tc.on + tc.off) + " scanned devices checked against SensorView)", 13, true, tc.off ? [198, 40, 40] : [29, 122, 62]);
      line("Online = the scanned ID is in the SensorView database (.svdb). Offline = it is not. " + (tc.todo ? tc.todo + " device" + (tc.todo > 1 ? "s on the drawing were" : " on the drawing was") + " not scanned (or skipped), so they could not be checked." : ""), 9.5);
      var offs = []; job.zones.forEach(function (z) { var ds = liveDevs(z).filter(function (d) { var v = svOf(ix, d); return v && !v.on; }); if (ds.length) offs.push({ z: z, ds: ds }); });
      if (offs.length) { y += 4; line("OFFLINE, port by port:", 11, true, [198, 40, 40]);
        offs.forEach(function (o) { line("  " + (ecyName[o.z.ecy] || o.z.ecy || "Standalone") + "  >  " + zoneTitle(o.z) + ":  " + o.ds.map(function (d) { return [d.model || d.tag || (d.extra ? "extra " + extraWord(d).toLowerCase() : ""), d.n ? "#" + d.n : "", recsOf(d).map(function (r) { return showId(r.id); }).join(" / ")].filter(Boolean).join(" "); }).join(",  "), 8.5, false, [198, 40, 40]); }); }
      y += 4;
    }
    line(st.pct + "% done: " + st.done + " of " + st.total + " devices on the risers (" + st.scanned + " scanned, " + st.skipped + " skipped with a note)", 13, true, st.pct >= 100 ? [29, 122, 62] : [24, 33, 43]);
    line("Left to scan: " + st.left.sensor + " sensors, " + st["left"]["switch"] + " switches, " + st.left.relay + " relays / packs, " + st.left.other + " other (bridges, Eclypses, power supplies, fixtures...)", 10);
    if (st.skipNoNote) line(st.skipNoNote + " skipped without a note (they do not count as done)", 10, false, [138, 93, 0]);
    if (st.extras) line(st.extras + " extra device" + (st.extras > 1 ? "s" : "") + " found that are not on the drawing", 10);
    var conf = [], dup = [], who = {};
    job.zones.forEach(function (z) { liveDevs(z).forEach(function (d) {
      if (d.conflict && d.conflict.length) conf.push(where(job, d.key, ix) + ": " + [d.scan].concat(d.conflict).map(function (r) { return showId(r.id) + " (" + (r.by || "?") + ", " + fmtAt(r.at) + ")"; }).join("  vs  "));
      if (d.scan) { var o = (ix.byId.get(d.scan.id) || []); if (o.length > 1 && o[0] === d.key) dup.push(showId(d.scan.id) + " is on " + o.map(function (k) { return where(job, k, ix); }).join(" and ")); }
      recsOf(d).forEach(function (r) { var k = r.by || "(no name)"; who[k] = (who[k] || 0) + 1; });
    }); });
    if (conf.length) { y += 4; line("CONFLICTS: " + conf.length + " device" + (conf.length > 1 ? "s were" : " was") + " scanned with two different IDs. Check the sticker on site and keep the right one.", 11, true, [198, 40, 40]); conf.slice(0, 18).forEach(function (c) { line("  " + c, 8.5, false, [198, 40, 40]); }); if (conf.length > 18) line("  ... and " + (conf.length - 18) + " more (see the table)", 8.5, false, [198, 40, 40]); }
    if (dup.length) { y += 4; line("SAME ID ON TWO DEVICES: " + dup.length, 11, true, [194, 94, 0]); dup.slice(0, 10).forEach(function (c) { line("  " + c, 8.5, false, [194, 94, 0]); }); }
    var wk = Object.keys(who); if (wk.length) { y += 4; line("Scanned by: " + wk.map(function (k) { return k + " (" + who[k] + ")"; }).join(", "), 9); }
    y += 4; if (ix.sv) line("How to read the drawings: green box = ONLINE (the scanned ID is in SensorView), red box = OFFLINE (it is not), each with the date, time and who scanned it; \"WIRED TO\" = SensorView has the device on another bridge / port than drawn; red CONFLICT = two different IDs were scanned for one device (the one SensorView has is named); grey = skipped (with the note); devices with no box were not scanned. The scan job is inside this PDF too: it opens in the Barcode scanner, Tasky Scan and SV Plus.", 8.5, false, [93, 107, 122]);
    else line("How to read the drawings: green box = scanned ID with date, time and who scanned it; red box = CONFLICT (two different IDs for one device, both shown); orange = the same ID is also on another device; grey = skipped (with the note). The whole scan job is inside this PDF: open it in the Tasky lite Barcode scanner or Tasky Scan to continue.", 8.5, false, [93, 107, 122]);
    // the device table
    var cols = [["Eclypse", 44], ["Bridge", 40], ["Port", 26], ["Room", 112], ["Model", 92], ["Tag", 34], ["#", 26], ["ID", 52], ["Scanned by", 70], ["Date / time", 62], ["Status / notes", 174]];
    var x0 = M, rowH = 11.2, hdr = function () { doc.setFillColor(29, 40, 51); doc.rect(x0, y, W - 2 * M, rowH + 2, "F"); doc.setFont("helvetica", "bold"); doc.setFontSize(7.5); doc.setTextColor(255, 255, 255); var x = x0 + 2; cols.forEach(function (c) { doc.text(c[0], x, y + 8.6); x += c[1]; }); y += rowH + 3; };
    var fit = function (s, w) { s = ascii(s); while (s.length > 1 && doc.getTextWidth(s) > w - 3) s = s.slice(0, -2) + "~"; return s; };
    y += 8; if (y > H - 80) { P.newPage(W, H); doc = P.doc; y = M; }
    line("Every device", 12, true); hdr();
    var lastZ = null;
    job.zones.forEach(function (z) { liveDevs(z).forEach(function (d) {
      if (y > H - M - rowH) { P.newPage(W, H); doc = P.doc; y = M; hdr(); }
      if (lastZ !== z) { lastZ = z; doc.setFillColor(232, 236, 241); doc.rect(x0, y - 0.5, W - 2 * M, rowH, "F"); doc.setFont("helvetica", "bold"); doc.setFontSize(7.5); doc.setTextColor(24, 33, 43); doc.text(fit((ecyName[z.ecy] || z.ecy || "Standalone") + "  >  " + zoneTitle(z) + (z.floor ? "  (" + z.floor + ")" : ""), W - 2 * M), x0 + 2, y + 7.6); y += rowH;
        if (y > H - M - rowH) { P.newPage(W, H); doc = P.doc; y = M; hdr(); } }
      var s = status(d), r0 = d.scan, notes = [], sv = svOf(ix, d);
      if (sv) notes.push(sv.on ? "ONLINE" + (s === "conflict" ? " (" + showId(sv.id) + ")" : "") + (sv.wired ? ", wired to " + sv.wired : "") : "OFFLINE");
      if (s === "conflict") notes.push("CONFLICT: also " + d.conflict.map(function (c) { return c.id + " (" + (c.by || "?") + " " + fmtAt(c.at) + ")"; }).join(", "));
      if (s === "skipped") notes.push("SKIPPED: " + d.skip.note + " (" + (d.skip.by || "?") + " " + fmtAt(d.skip.at) + ")");
      if (s === "skipnote") notes.push("Skipped, no note (not done)");
      if (s === "todo") notes.push("not scanned");
      if (d.extra) notes.push("EXTRA, not on the drawing");
      if (r0 && (ix.byId.get(r0.id) || []).length > 1) notes.push("Same ID also on " + ix.byId.get(r0.id).filter(function (k) { return k !== d.key; }).map(function (k) { return where(job, k, ix); }).join(", "));
      if (r0 && r0.how && s !== "todo") notes.push("(" + r0.how + ")");
      var vals = [ecyName[z.ecy] || z.ecy || "", z.net === "ecy" ? "" : z.bridge, z.port, d.room || z.room || z.floor || "", d.model, d.tag, d.n, r0 ? showId(r0.id) : "", r0 ? r0.by : "", r0 ? fmtAt(r0.at) : "", notes.join(" ")];
      var col = s === "conflict" || (sv && !sv.on) ? [198, 40, 40] : sv && sv.on ? [29, 122, 62] : s === "todo" || s === "skipnote" ? [120, 130, 140] : [24, 33, 43];
      var x = x0 + 2; doc.setFontSize(7.2);
      vals.forEach(function (v, i) { doc.setFont(i === 7 ? "courier" : "helvetica", i === 7 ? "bold" : "normal"); doc.setTextColor(col[0], col[1], col[2]); doc.text(fit(v, cols[i][1]), x, y + 7.8); x += cols[i][1]; });
      doc.setDrawColor(220); doc.setLineWidth(0.3); doc.line(x0, y + rowH - 0.5, W - M, y + rowH - 0.5);
      y += rowH;
    }); });
  }

  /* ---------- sounds (WebAudio) ---------- */
  var AC = null, muted = false;
  function ac() { if (!AC) { try { AC = new (root.AudioContext || root.webkitAudioContext)(); } catch (e) { AC = null; } } if (AC && AC.state === "suspended") try { AC.resume(); } catch (e) {} return AC; }
  function tone(freq, dur, at, type, vol) { var a = ac(); if (!a || muted) return; var o = a.createOscillator(), g = a.createGain(), t0 = a.currentTime + (at || 0);
    o.type = type || "sine"; o.frequency.value = freq; g.gain.setValueAtTime(0.0001, t0); g.gain.exponentialRampToValueAtTime(vol || 0.25, t0 + 0.01); g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    o.connect(g); g.connect(a.destination); o.start(t0); o.stop(t0 + dur + 0.02); }
  var vib = function (p) { try { if (navigator.vibrate) navigator.vibrate(p); } catch (e) {} };
  var Sound = {
    unlock: function () { ac(); },
    good: function () { tone(1760, 0.09); vib(40); },
    bad: function () { tone(140, 0.35, 0, "square", 0.18); vib([90, 60, 90]); },
    done: function () { tone(1320, 0.1); tone(1760, 0.14, 0.15); vib([40, 60, 40]); },
    setMuted: function (v) { muted = !!v; }, get muted() { return muted; }
  };

  /* ---------- USB barcode scanners (they type fast and press Enter) ----------
     onScan(text) for a burst of keys ending in Enter (or a long fast burst); onKey(event) for a single key pressed by a person
     (a short wait tells the two apart, so the A in a scanned ID never triggers the A shortcut). Keys typed into inputs are left alone. */
  function wedge(onScan, onKey, opt) {
    opt = opt || {}; var buf = [], timer = null, GAP = opt.gap || 45;
    var flush = function () { timer = null; var b = buf; buf = []; if (!b.length) return;
      var txt = b.map(function (x) { return x.k; }).join(""), fast = b.length > 1 && (b[b.length - 1].t - b[0].t) / (b.length - 1) < GAP;
      if (b.length >= 8 && fast) onScan(txt.trim()); else b.forEach(function (x) { onKey(x.e); }); };
    var h = function (e) {
      var tg = e.target, typing = tg && (tg.tagName === "INPUT" || tg.tagName === "TEXTAREA" || tg.tagName === "SELECT" || tg.isContentEditable);
      if (typing || e.ctrlKey || e.metaKey || e.altKey || (opt.enabled && !opt.enabled())) return;
      var tm = performance.now();
      if (e.key === "Enter") { e.preventDefault(); var b = buf; buf = []; clearTimeout(timer); timer = null;
        if (b.length >= 4) { onScan(b.map(function (x) { return x.k; }).join("").trim()); return; } b.forEach(function (x) { onKey(x.e); }); onKey(e); return; }
      if (e.key.length === 1 || e.key === "Backspace" || e.key === "Escape" || e.key === "Tab" || /^Arrow/.test(e.key)) {
        if (e.key.length !== 1) { if (buf.length) { clearTimeout(timer); flush(); } onKey(e); return; }
        if (buf.length && tm - buf[buf.length - 1].t > 250) { clearTimeout(timer); flush(); }
        e.preventDefault(); buf.push({ k: e.key, t: tm, e: { key: e.key, code: e.code, shiftKey: e.shiftKey, preventDefault: function () {}, target: e.target } });
        clearTimeout(timer); timer = setTimeout(flush, Math.max(90, GAP * 2.2));
      }
    };
    document.addEventListener("keydown", h, true);
    return function () { document.removeEventListener("keydown", h, true); };
  }

  /* ---------- reading codes from photos (same tiling idea as the Checklist's photo reader) ---------- */
  var zxR = null, zxH = null, native = null;
  function zx() { if (zxR || !root.ZXing) return zxR; var Z = root.ZXing; zxH = new Map(); zxH.set(Z.DecodeHintType.POSSIBLE_FORMATS, [Z.BarcodeFormat.QR_CODE, Z.BarcodeFormat.CODE_128, Z.BarcodeFormat.CODE_39, Z.BarcodeFormat.DATA_MATRIX]); zxH.set(Z.DecodeHintType.TRY_HARDER, true); zxR = new Z.MultiFormatReader(); zxR.setHints(zxH); return zxR; }
  async function nativeDetector() { if (native !== null) return native; native = false;
    try { if ("BarcodeDetector" in root) { var have = await root.BarcodeDetector.getSupportedFormats(), want = ["qr_code", "code_128", "code_39", "data_matrix"].filter(function (f) { return have.indexOf(f) >= 0; }); if (want.indexOf("qr_code") >= 0 || want.indexOf("code_128") >= 0) native = new root.BarcodeDetector({ formats: want }); } } catch (e) { native = false; }
    return native; }
  function zxDecodeAll(ctx, w, h, maxN) {
    var Z = root.ZXing, out = []; if (!zx()) return out;
    for (var pass = 0; pass < (maxN || 8); pass++) {
      var px = ctx.getImageData(0, 0, w, h).data, lum = new Uint8ClampedArray(w * h);
      for (var i = 0, j = 0; i < lum.length; i++, j += 4) lum[i] = (px[j] * 77 + px[j + 1] * 150 + px[j + 2] * 29) >> 8;
      var r = null; try { r = zxR.decode(new Z.BinaryBitmap(new Z.HybridBinarizer(new Z.RGBLuminanceSource(lum, w, h))), zxH); } catch (e) {}
      if (!r) break;
      var pts = r.getResultPoints() || []; out.push({ text: r.getText(), pts: pts.map(function (q) { return [q.getX(), q.getY()]; }) });
      if (!pts.length) break;
      var X = pts.map(function (q) { return q.getX(); }), Y = pts.map(function (q) { return q.getY(); }), x0 = Math.min.apply(null, X), x1 = Math.max.apply(null, X), y0 = Math.min.apply(null, Y), y1 = Math.max.apply(null, Y);
      var sz = Math.max(x1 - x0, y1 - y0, 20), pad = sz * (pts.length <= 2 ? 0.3 : 0.18); ctx.fillStyle = "#fff"; ctx.fillRect(x0 - pad, y0 - pad, x1 - x0 + 2 * pad, y1 - y0 + 2 * pad);
    }
    return out;
  }
  // every device ID in a photo: [{id, x, y, w, h}] (pixels of the photo; w/h = rough size of the code). Other codes: [{text,...}]
  async function scanPhoto(bitmap, onProgress, opt) {
    opt = opt || {}; var W = bitmap.width, H = bitmap.height, hits = new Map(), other = [];
    var add = function (text, cx, cy, sz) { var p = parseCode(text); if (p.id) { if (!hits.has(p.id)) hits.set(p.id, { id: p.id, x: cx, y: cy, size: sz || 0, text: text }); } else if (other.length < 50 && !other.some(function (o) { return o.text === text; })) other.push({ text: text, x: cx, y: cy, why: p.message }); };
    var det = await nativeDetector(), c = document.createElement("canvas"), ctx = c.getContext("2d", { willReadFrequently: true });
    if (det) { try { (await det.detect(bitmap)).forEach(function (r) { var b = r.boundingBox; add(r.rawValue, b.x + b.width / 2, b.y + b.height / 2, Math.max(b.width, b.height)); }); } catch (e) {} }
    if (!det && !zx()) return { ids: [], other: [] };
    var k = Math.max(W, H) / 2016, jobs = [], whole = Math.min(4, 2400 / Math.max(W, H));
    // the whole picture: shrunk to about a phone-camera frame (a close-up of one sticker), and blown up when it is small
    jobs.push({ x: 0, y: 0, tw: W, th: H, scales: [Math.min(1, 1600 / Math.max(W, H))] });
    if (whole >= 1.2) jobs.push({ x: 0, y: 0, tw: W, th: H, scales: [whole] });
    if (!opt.quick) {
      // big tiles (codes a few hundred pixels wide), then the small ones for a whole sticker sheet
      var sets = det ? [[1000, 600, 1], [700, 500]] : [[1000, 600, 1], [480, 320], [300, 200]];
      sets.forEach(function (sd) {
        var tile = Math.max(Math.round(sd[0] * k), Math.min(W, H, 260)), stride = Math.max(Math.round(sd[1] * k), Math.round(tile * 2 / 3));
        if (sd[2] && tile >= Math.max(W, H)) return; // the whole picture was already read at this size
        var scales = sd[2] ? [Math.min(1, 1000 / tile)] : (det ? [2] : [2, 3]).map(function (s) { return Math.max(1, s * (sd[0] / 480) / k); }), xs = [], ys = [];
        for (var x = 0; x < Math.max(1, W - tile); x += stride) xs.push(x); xs.push(Math.max(0, W - tile));
        for (var y = 0; y < Math.max(1, H - tile); y += stride) ys.push(y); ys.push(Math.max(0, H - tile));
        Array.from(new Set(ys)).forEach(function (y2) { Array.from(new Set(xs)).forEach(function (x2) { jobs.push({ x: x2, y: y2, tw: Math.min(tile, W - x2), th: Math.min(tile, H - y2), scales: scales }); }); });
      });
    }
    for (var n = 0; n < jobs.length; n++) {
      var jb = jobs[n];
      if (opt.signal && opt.signal.aborted) break;
      for (var si = 0; si < jb.scales.length; si++) {
        var s = jb.scales[si]; c.width = Math.round(jb.tw * s); c.height = Math.round(jb.th * s); ctx.imageSmoothingQuality = "high"; ctx.drawImage(bitmap, jb.x, jb.y, jb.tw, jb.th, 0, 0, c.width, c.height);
        if (det) { try { (await det.detect(c)).forEach(function (r) { var b = r.boundingBox; add(r.rawValue, jb.x + (b.x + b.width / 2) / s, jb.y + (b.y + b.height / 2) / s, Math.max(b.width, b.height) / s); }); } catch (e) {} }
        else zxDecodeAll(ctx, c.width, c.height).forEach(function (r) { var p = r.pts, mx = c.width / 2, my = c.height / 2, sz = 0;
          if (p.length) { mx = p.reduce(function (a, q) { return a + q[0]; }, 0) / p.length; my = p.reduce(function (a, q) { return a + q[1]; }, 0) / p.length; sz = Math.max(Math.max.apply(null, p.map(function (q) { return q[0]; })) - Math.min.apply(null, p.map(function (q) { return q[0]; })), Math.max.apply(null, p.map(function (q) { return q[1]; })) - Math.min.apply(null, p.map(function (q) { return q[1]; }))); }
          add(r.text, jb.x + mx / s, jb.y + my / s, sz / s); });
      }
      if (onProgress) try { onProgress((n + 1) / jobs.length); } catch (e) {}
      if (n % 2 === 1) await sleep0();
    }
    return { ids: Array.from(hits.values()), other: other };
  }

  /* ---------- live camera (phones / iPads): rear camera, continuous decode ---------- */
  function Camera(video, onText, opt) {
    opt = opt || {}; var stream = null, run = false, busy = false, cv = document.createElement("canvas"), ctx = cv.getContext("2d", { willReadFrequently: true }), flip = 0, det = null, last = 0;
    async function start() {
      if (!navigator.mediaDevices || !navigator.mediaDevices.getUserMedia) throw new Error("nocamera");
      stream = await navigator.mediaDevices.getUserMedia({ audio: false, video: { facingMode: { ideal: "environment" }, width: { ideal: 1920 }, height: { ideal: 1080 } } });
      video.setAttribute("playsinline", ""); video.muted = true; video.srcObject = stream; await video.play().catch(function () {});
      det = opt.native === false ? false : await nativeDetector(); zx(); run = true; loop();
    }
    function stop() { run = false; if (stream) stream.getTracks().forEach(function (t2) { t2.stop(); }); stream = null; try { video.srcObject = null; } catch (e) {} }
    async function torch(on) { try { var tr = stream && stream.getVideoTracks()[0]; if (!tr || !tr.getCapabilities || !tr.getCapabilities().torch) return false; await tr.applyConstraints({ advanced: [{ torch: !!on }] }); return true; } catch (e) { return false; } }
    function canTorch() { try { var tr = stream && stream.getVideoTracks()[0]; return !!(tr && tr.getCapabilities && tr.getCapabilities().torch); } catch (e) { return false; } }
    async function loop() {
      if (!run) return;
      var tm = performance.now();
      if (!busy && video.readyState >= 2 && tm - last > (opt.interval || 110)) {
        busy = true; last = tm;
        try {
          var vw = video.videoWidth, vh = video.videoHeight, fw = 0.86, fh = 0.62; // the centre of the picture (the aiming box)
          var sx = vw * (1 - fw) / 2, sy = vh * (1 - fh) / 2, sw = vw * fw, sh = vh * fh, k = Math.min(1, 1280 / Math.max(sw, sh));
          if (flip % 2 === 1) { cv.width = Math.round(sh * k); cv.height = Math.round(sw * k); ctx.save(); ctx.translate(cv.width, 0); ctx.rotate(Math.PI / 2); ctx.drawImage(video, sx, sy, sw, sh, 0, 0, cv.height, cv.width); ctx.restore(); }
          else { cv.width = Math.round(sw * k); cv.height = Math.round(sh * k); ctx.drawImage(video, sx, sy, sw, sh, 0, 0, cv.width, cv.height); }
          flip++;
          var texts = [];
          if (det) { try { (await det.detect(cv)).forEach(function (r) { texts.push(r.rawValue); }); } catch (e) {} }
          else zxDecodeAll(ctx, cv.width, cv.height, 2).forEach(function (r) { texts.push(r.text); });
          texts.forEach(function (x) { onText(x); });
        } catch (e) {}
        busy = false;
      }
      if (run) { if (typeof requestAnimationFrame === "function") requestAnimationFrame(loop); else setTimeout(loop, 60); }
    }
    return { start: start, stop: stop, torch: torch, canTorch: canTorch, get running() { return run; } };
  }

  /* ---------- saved on this device (IndexedDB): the job, its drawing crops and its wiring diagram PDF ----------
     v2 adds "pdfs" (the wiring diagram itself, so drawings not prepared yet can still be made after the app is closed or reloaded).
     Upgrading keeps the jobs and crops already saved. */
  var DBN = "tasky-scan", DBV = 2, dbp = null;
  function db() { if (dbp) return dbp; dbp = new Promise(function (res, rej) { var r = indexedDB.open(DBN, DBV);
    r.onupgradeneeded = function () { var d = r.result; ["jobs", "imgs", "pdfs"].forEach(function (n) { if (!d.objectStoreNames.contains(n)) d.createObjectStore(n); }); };
    r.onsuccess = function () { var d = r.result; d.onversionchange = function () { try { d.close(); } catch (e) {} dbp = null; }; res(d); };
    r.onerror = function () { dbp = null; rej(r.error); }; r.onblocked = function () { /* another tab still has v1 open: it closes on versionchange */ }; }); return dbp; }
  function tx(store, mode, fn) { return db().then(function (d) { return new Promise(function (res, rej) { var t2 = d.transaction(store, mode), s = t2.objectStore(store), out = fn(s); t2.oncomplete = function () { res(typeof IDBRequest !== "undefined" && out instanceof IDBRequest ? out.result : out); /* a get that finds nothing gives undefined, not the request */ }; t2.onerror = function () { rej(t2.error); }; t2.onabort = function () { rej(t2.error); }; }); }); }
  var Saved = {
    putJob: function (job) { return tx("jobs", "readwrite", function (s) { s.put({ job: job, savedAt: now() }, job.id); }); },
    getJob: function (id) { return tx("jobs", "readonly", function (s) { return s.get(id); }).then(function (r) { return r && r.job; }); },
    list: function () { return tx("jobs", "readonly", function (s) { return s.getAll(); }).then(function (a) { return (a || []).filter(function (r) { return r && r.job && r.job.zones; }).map(function (r) { var st = stats(r.job); return { id: r.job.id, job: r.job.job, savedAt: r.savedAt, updatedAt: r.job.updatedAt || "", pct: st.pct, total: st.total, done: st.done }; }).sort(function (a2, b) { return a2.savedAt < b.savedAt ? 1 : -1; }); }); },
    remove: function (id) { return tx("jobs", "readwrite", function (s) { s.delete(id); }).then(function () { return tx("imgs", "readwrite", function (s) { s.delete(IDBKeyRange.bound(id + "|", id + "|￿")); }); }).then(function () { return tx("pdfs", "readwrite", function (s) { s.delete(id); }); }); },
    // the wiring diagram PDF of a job (stored as a Blob: it is not held in memory while saved)
    putPdf: function (id, bytes) { return tx("pdfs", "readwrite", function (s) { s.put(new Blob([bytes], { type: "application/pdf" }), id); }); },
    getPdf: function (id) { return tx("pdfs", "readonly", function (s) { return s.get(id); }).then(function (b) { return b && (b.size || b.byteLength) ? (b instanceof Blob ? b.arrayBuffer().then(function (a) { return new Uint8Array(a); }) : new Uint8Array(b)) : null; }); },
    hasPdf: function (id) { return tx("pdfs", "readonly", function (s) { return s.count(id); }).then(function (n) { return n > 0; }); },
    putImages: function (id, images) { return tx("imgs", "readwrite", function (s) { Object.keys(images).forEach(function (k) { if (images[k]) s.put(images[k], id + "|" + k); }); }); },
    getImages: function (id) { return tx("imgs", "readonly", function (s) { var out = {}, r = s.openCursor(IDBKeyRange.bound(id + "|", id + "|￿")); r.onsuccess = function () { var c = r.result; if (c) { out[String(c.key).slice(id.length + 1)] = c.value; c.continue(); } }; return { get result() { return out; } }; }); },
    persist: function () { try { if (navigator.storage && navigator.storage.persist) return navigator.storage.persist(); } catch (e) {} return Promise.resolve(false); }
  };

  /* ---------- the drawing viewer: one zone's crop, devices, stamps, pan / pinch / wheel zoom ----------
     View(host, {onDevice(key), onDrop(key, dataTransfer), follow:true}) -> {show(job, zoneKey, images, current), refresh(), focus(key)} */
  function View(host, opt) {
    opt = opt || {}; addCss();
    host.classList.add("tsv");
    host.innerHTML = '<div class="tsv-stage"><img class="tsv-img" alt="" draggable="false"><div class="tsv-ov"></div></div><div class="tsv-empty" hidden></div><div class="tsv-zoom"><button type="button" data-z="in" title="Zoom in">+</button><button type="button" data-z="out" title="Zoom out">&minus;</button><button type="button" data-z="fit" title="Show the whole one-line">&#9634;</button></div>';
    var stage = host.querySelector(".tsv-stage"), img = host.querySelector(".tsv-img"), ovl = host.querySelector(".tsv-ov"), empty = host.querySelector(".tsv-empty");
    var st = { job: null, z: null, images: {}, cur: null, rect: [0, 0, 1, 1], k: 1, tx: 0, ty: 0, url: null, imgKey: null, hover: null, manual: false };
    var apply = function () { stage.style.transform = "translate(" + st.tx + "px," + st.ty + "px) scale(" + st.k + ")"; };
    var W = function () { return host.clientWidth || 1; }, H = function () { return host.clientHeight || 1; };
    function fit() { var r = st.rect, w = r[2] - r[0], h = r[3] - r[1]; st.k = Math.min(W() / w, H() / h); st.tx = (W() - w * st.k) / 2; st.ty = (H() - h * st.k) / 2; apply(); }
    function focusBox(b, minPx) { // centre a device, zoomed in enough that its stamp is readable
      var r = st.rect, f = fsOf(st.job, st.z.page), F = 2.2 * f, kFit = Math.min(W() / (r[2] - r[0]), H() / (r[3] - r[1])), kRead = (minPx || 15) / F;
      var k = Math.max(kFit, Math.min(kRead, 4 * kFit + 1)); st.k = k;
      var cx = (b[0] + b[2]) / 2 - r[0], cy = (b[1] + b[3]) / 2 - r[1] + 2 * F;
      st.tx = W() / 2 - cx * k; st.ty = H() / 2 - cy * k;
      var w = (r[2] - r[0]) * k, h = (r[3] - r[1]) * k; if (w <= W()) st.tx = (W() - w) / 2; else st.tx = Math.min(0, Math.max(W() - w, st.tx)); if (h <= H()) st.ty = (H() - h) / 2; else st.ty = Math.min(0, Math.max(H() - h, st.ty));
      apply();
    }
    function draw() {
      ovl.innerHTML = ""; var job = st.job, z = st.z; if (!job || !z) return;
      var r = st.rect, ix = index(job), f = fsOf(job, z.page), lay = z.page ? layoutPage(job, z.page, ix) : new Map(), html = [];
      var pos = function (b) { return "left:" + (b[0] - r[0]) + "px;top:" + (b[1] - r[1]) + "px;width:" + (b[2] - b[0]) + "px;height:" + (b[3] - b[1]) + "px"; };
      job.zones.forEach(function (zz) { if (zz.page !== z.page || zz.net) return; zz.devices.forEach(function (d) {
        if (d.removed) return; var L = lay.get(d.key), a = d.box || (L && L.anchor); if (!a) return;
        if (a[2] < r[0] || a[0] > r[2] || a[3] < r[1] || a[1] > r[3]) return;
        var s = status(d), cls = "tsv-dev s-" + s + (d.key === st.cur ? " cur" : "") + (zz !== z ? " other" : "") + (d.key === st.hover ? " hov" : "") + (L && L.virt ? " virt" : "");
        html.push('<div class="' + cls + '" data-k="' + esc(d.key) + '" style="' + pos(a) + ';border-width:' + Math.max(1.5, 0.3 * f) + 'px"></div>');
      }); });
      lay.forEach(function (L, key) {
        if (!L.spec) return; var rr = L.rect; if (rr[2] < r[0] - 50 || rr[0] > r[2] + 50 || rr[3] < r[1] - 50 || rr[1] > r[3] + 50) return;
        var sp = L.spec, y = sp.pad, lines = sp.lines.map(function (l, i) { var s2 = '<div class="tsv-l' + (l.b ? " b" : "") + (i === 0 || l.b ? " c" : "") + '" style="top:' + y + 'px;left:' + sp.pad + 'px;font-size:' + l.s + 'px;line-height:' + (l.s * 1.12) + 'px">' + esc(l.t) + "</div>"; y += l.s * 1.12; return s2; }).join("");
        var a = L.anchor, ax = Math.max(a[0], Math.min(a[2], (rr[0] + rr[2]) / 2)), ay = rr[1] >= a[3] ? a[3] : rr[3] <= a[1] ? a[1] : (a[1] + a[3]) / 2, sx = Math.max(rr[0], Math.min(rr[2], ax)), sy = rr[1] >= a[3] ? rr[1] : rr[3] <= a[1] ? rr[3] : (rr[1] + rr[3]) / 2;
        var len = Math.hypot(sx - ax, sy - ay); if (len > 0.5) html.push('<div class="tsv-lead" style="left:' + (ax - r[0]) + "px;top:" + (ay - r[1]) + "px;width:" + len + "px;border-top:" + Math.max(1, 0.18 * f) + "px " + (sp.kind === "skipped" || sp.kind === "skipnote" ? "dashed" : "solid") + " " + sp.color[0] + ";transform:rotate(" + Math.atan2(sy - ay, sx - ax) + 'rad)"></div>');
        html.push('<div class="tsv-stamp k-' + sp.kind + '" data-k="' + esc(key) + '" style="' + pos(rr) + ";border:" + Math.max(1.2, (sp.kind === "conflict" ? 0.4 : 0.26) * f) + "px " + (sp.kind === "skipnote" ? "dashed" : "solid") + " " + sp.color[0] + ";background:" + sp.color[1] + ";color:" + sp.color[0] + '">' + lines + "</div>");
      });
      ovl.innerHTML = html.join("");
    }
    function show(job, zkey, images, cur, keepView) {
      var z = index(job).zone.get(zkey); st.job = job; st.images = images || {};
      var zoneChanged = !st.z || st.z.key !== zkey; st.z = z; st.cur = cur || null;
      if (!z || z.net || !z.page) { stage.hidden = true; empty.hidden = false; empty.textContent = opt.emptyText ? opt.emptyText(z) : ""; return; }
      stage.hidden = false; empty.hidden = true;
      // the drawing crop, grown to take in this one-line's stamps and extra devices (they can sit just outside it)
      var ir = z.img ? z.img.rect : cropRect(job, z), r = ir.slice(), lay0 = layoutPage(job, z.page);
      z.devices.forEach(function (d) { var L = lay0.get(d.key); if (!L || d.removed) return; [L.rect, L.virt ? L.anchor : null].forEach(function (b) { if (!b) return; r[0] = Math.min(r[0], b[0] - 4); r[1] = Math.min(r[1], b[1] - 4); r[2] = Math.max(r[2], b[2] + 4); r[3] = Math.max(r[3], b[3] + 4); }); });
      if (!zoneChanged && st.rect && (st.rect[0] !== r[0] || st.rect[1] !== r[1])) { st.tx += (r[0] - st.rect[0]) * st.k; st.ty += (r[1] - st.rect[1]) * st.k; apply(); } // keep the drawing still
      st.rect = r;
      stage.style.width = (r[2] - r[0]) + "px"; stage.style.height = (r[3] - r[1]) + "px";
      var blob = st.images[z.key];
      if (st.imgKey !== z.key + ":" + (blob ? blob.size : 0)) { if (st.url) URL.revokeObjectURL(st.url); st.url = blob ? URL.createObjectURL(blob) : null; st.imgKey = z.key + ":" + (blob ? blob.size : 0);
        if (st.url) { img.src = st.url; img.hidden = false; } else { img.removeAttribute("src"); img.hidden = true; } }
      img.style.left = (ir[0] - r[0]) + "px"; img.style.top = (ir[1] - r[1]) + "px"; img.style.width = (ir[2] - ir[0]) + "px"; img.style.height = (ir[3] - ir[1]) + "px";
      draw();
      if (zoneChanged) st.manual = false;
      if (keepView && !zoneChanged) return;
      if (st.manual && !zoneChanged) return;
      var d = cur && z.devices.find(function (x) { return x.key === cur; }), L = d && !d.box && z.page ? layoutPage(job, z.page).get(d.key) : null;
      var b = d && (d.box || (L && L.anchor));
      var kFit = Math.min(W() / (r[2] - r[0]), H() / (r[3] - r[1])), F = 2.2 * fsOf(job, z.page);
      // the whole one-line when its stamps are still readable at that size (fitPx), else zoomed to the device (stamps minPx tall)
      if (b && opt.follow !== false && kFit * F < (opt.fitPx || opt.minPx || 13)) focusBox(b, opt.minPx); else fit();
    }
    // gestures: drag to pan, wheel / pinch to zoom, tap a device to pick it
    var pts = new Map(), g0 = null, moved = false;
    var toPage = function (cx, cy) { var b = host.getBoundingClientRect(); return [(cx - b.left - st.tx) / st.k + st.rect[0], (cy - b.top - st.ty) / st.k + st.rect[1]]; };
    function devAt(cx, cy) { if (!st.job || !st.z) return null; var p = toPage(cx, cy), best = null, lay = st.z.page ? layoutPage(st.job, st.z.page) : new Map();
      st.z.devices.forEach(function (d) { if (d.removed) return; var L = lay.get(d.key), cands = [d.box || (L && L.anchor), L && L.rect].filter(Boolean);
        cands.forEach(function (b) { if (p[0] >= b[0] && p[0] <= b[2] && p[1] >= b[1] && p[1] <= b[3]) { var a = (b[2] - b[0]) * (b[3] - b[1]); if (!best || a < best.a) best = { k: d.key, a: a }; } }); });
      return best && best.k; }
    host.addEventListener("pointerdown", function (e) { if (e.target.closest(".tsv-zoom")) return; host.setPointerCapture && host.setPointerCapture(e.pointerId); pts.set(e.pointerId, [e.clientX, e.clientY]); moved = false;
      g0 = { tx: st.tx, ty: st.ty, k: st.k, pts: new Map(pts) }; });
    host.addEventListener("pointermove", function (e) {
      if (!pts.has(e.pointerId)) { if (opt.onHover) { var hk = devAt(e.clientX, e.clientY); if (hk !== st.hover) { st.hover = hk; host.style.cursor = hk ? "pointer" : ""; } } return; }
      pts.set(e.pointerId, [e.clientX, e.clientY]);
      var a = Array.from(g0.pts.values()), b = Array.from(pts.values());
      if (b.length === 1 && a.length >= 1) { var dx = b[0][0] - a[0][0], dy = b[0][1] - a[0][1]; if (Math.abs(dx) + Math.abs(dy) > 6) moved = true; if (moved) { st.tx = g0.tx + dx; st.ty = g0.ty + dy; st.manual = true; apply(); } }
      else if (b.length >= 2 && a.length >= 2) { moved = true; st.manual = true; var d0 = Math.hypot(a[0][0] - a[1][0], a[0][1] - a[1][1]), d1 = Math.hypot(b[0][0] - b[1][0], b[0][1] - b[1][1]);
        var m0 = [(a[0][0] + a[1][0]) / 2, (a[0][1] + a[1][1]) / 2], m1 = [(b[0][0] + b[1][0]) / 2, (b[0][1] + b[1][1]) / 2], bb = host.getBoundingClientRect();
        var k = Math.max(0.02, Math.min(8, g0.k * d1 / (d0 || 1))); st.tx = m1[0] - bb.left - (m0[0] - bb.left - g0.tx) * k / g0.k; st.ty = m1[1] - bb.top - (m0[1] - bb.top - g0.ty) * k / g0.k; st.k = k; apply(); }
    });
    var up = function (e) { if (!pts.has(e.pointerId)) return; pts.delete(e.pointerId);
      if (!moved && !pts.size && opt.onDevice) { var k = devAt(e.clientX, e.clientY); if (k) opt.onDevice(k); }
      if (pts.size) g0 = { tx: st.tx, ty: st.ty, k: st.k, pts: new Map(pts) }; };
    host.addEventListener("pointerup", up); host.addEventListener("pointercancel", up);
    host.addEventListener("wheel", function (e) { e.preventDefault(); var bb = host.getBoundingClientRect(), mx = e.clientX - bb.left, my = e.clientY - bb.top, k = Math.max(0.02, Math.min(8, st.k * Math.pow(1.0015, -e.deltaY)));
      st.tx = mx - (mx - st.tx) * k / st.k; st.ty = my - (my - st.ty) * k / st.k; st.k = k; st.manual = true; apply(); }, { passive: false });
    host.querySelector(".tsv-zoom").addEventListener("click", function (e) { var b = e.target.closest("button"); if (!b) return; var z = b.getAttribute("data-z");
      if (z === "fit") { st.manual = true; fit(); return; } var k = st.k * (z === "in" ? 1.35 : 1 / 1.35), mx = W() / 2, my = H() / 2; st.tx = mx - (mx - st.tx) * k / st.k; st.ty = my - (my - st.ty) * k / st.k; st.k = k; st.manual = true; apply(); });
    if (opt.onDrop) {
      host.addEventListener("dragover", function (e) { e.preventDefault(); var k = devAt(e.clientX, e.clientY); if (k !== st.hover) { st.hover = k; draw(); } });
      host.addEventListener("dragleave", function () { if (st.hover) { st.hover = null; draw(); } });
      host.addEventListener("drop", function (e) { e.preventDefault(); var k = devAt(e.clientX, e.clientY); st.hover = null; draw(); if (k) opt.onDrop(k, e.dataTransfer); });
    }
    if (root.ResizeObserver) new ResizeObserver(function () { if (st.z && !st.manual) show(st.job, st.z.key, st.images, st.cur); }).observe(host);
    return { show: show, refresh: function () { draw(); }, fit: function () { st.manual = true; fit(); }, setCurrent: function (k) { st.cur = k; draw(); },
      focus: function (k) { if (!st.job || !st.z) return; st.manual = false; show(st.job, st.z.key, st.images, k, false); }, // follow the device to scan (even after the user panned)
      get zone() { return st.z && st.z.key; } };
  }
  var esc = function (s) { return String(s == null ? "" : s).replace(/[&<>"']/g, function (c) { return { "&": "&amp;", "<": "&lt;", ">": "&gt;", '"': "&quot;", "'": "&#39;" }[c]; }); };
  // the viewer's look (both apps)
  var VIEW_CSS = ".tsv{position:relative;overflow:hidden;touch-action:none;background:#fff;user-select:none;-webkit-user-select:none}" +
    ".tsv-stage{position:absolute;left:0;top:0;transform-origin:0 0;will-change:transform}.tsv-img{position:absolute;left:0;top:0;display:block;max-width:none;pointer-events:none}" +
    ".tsv-ov{position:absolute;left:0;top:0;width:100%;height:100%}.tsv-dev{position:absolute;box-sizing:border-box;border:2px solid rgba(31,122,184,.45);border-radius:2px}" +
    ".tsv-dev.s-scanned,.tsv-dev.s-dup{border-color:#1d7a3e}.tsv-dev.s-conflict{border-color:#c62828;background:rgba(198,40,40,.07)}.tsv-dev.s-skipped,.tsv-dev.s-skipnote{border-color:#8a96a3;border-style:dashed}" +
    ".tsv-dev.other{opacity:.45}.tsv-dev.virt{border-style:dashed;border-color:#1565c0;background:rgba(21,101,192,.08)}.tsv-dev.cur{border-color:#f5b800!important;background:rgba(245,184,0,.18);box-shadow:0 0 0 4px rgba(245,184,0,.55);animation:tsvp 1.2s ease-in-out infinite}" +
    ".tsv-dev.hov{background:rgba(31,122,184,.18);border-color:#1f7ab8}@keyframes tsvp{50%{box-shadow:0 0 0 10px rgba(245,184,0,.25)}}" +
    ".tsv-stamp{position:absolute;box-sizing:border-box;font-family:'Courier New',Courier,monospace;white-space:pre;overflow:visible}.tsv-l{position:absolute;color:#282e36}.tsv-l.b{font-weight:700}.tsv-l.c{color:inherit}" +
    ".tsv-lead{position:absolute;transform-origin:0 0;height:0}.tsv-empty{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;padding:20px;text-align:center;color:#5d6b7a;font:15px/1.4 system-ui,sans-serif}" +
    ".tsv-zoom{position:absolute;right:8px;bottom:8px;display:flex;gap:6px;z-index:3}.tsv-zoom button{width:38px;height:38px;border-radius:8px;border:1px solid #b9c2cc;background:rgba(255,255,255,.92);color:#18212b;font:700 20px/1 system-ui,sans-serif;cursor:pointer;padding:0}";
  function addCss() { if (typeof document === "undefined" || document.getElementById("tsv-css")) return; var s = document.createElement("style"); s.id = "tsv-css"; s.textContent = VIEW_CSS; document.head.appendChild(s); }

  /* ---------- tree (Eclypse > bridge > port), for both apps ---------- */
  function tree(job) {
    var out = [], ecyName = {}; (job.ecys || []).forEach(function (e) { ecyName[e.key] = e.name; });
    job.zones.forEach(function (z) {
      var ek = z.ecy || "", e = out.find(function (x) { return x.key === ek; });
      if (!e) { e = { key: ek, name: ek ? (ecyName[ek] || ek) : t("standalone"), bridges: [] }; out.push(e); }
      var bk = z.net === "ecy" ? "" : (z.bridge ? nk(z.bridge) : "~S"), b = e.bridges.find(function (x) { return x.key === bk; });
      if (!b) { b = { key: bk, name: z.net === "ecy" ? "" : (z.bridge || ""), zones: [] }; e.bridges.push(b); }
      b.zones.push(z);
    });
    return out;
  }
  // the next device to scan: in this zone after `after`, else the first not done in the next zones (tree order)
  function nextDevice(job, zkey, after) {
    var zi = job.zones.findIndex(function (z) { return z.key === zkey; }); if (zi < 0) zi = 0;
    var z = job.zones[zi], ds = liveDevs(z), i = after ? ds.findIndex(function (d) { return d.key === after; }) : -1;
    for (var k = i + 1; k < ds.length; k++) if (!isDone(ds[k])) return { zone: z.key, dev: ds[k].key, same: true };
    for (var k2 = 0; k2 <= i; k2++) if (!isDone(ds[k2])) return { zone: z.key, dev: ds[k2].key, same: true };
    for (var n = 1; n <= job.zones.length; n++) { var zz = job.zones[(zi + n) % job.zones.length], d = liveDevs(zz).find(function (x) { return !isDone(x); }); if (d) return { zone: zz.key, dev: d.key, same: false }; }
    return null;
  }

  root.TaskyScanJob = {
    VERSION: V, MARK_A: MARK_A, MARK_B: MARK_B,
    setLang: function (l) { LANG = S[l] ? l : "en"; }, t: t, get lang() { return LANG; },
    parseCode: parseCode, isId: isId, idClash: idClash, linkOf: linkOf, isNla: isNla, showId: showId, kindOf: kindOf, KIND_ORDER: KIND_ORDER,
    fromRiser: fromRiser, index: index, zoneTitle: zoneTitle, devName: devName, where: where, tree: tree, nextDevice: nextDevice,
    status: status, isDone: isDone, stats: stats, liveDevs: liveDevs,
    scanDevice: scanDevice, moveId: moveId, skipDevice: skipDevice, unskip: unskip, clearScan: clearScan, keepId: keepId, addExtra: addExtra, removeExtra: removeExtra, snapshot: snapshot, restore: restore,
    merge: merge, fingerprint: fingerprint, upgrade: upgrade,
    stickerRows: stickerRows, stickerJson: stickerJson, jobFromValue: jobFromValue, rowsFromValue: rowsFromValue, toRiserZones: toRiserZones,
    jobFromPdfBytes: jobFromPdfBytes, jpegsFromPdf: jpegsFromPdf, readFile: readFile,
    cropRect: cropRect, renderZone: renderZone, renderAll: renderAll, layoutPage: layoutPage, fsOf: fsOf, exportPdf: exportPdf, fmtAt: fmtAt,
    Sound: Sound, wedge: wedge, scanPhoto: scanPhoto, Camera: Camera, Saved: Saved, View: View, crc32: crc32, esc: esc
  };
})(typeof window !== "undefined" ? window : this);
