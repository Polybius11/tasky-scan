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
                         skip?:{note, at, by, cleared?}, rej?:[{id, at, by}],
                         fix?:{fixed, note, by, at} (the contractor's fix-back from the punch list web page) }] }],
     log:[{at, by, what, key, id}] }
   - Keys are stable (bridge + port + device number, or tag + occurrence in drawing order), so files from two phones line up.
   - rej = IDs taken off a device (undo, moved, replaced, conflict resolved): a merge never brings them back unless that ID is
     scanned there again later.
   - zone.img = the clean crop of the riser page around that one-line (grayscale JPEG, viewport units, rect = [x0,y0,x1,y1] on page).

   FILES
   - Scan PDF: a cover page (progress, who, when, which app, QR codes), then the riser pages (the whole page as JPEG tiles,
     source.pages[n].img, with the sharper zone crops placed over it) with the scans stamped on as vector boxes, a summary
     and a device table at the back, and the whole job JSON embedded in the PDF's XMP metadata between TASKYSCAN1: and
     :TASKYSCAN1END (base64 UTF-8). The clean JPEG crops are found again by their CRC-32, so re-opening a scan PDF gives the clean
     drawings back without doubled stamps. Any Tasky tool can find the job by a plain byte search (no PDF library needed).
   - Sticker data .json: {format:"tasky-scan-stickers", v:1, rows:[standard Tasky sticker rows], scanJob:{the job}} - the Checklist,
     Sticker Sheet Form, Database Labeler and Diagnostic Reader read "rows"; the scanners read "scanJob".
   - Fixes .json (the punch list web page's "Send fixes"): {format:"tasky-scan-fixes", v:1, job (job id), jobName, punchAt, by, at,
     items:[{k (device key), id, dev, fixed, note, at}]} - applyFixes() puts them on the job's devices (the newest one per device wins).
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
      itself: "its own sticker", extra: "Extra device (not on the drawing)",
      sOn: "ONLINE", sOff: "OFFLINE", sNf: "NOT FOUND", sInSv: "in SensorView", sWired: "WIRED TO ", sConf: "CONFLICT - CHECK STICKER", sNeither: "OFFLINE: NEITHER IN SV",
      sAlso: "ALSO ON ", sExtra: "EXTRA ", sNotDwg: "NOT ON THE DRAWING", sSkip: "SKIPPED", sSkipNo: "SKIPPED - NO NOTE", sNoCount: "(does not count as done)",
      xsensor: "SENSOR", xswitch: "SWITCH", xrelay: "RELAY / PACK", xother: "DEVICE" },
    es: { port: "Puerto", bridge: "Puente", eclypse: "Eclypse", standalone: "Independiente (sin red)", net: "Equipos de red",
      sensor: "sensores", "switch": "interruptores", relay: "relés / packs", other: "otros",
      bad: "Ese código no es un ID de equipo nLight (8 caracteres 0-9 / A-F, empieza con 0) ni un nLA de nLight AIR (4 caracteres). Se leyó: ", form: "Ese es un código de fila de formulario de Tasky, no la etiqueta de un equipo.", empty: "No se leyó nada.",
      itself: "su propia etiqueta", extra: "Equipo extra (no está en el plano)",
      sOn: "EN LINEA", sOff: "FUERA DE LINEA", sNf: "NO ENCONTRADO", sInSv: "en SensorView", sWired: "CABLEADO A ", sConf: "CONFLICTO - REVISE ETIQUETA", sNeither: "FUERA DE LINEA: NINGUNO EN SV",
      sAlso: "TAMBIEN EN ", sExtra: "EXTRA: ", sNotDwg: "NO ESTA EN EL PLANO", sSkip: "OMITIDO", sSkipNo: "OMITIDO - SIN NOTA", sNoCount: "(no cuenta como hecho)",
      xsensor: "SENSOR", xswitch: "INTERRUPTOR", xrelay: "RELE / PACK", xother: "EQUIPO" }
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
    if ((m = /[?&]A=([0-9A-Fa-f]{8})(?![0-9A-Fa-f])/i.exec(s))) return { id: m[1].toUpperCase() };
    // nLight AIR sticker QR: https://ps.abl.link/qr/?sn=*278A9281C2F0472407413&B=BC026EEF5831 -> the nLA = last 4 of B (5831),
    // printed as "nLA: 5831". SensorView names an AIR device "<nLA>_<group>" (5831_589), so the nLA is the AIR device's ID here.
    if (/[?&]sn=/i.test(s) && (m = /[?&]B=([0-9A-Fa-f]{4,})(?![0-9A-Fa-f])/i.exec(s))) return { id: m[1].slice(-4).toUpperCase(), air: true };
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
      if (!z.ecy) return job.hand ? [9, 0, 0, 0, 0, z.at || "", z.key] : [9, 0, 0, z.page || 0, z.callout || 0, z.key];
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
  // ix: the job's index() if the caller has it (exportPdf calls this per page); else built once, only when a scan needs the dupe check
  // saved-file wording (English): "1 sensor, 2 switches" with only the kinds that are left
  function leftList(st, sep) {
    var k = [["sensor", "sensor", "sensors"], ["switch", "switch", "switches"], ["relay", "relay / pack", "relays / packs"], ["other", "other", "other"]], out = [];
    k.forEach(function (x) { var n = st.left[x[0]] || 0; if (n) out.push(n + " " + (n === 1 ? x[1] : x[2])); });
    return out.join(sep);
  }
  function stats(job, zonesSub, ix) {
    var st = { total: 0, done: 0, scanned: 0, skipped: 0, skipNoNote: 0, conflicts: 0, dupes: 0, extras: 0, left: { sensor: 0, "switch": 0, relay: 0, other: 0 }, byKind: { sensor: 0, "switch": 0, relay: 0, other: 0 } };
    (zonesSub || job.zones).forEach(function (z) { liveDevs(z).forEach(function (d) {
      var s = status(d);
      if (s === "conflict") st.conflicts++;
      if (d.scan && ((ix || (ix = index(job))).byId.get(d.scan.id) || []).length > 1) st.dupes++; // (|| []: an index made before this scan)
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
      // an extra put back: "back" carries the time, so a merge with a copy that still has it removed keeps it (see mergeDevice)
      if (b.removed) d.removed = clone(b.removed); else if (d.removed && d.extra) { delete d.removed; d.back = { at: at, by: ctx.by || "" }; }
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
    // removed: the newest removal, unless the device was put back (undo) after it
    var rm = [x.removed, y.removed].filter(Boolean).sort(function (a, b) { return a.at < b.at ? 1 : a.at > b.at ? -1 : (JSON.stringify(a) < JSON.stringify(b) ? 1 : -1); })[0];
    var bk = [x.back, y.back].filter(Boolean).sort(function (a, b) { return a.at < b.at ? 1 : a.at > b.at ? -1 : (JSON.stringify(a) < JSON.stringify(b) ? 1 : -1); })[0];
    if (bk) out.back = clone(bk);
    if (rm && !(bk && bk.at > rm.at)) out.removed = clone(rm); else delete out.removed;
    var fx = [x.fix, y.fix].filter(Boolean).sort(function (a, b) { return a.at < b.at ? 1 : a.at > b.at ? -1 : (JSON.stringify(a) < JSON.stringify(b) ? 1 : -1); })[0];
    if (fx) out.fix = clone(fx); else delete out.fix;
    ["page", "box"].forEach(function (f) { if (out[f] == null && y[f] != null) out[f] = clone(y[f]); });
    if (y.edAt && !(x.edAt >= y.edAt)) ["model", "kind", "room", "tag", "edAt"].forEach(function (f) { if (y[f] != null) out[f] = y[f]; }); // a hand-built job: the newer name / model
    settle(out, recsOf(x).concat(recsOf(y)));
    return out;
  }
  function merge(a, b) {
    var out = clone(a), rep = { zonesAdded: 0, devicesAdded: 0, newScans: 0, newConflicts: 0, sameJob: a.id === b.id };
    var before = stats(a);
    var zi = new Map(out.zones.map(function (z) { return [z.key, z]; }));
    (b.ecys || []).forEach(function (e) { var ea = out.ecys.find(function (x) { return x.key === e.key; }); if (!ea) { out.ecys.push(clone(e)); return; }
      if (e.edAt && !(ea.edAt >= e.edAt)) { ea.name = e.name; ea.edAt = e.edAt; } if (e.gone && !ea.gone) ea.gone = clone(e.gone); });
    b.zones.forEach(function (zb) {
      var za = zi.get(zb.key);
      if (!za) { out.zones.push(clone(zb)); zi.set(zb.key, out.zones[out.zones.length - 1]); rep.zonesAdded++; return; }
      if (!za.img && zb.img) za.img = clone(zb.img);
      if (zb.gone && !za.gone) za.gone = clone(zb.gone);
      if (zb.edAt && !(za.edAt >= zb.edAt)) ["room", "port", "bridge", "edAt"].forEach(function (f) { if (zb[f] != null) za[f] = zb[f]; });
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
    else if (b.source && b.source.pages) out.source.pages.forEach(function (pg, i) { var pb = b.source.pages[i]; // whole-page pictures (see renderPage)
      if (!pg.img && pb && pb.img && Math.abs(pb.w - pg.w) < 1 && Math.abs(pb.h - pg.h) < 1) pg.img = clone(pb.img); });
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
    var z = job.zones.map(function (z) { return [z.key, z.devices.map(function (d) { return [d.key, d.scan || null, d.conflict || null, d.skip || null, d.removed || null, d.fix || null, (d.rej || []).map(function (r) { return r.id + "@" + r.at; }).sort()]; })]; });
    return JSON.stringify(z);
  }

  /* ---------- the contractor's fixes (punch list web page -> "Send fixes" -> this job) ----------
     Each item finds its device by key (the punch list carries the job's own device keys), else by its scanned ID when only one
     device has it. The newest fix per device wins; the same file twice changes nothing. Returns { n (devices changed), same, miss }. */
  function applyFixes(job, fx, ctx) {
    ctx = ctx || {}; var ix = index(job), r = { n: 0, same: 0, miss: 0 }, by = String(fx.by || "").trim().slice(0, 60);
    (fx.items || []).forEach(function (it) {
      var key = it && it.k && ix.dev.has(it.k) ? it.k : null;
      if (!key && it && it.id) { var ks = ix.byId.get(String(it.id)) || ix.byId.get(String(it.id).toUpperCase()); if (ks && ks.length === 1) key = ks[0]; }
      if (!key) { r.miss++; return; }
      var d = ix.dev.get(key).d, rec = { fixed: !!it.fixed, note: String(it.note || "").trim().slice(0, 200), by: by, at: String(it.at || fx.at || now()) };
      if (!rec.fixed && !rec.note) { r.same++; return; }
      if (d.fix && (d.fix.at > rec.at || JSON.stringify(d.fix) === JSON.stringify(rec))) { r.same++; return; }
      d.fix = rec; r.n++;
      addLog(job, { at: rec.at, by: by, what: "fix", key: key, note: (rec.fixed ? "fixed" : "note") + (rec.note ? ": " + rec.note : "") });
    });
    if (r.n) job.updatedAt = now();
    return r;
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
  function stickerJson(job) { return { format: "tasky-scan-stickers", v: V, note: "Tasky Scan: rows = sticker data (Device Checklist, Sticker Sheet Form, Database Labeler, Diagnostic Reader). scanJob = the scan job, opened by the Barcode scanner and Tasky Scan.", job: job.job, exportedAt: now(), rows: stickerRows(job), scanJob: slim(job) }; }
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
    var zs = job.zones.filter(function (z) { return !z.net && !z.gone; }).map(function (z) {
      return { bridge: z.bridge, port: z.port, room: z.room, floor: z.floor, sheet: z.sheet, callout: z.callout, standalone: !!z.standalone, airPage: !!z.air,
        devices: liveDevs(z).map(function (d) { return { n: d.n, model: d.model, tag: d.tag, room: d.room, sl: d.sl, fixture: !!d.fixture, air: !!d.air, id: d.scan ? d.scan.id : "" }; }) };
    });
    // z.ecy is the Eclypse's key in a hand-made job (Tasky Scan "+"): the name people gave it is in job.ecys
    var ecyName = {}; (job.ecys || []).forEach(function (e) { if (e && e.key && e.name) ecyName[e.key] = e.name; });
    var nOf = {}, names = []; job.zones.forEach(function (z) { var en = ecyName[z.ecy] || z.ecy; if (z.bridge && en && en !== "ECY" && !isEcyName(z.bridge)) { nOf[bn(z.bridge)] = en; if (names.indexOf(en) < 0) names.push(en); } });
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
      if (v && v.format === "tasky-scan-fixes" && Array.isArray(v.items)) return { kind: "fixes", fixes: v, name: name };
      var j = jobFromValue(v); if (j) return { kind: "job", job: upgrade(j), images: {}, name: name };
      return { kind: "error", message: "That .json is not a Tasky scan job. (Sticker data from other tools has no drawing to scan on.)" };
    }
    if (u8[0] === 0x25 && u8[1] === 0x50 && u8[2] === 0x44 && u8[3] === 0x46) { // %PDF
      var job = jobFromPdfBytes(u8);
      if (!job) return { kind: "wd", bytes: u8, name: name };
      job = upgrade(job);
      var jp = jpegsFromPdf(u8), images = {};
      job.zones.forEach(function (z) { if (z.img && jp[z.img.crc]) images[z.key] = new Blob([jp[z.img.crc]], { type: "image/jpeg" }); });
      pageList(job).forEach(function (p) { var pi = pageInfo(job, p); if (pi) pi.tiles.forEach(function (t, i) { if (!t.blank && jp[t.crc]) images[tileKey(p, i)] = new Blob([jp[t.crc]], { type: "image/jpeg" }); }); });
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
    // the cable that loops over the devices (CAT5e between them) sits up to ~11 text heights above the one-line: take it in,
    // but stop short of another one-line drawn above this one
    var top = b[1] - 13 * f;
    job.zones.forEach(function (o) { if (o === z || o.net || o.page !== z.page || !o.box) return; var ob = o.box;
      if (ob[3] <= b[1] && ob[3] > top && ob[0] < b[2] && ob[2] > b[0]) top = Math.min(b[1] - 6 * f, ob[3] + 0.5 * f); });
    return [Math.max(0, b[0] - 3 * f), Math.max(0, top), Math.min(pg.w, b[2] + 3 * f), Math.min(pg.h, b[3] + 1.5 * f)].map(function (v) { return Math.round(v * 10) / 10; });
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
    var pt = pagesToDraw(job, images);
    for (var k = 0; k < pt.length; k++) {
      if (onProgress) try { onProgress(todo.length + k, todo.length + pt.length); } catch (e) {}
      await renderPage(job, pt[k], doc, images, opt && opt.pageOpt);
    }
    if (onProgress) try { onProgress(todo.length + pt.length, todo.length + pt.length); } catch (e) {}
    return images;
  }

  /* ---------- whole riser pages, behind the one-line crops in the scan PDF ----------
     The crops only hold each one-line; the page itself also has the network riser (Eclypse, hubs, bridges and their ports), the
     cables between devices, notes and the title block. Each page is kept whole as JPEG tiles (images["PG:<page>:<n>"], their place
     in job.source.pages[page-1].img = {s, tiles:[{rect, w, h, crc, len} | {rect, blank:true}]}) so the PDF shows the drawing uncut.
     Tiles are at most 2048 px a side (phones limit canvas size). Re-opening a scan PDF finds them again by CRC-32, like the crops. */
  var PAGE_TILE = 2048;
  function pageList(job) { if (job.hand) return []; var ps = []; job.zones.forEach(function (z) { if (z.page && !z.net && ps.indexOf(z.page) < 0) ps.push(z.page); }); return ps.sort(function (a, b) { return a - b; }); }
  function pageInfo(job, p) { var pg = job.source && job.source.pages && job.source.pages[p - 1]; return pg && pg.img && pg.img.tiles ? pg.img : null; }
  function tileKey(p, i) { return "PG:" + p + ":" + i; }
  function pageReady(job, images, p) { var pi = pageInfo(job, p); return !!pi && pi.tiles.every(function (t, i) { return t.blank || !!images[tileKey(p, i)]; }); }
  function pagesToDraw(job, images) { return pageList(job).filter(function (p) { return !pageReady(job, images, p); }); }
  // the image keys this job uses: its one-line crops and its page tiles (an app drops pictures it no longer needs)
  function imageKeys(job) {
    var s = new Set(); job.zones.forEach(function (z) { if (z.img) s.add(z.key); });
    pageList(job).forEach(function (p) { var pi = pageInfo(job, p); if (pi) pi.tiles.forEach(function (t, i) { if (!t.blank) s.add(tileKey(p, i)); }); });
    return s;
  }
  async function renderPage(job, p, doc, images, opt) {
    opt = opt || {}; var pg = job.source && job.source.pages && job.source.pages[p - 1]; if (!pg || !doc) return [];
    var page = opt.page || await doc.getPage(p), W = pg.w, H = pg.h;
    var s = Math.min(opt.scale || 1.5, Math.sqrt((opt.maxPx || 2.4e7) / (W * H))); s = Math.round(s * 1000) / 1000;
    var T = opt.tile || PAGE_TILE, PW = Math.ceil(W * s), PH = Math.ceil(H * s), tiles = [], blobs = {}, i = 0;
    for (var ty = 0; ty < PH; ty += T) for (var tx = 0; tx < PW; tx += T, i++) {
      var w = Math.min(T, PW - tx), h = Math.min(T, PH - ty), rect = [tx / s, ty / s, (tx + w) / s, (ty + h) / s].map(function (v) { return Math.round(v * 100) / 100; });
      var cv = document.createElement("canvas"); cv.width = w; cv.height = h;
      var cx = cv.getContext("2d", { willReadFrequently: true }); cx.fillStyle = "#fff"; cx.fillRect(0, 0, w, h);
      await page.render({ canvasContext: cx, viewport: page.getViewport({ scale: s, offsetX: -tx, offsetY: -ty }) }).promise;
      var id = cx.getImageData(0, 0, w, h), px = id.data, ink = 0;
      for (var q = 0; q < px.length; q += 4) { var l = (px[q] * 77 + px[q + 1] * 150 + px[q + 2] * 29) >> 8; l = l > 235 ? 255 : l; if (l < 255) ink++; px[q] = px[q + 1] = px[q + 2] = l; }
      if (!ink) { tiles.push({ rect: rect, blank: true }); cv.width = cv.height = 1; await sleep0(); continue; }
      cx.putImageData(id, 0, 0);
      var blob = await new Promise(function (res) { cv.toBlob(res, "image/jpeg", opt.quality || 0.62); });
      cv.width = cv.height = 1;
      var u8 = new Uint8Array(await blob.arrayBuffer());
      tiles.push({ rect: rect, w: w, h: h, crc: crc32(u8), len: u8.length }); blobs[tileKey(p, i)] = blob;
      await sleep0();
    }
    pg.img = { s: s, tiles: tiles }; Object.keys(blobs).forEach(function (k) { images[k] = blobs[k]; });
    return Object.keys(blobs);
  }

  /* ---------- the stamps: one layout for the screen and the PDF ---------- */
  var fsCache = new WeakMap();
  function fsOf(job, page) {
    var c = fsCache.get(job); if (!c) { c = {}; fsCache.set(job, c); }
    if (c[page] != null) return c[page];
    var pg0 = job.source && job.source.pages && job.source.pages[(page || 1) - 1]; if (pg0 && pg0.f) { c[page] = pg0.f; return pg0.f; }
    var hs = []; job.zones.forEach(function (z) { z.devices.forEach(function (d) { if (d.box && d.page === page) hs.push(d.box[3] - d.box[1]); }); });
    hs.sort(function (a, b) { return a - b; });
    var pw = (job.source.pages[(page || 1) - 1] || { w: 3456 }).w, f = hs.length ? hs[hs.length >> 1] / 14.7 : pw / 384;
    f = Math.max(pw / 600, Math.min(pw / 250, f));
    c[page] = f; return f;
  }
  function clip(s, n) { s = String(s || ""); return s.length > n ? s.slice(0, n - 1) + "~" : s; }
  // the PDF's built-in font is plain ASCII: drop accents and emoji, swap curly quotes / dashes, "?" for anything else
  function ascii(s) { s = String(s == null ? "" : s); if (s.normalize) s = s.normalize("NFD").replace(/[\u0300-\u036f]/g, ""); return s.replace(/[\u2018\u2019\u201b\u2032]/g, "'").replace(/[\u201c\u201d\u2033]/g, '"').replace(/[\u2010-\u2015\u2212]/g, "-").replace(/\u2026/g, "...").replace(/\u00a0/g, " ").replace(/[\u00c6\u00e6]/g, "AE").replace(/[\u00df]/g, "ss").replace(/[\ud800-\udbff][\udc00-\udfff]|[\u2600-\u27bf\ufe0f\u200d]/g, "").replace(/[^\x20-\x7e]/g, "?"); }
  function wrapText(s, n, maxLines) { var w = String(s || "").split(/\s+/), lines = [], cur = ""; w.forEach(function (x) { if (!cur) cur = x; else if ((cur + " " + x).length <= n) cur += " " + x; else { lines.push(cur); cur = x; } }); if (cur) lines.push(cur);
    lines = lines.map(function (l) { return clip(l, n); }); if (lines.length > maxLines) { lines = lines.slice(0, maxLines); lines[maxLines - 1] = clip(lines[maxLines - 1] + " ...", n); } return lines; }
  var COL = { scanned: ["#1d7a3e", "#e9f7ee"], conflict: ["#c62828", "#fdeaea"], skipped: ["#5f6b78", "#f0f2f4"], skipnote: ["#8a96a3", "#ffffff"], dup: ["#c25e00", "#fff1e0"], extra: ["#1565c0", "#e8f1fc"], // extras are blue: found on site, not on the drawing
    on: ["#1d7a3e", "#e3f5e8"], off: ["#c62828", "#fde8e8"], nf: ["#9a5b00", "#fff4cc"] }; // SensorView check (Database Labeler): in the .svdb = online, not in it = offline; Eclypse check (Tasky Scan): nf = in no Eclypse list
  // SensorView check: ix.sv(id, d) -> {on, wired} | null (null = not in SensorView: offline). A conflict counts as online when any
  // of its IDs is in SensorView. The Eclypse check (Tasky Scan) also answers {nf: true} (in no Eclypse list) and {none: true}
  // (no Eclypse checked for it: no online / offline at all).
  function svOf(ix, d) { if (!ix || !ix.sv || !d.scan) return null; var rs = recsOf(d), off = null, nf = false, any = false;
    for (var i = 0; i < rs.length; i++) { var v = ix.sv(rs[i].id, d); if (v && v.none) continue; any = true;
      if (v && v.on) { v.id = rs[i].id; return v; }
      if (v && v.nf) nf = true; else if (!off) { off = v || { on: false }; off.id = rs[i].id; } }
    if (!any) return null; return off || { on: false, nf: nf }; }
  // what an extra device is, in the PDF (its kind was picked when it was added)
  var EXTRA_KIND = { sensor: "SENSOR", "switch": "SWITCH", relay: "RELAY / PACK", other: "DEVICE" };
  var extraWord = function (d) { return EXTRA_KIND[d && d.kind] ? t("x" + d.kind) : t("xother"); };
  // what one device's stamp says. F = the big ID font size (page units)
  function stampSpec(job, z, d, F, ix) {
    var s = status(d); if (s === "todo" || s === "removed") return null;
    var small = 0.5 * F, L = [], kind = s;
    var dupOf = d.scan ? (ix.byId.get(d.scan.id) || []).filter(function (k) { return k !== d.key; }) : [];
    var sv = svOf(ix, d), onOff = function () { if (!sv) return; kind = sv.on ? "on" : sv.nf ? "nf" : "off";
      L.push({ t: sv.on ? t("sOn") : sv.nf ? t("sNf") : t("sOff"), s: 0.8 * F, b: true }); if (sv.on) L.push({ t: ascii(ix.svWhere || t("sInSv")), s: small });
      if (sv.wired) L.push({ t: clip(t("sWired") + ascii(sv.wired).toUpperCase(), 30), s: small, b: true }); };
    if (s === "scanned" || s === "conflict") {
      if (s === "conflict") {
        var ids = [d.scan].concat(d.conflict); L.push({ t: ids.map(function (r) { return showId(r.id); }).join(" | "), s: F, b: true });
        L.push({ t: t("sConf"), s: small, b: true });
        if (sv) { L.push({ t: sv.on ? t("sOn") + ": " + showId(sv.id) : ix.svWhere ? (sv.nf ? t("sNf") : t("sOff") + ": " + showId(sv.id)) : t("sNeither"), s: 0.62 * F, b: true }); kind = "conflict"; }
        L.push({ t: clip(ids.map(function (r) { return ascii(r.by || "?"); }).join(" / "), 40), s: small });
      } else {
        L.push({ t: showId(d.scan.id), s: F, b: true });
        onOff();
        if (dupOf.length) { if (!sv) kind = "dup"; L.push({ t: clip(t("sAlso") + ascii(where(job, dupOf[0], ix)).toUpperCase(), 30), s: small, b: true }); }
        else if (d.extra) { if (!sv) kind = "extra"; L.push({ t: t("sExtra") + extraWord(d), s: 0.62 * F, b: true }); L.push({ t: t("sNotDwg"), s: small, b: true }); }
        L.push({ t: fmtAt(d.scan.at), s: small });
        if (d.scan.by) L.push({ t: clip(ascii(d.scan.by), 22), s: small });
      }
    } else if (s === "skipped") {
      L.push({ t: t("sSkip"), s: 0.62 * F, b: true });
      wrapText(ascii(d.skip.note), 24, 2).forEach(function (x) { L.push({ t: x, s: small }); });
      L.push({ t: clip(fmtAt(d.skip.at) + (d.skip.by ? " " + ascii(d.skip.by) : ""), 30), s: 0.44 * F });
    } else if (s === "skipnote") {
      L.push({ t: t("sSkipNo"), s: 0.55 * F, b: true }); L.push({ t: t("sNoCount"), s: 0.44 * F });
    }
    var pad = 0.22 * F, w = 0, h = 0; L.forEach(function (l) { w = Math.max(w, l.t.length * 0.6 * l.s); h += l.s * 1.12; });
    return { kind: kind, lines: L, w: w + 2 * pad, h: h + 2 * pad, pad: pad, color: COL[kind] || COL.scanned };
  }
  var ov = function (a, b) { var x = Math.min(a[2], b[2]) - Math.max(a[0], b[0]), y = Math.min(a[3], b[3]) - Math.max(a[1], b[1]); return x > 0 && y > 0 ? x * y : 0; };
  // where every stamp on one page goes: Map(deviceKey -> {rect, anchor, spec}). Same input -> same output, on any device.
  var layCache = new WeakMap();
  // Where the drawing has ink (text, lines, symbols) on one page, from the drawing images: a grid of cells, c page units each,
  // with a summed-area table so "how many inked cells under this box" is quick. null when there are no images.
  async function inkMap(zs, images, pg, f, tiles) {
    var c = Math.max(0.35 * f, 1), nx = Math.ceil(pg.w / c), ny = Math.ceil(pg.h / c); if (nx * ny > 3e7) return null;
    var cell = new Uint8Array(nx * ny), any = false;
    // with the whole page in tiles, they are the drawing (the crops are the same lines again)
    var src = tiles && tiles.length ? tiles.map(function (t) { return { im: t.im, img: { rect: t.rect }, whole: true }; }) : zs.map(function (z) { return { im: images[z.key], img: z.img, box: z.box }; });
    for (var i = 0; i < src.length; i++) {
      var z = src[i], im = z.im;
      if ((!im || !z.img) && z.box && !z.whole) { // no picture: exportPdf draws a grey frame with a "(drawing not available …)" line at its top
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
  // job + clean crops -> the scan PDF (Blob). opt: {by, title, onProgress(text, fraction), sv(id, d) -> {on, wired} (Database Labeler's online / offline copy)}
  async function exportPdf(job, images, opt) {
    opt = opt || {}; var J = jsPDFCtor(); if (!J) throw new Error("The PDF writer (jsPDF) is not loaded.");
    var say = function (m, fr) { if (opt.onProgress) try { opt.onProgress(m, fr); } catch (e) {} };
    var ix = index(job), st = stats(job, null, ix), stamp = fmtAt(now()), by = ascii(opt.by || "");
    ix.svWhere = opt.svWhere || null; ix.sv = typeof opt.sv === "function" ? opt.sv : null; // Database Labeler: every scanned ID marked ONLINE (in the .svdb) or OFFLINE
    var pages = []; job.zones.forEach(function (z) { if (z.page && !z.net && pages.indexOf(z.page) < 0) pages.push(z.page); }); pages.sort(function (a, b) { return a - b; });
    var plan = job.hand ? handPlan(clone(job)) : null; // a hand-built job: its pages are drawn as vector (the riser first)
    if (plan) pages = plan.pages.map(function (x, i) { return i + 1; });
    var doc = null, first = true, letter = []; // letter: the cover and table pages (they get "Page n of N" at the foot)
    // the cover and table pages are the same size as the drawing pages (user, Dec 23 2026): laid out on a letter-like grid
    // (612 pt on the short side, as before) and scaled up to the drawing page by one PDF transform
    var pgOf = function (p) { return (plan ? plan.pages[p - 1] : job.source.pages[p - 1]) || { w: 3456, h: 2592 }; };
    var lpOf = function (pg) { if (!pg || !pg.w || !pg.h) return { W: 792, H: 612, w: 792, h: 612, s: 1 }; var r = pg.w / pg.h, L = r >= 792 / 612 ? { W: 612 * r, H: 612 } : { W: 792, H: 792 / r }; L.w = pg.w; L.h = pg.h; L.s = pg.w / L.W; return L; };
    // (the size most drawing pages have; a hand-built job's riser page is shorter than its port pages)
    var common = null, seen = {}; pages.forEach(function (p) { var g = pgOf(p), k = Math.round(g.w) + "x" + Math.round(g.h); seen[k] = (seen[k] || 0) + 1; if (!common || seen[k] > seen[common.k] || (seen[k] === seen[common.k] && g.w * g.h > common.g.w * common.g.h)) common = { k: k, g: g }; });
    var lpCover = lpOf(common ? common.g : null), lpTable = lpCover, lpNow = lpCover, lpPage = {}, inQ = false;
    var fmt = function (n) { return (Math.round(n * 1e5) / 1e5).toString(); };
    var enter = function (L) { if (L.s !== 1) { doc.internal.write("q " + fmt(L.s) + " 0 0 " + fmt(L.s) + " 0 " + fmt(L.h - L.s * L.h) + " cm"); inQ = true; } };
    var leave = function () { if (inQ) { doc.internal.write("Q"); inQ = false; } };
    var newPage = function (w, h) { leave(); var o = w > h ? "l" : "p"; if (first) { doc = new J({ unit: "pt", format: [w, h], orientation: o, compress: true }); first = false; } else doc.addPage([w, h], o); };
    var P = { newPage: function () { var L = lpNow; newPage(L.w, L.h); enter(L); var n = doc.getNumberOfPages(); letter.push(n); lpPage[n] = L; }, get W() { return lpNow.W; }, get H() { return lpNow.H; }, get doc() { return doc; } };
    say("Cover page", 0);
    coverPage(job, ix, st, P, stamp, by, opt);
    for (var pi = 0; pi < pages.length; pi++) {
      var p = pages[pi], pg = pgOf(p), f = plan ? HL.f : fsOf(job, p);
      say("Drawing riser page " + (pi + 1) + " of " + pages.length, pi / (pages.length + 2));
      newPage(pg.w, pg.h);
      var zs = job.zones.filter(function (z) { return z.page === p && !z.net; });
      // the whole page first (network riser, cables, notes), then the sharper one-line crops over it
      var pinf = plan ? null : pageInfo(job, p), tl = [];
      if (plan) handDraw(plan.pages[p - 1].ops, pdfPen(doc));
      if (pinf) pinf.tiles.forEach(function (t, i) { var im0 = images[tileKey(p, i)]; if (!t.blank && im0) tl.push({ im: im0, rect: t.rect, crc: t.crc }); });
      for (var ti = 0; ti < tl.length; ti++) { var tu = new Uint8Array(await tl[ti].im.arrayBuffer()), tr = tl[ti].rect; doc.addImage(tu, "JPEG", tr[0], tr[1], tr[2] - tr[0], tr[3] - tr[1], "p" + tl[ti].crc, "NONE"); }
      for (var zi = 0; zi < zs.length; zi++) {
        var z = zs[zi], im = images[z.key];
        if (plan) continue;
        if (im && z.img) { var u8 = new Uint8Array(await im.arrayBuffer()), r = z.img.rect; doc.addImage(u8, "JPEG", r[0], r[1], r[2] - r[0], r[3] - r[1], "z" + z.img.crc, "NONE"); }
        else if (z.box && !tl.length) { doc.setDrawColor(150); doc.setLineWidth(1); doc.rect(z.box[0], z.box[1], z.box[2] - z.box[0], z.box[3] - z.box[1], "S"); doc.setFont("helvetica", "normal"); doc.setFontSize(2 * f); doc.setTextColor(90); doc.text(ascii(zoneTitle(z)) + " (drawing not available in this file)", z.box[0] + f, z.box[1] + 2.5 * f); }
      }
      say("Finding blank spots for the IDs on page " + (pi + 1), (pi + 0.5) / (pages.length + 2));
      var ink = null; try { ink = await inkMap(zs, images, pg, f, tl); } catch (e) { ink = null; }
      // the header line goes in a corner with no drawing under it (top left when it is blank, as before)
      var hs = 1.6 * f, ps = stats(job, zs, ix), pc = ix.sv ? svCount(zs, ix) : null;
      var txt = pc ? ascii(job.job) + "  -  page " + p + "  -  SensorView check: " + pc.on + " online, " + pc.off + " offline" + (pc.todo ? ", " + pc.todo + " not scanned" : "") + " on this page  -  " + stamp + (by ? " by " + by : "") + "  -  Tasky lite Database Labeler"
        : ascii(job.job) + "  -  page " + p + "  -  " + (ps.total ? ps.done + " of " + ps.total + " done on this page  -  " : "") + "job " + Math.floor(st.pct) + "% done  -  exported " + stamp + (by ? " by " + by : "") + "  -  " + ascii(opt.app || "Tasky Scan");
      doc.setFont("helvetica", "bold"); doc.setFontSize(hs); var tw = doc.getTextWidth(txt), hw = tw * 1.05 + hs, hh = hs * 1.6; // a little spare: viewers' bold fonts run wider
      var corners = [[4, 4], [4, pg.h - hh - 4], [pg.w - hw - 4, 4], [pg.w - hw - 4, pg.h - hh - 4]], hb = null;
      // with the whole page drawn every corner has ink (border, title block): also try spots along the top and bottom edges
      if (ink) for (var hx = 4 + hw / 4; hx < pg.w - hw - 4; hx += hw / 4) { corners.push([hx, 4]); corners.push([hx, pg.h - hh - 4]); }
      for (var ci = 0; ci < corners.length; ci++) { var hr = [corners[ci][0], corners[ci][1], corners[ci][0] + hw, corners[ci][1] + hh], n0 = ink ? ink.count(hr) : 0; if (!hb || n0 < hb.n) hb = { r: hr, n: n0 }; if (!n0) break; }
      var lay = layoutPage(job, p, ix, ink, [hb.r]);
      lay.forEach(function (L) { if (L.virt && !L.spec) extraBox(doc, L.anchor, L.d, null, f); });
      lay.forEach(function (L) { if (L.spec) drawStamp(doc, L, f); });
      // header line
      doc.setFont("helvetica", "bold"); doc.setFontSize(hs);
      doc.setFillColor(255, 255, 255); doc.setDrawColor(29, 40, 51); doc.setLineWidth(0.6); doc.rect(hb.r[0], hb.r[1], hw, hh, "FD"); doc.setTextColor(29, 40, 51); doc.text(txt, hb.r[0] + hs / 2, hb.r[1] + hs * 1.15);
      await sleep0();
    }
    // opt.table false: the copy sent to the installers' phones (cover + riser pages; the device table is for the office copy)
    if (opt.table !== false) { say("Writing the device table", pages.length / (pages.length + 2)); lpNow = lpTable; tablePages(job, ix, st, P, stamp, by); }
    leave();
    var nPg = doc.getNumberOfPages();
    letter.forEach(function (n) { var L = lpPage[n]; doc.setPage(n); enter(L); doc.setFont("helvetica", "normal"); doc.setFontSize(8); doc.setTextColor(140, 150, 160); doc.text("Page " + n + " of " + nPg, L.W - 30, L.H - 12, { align: "right" }); leave(); });
    var json = JSON.stringify(job);
    doc.setProperties({ title: ascii(job.job) + (ix.sv ? " - online / offline (" + (ix.svWhere ? "Eclypse" : "SensorView") + " check)" : " - wiring diagram scan"), subject: "Tasky Scan job: " + st.done + " of " + st.total + " devices done (" + st.pct + "%)", author: by, keywords: "tasky-scan v" + V, creator: ascii(opt.app || "Tasky Scan") + (opt.version ? " " + ascii(opt.version) : "") });
    try { if (doc.viewerPreferences) doc.viewerPreferences({ DisplayDocTitle: true }); } catch (e) {} // the viewer's title bar shows the job, not the file name
    doc.addMetadata(MARK_A + toB64(json) + MARK_B, "https://tasky.local/scan/1");
    say("Saving", 1);
    return doc.output("blob");
  }
  // QR code modules (BitMatrix) from the zxing library, when the page has it loaded
  function qrMatrix(text) {
    var Z = root.ZXing; if (!Z || !Z.QRCodeWriter) return null;
    try { var hints = new Map(); hints.set(Z.EncodeHintType.MARGIN, 0); return new Z.QRCodeWriter().encode(text, Z.BarcodeFormat.QR_CODE, 1, 1, hints); } catch (e) { return null; }
  }
  function drawQr(doc, text, x, y, size) {
    var m = qrMatrix(text); if (!m) return false;
    var n = m.getWidth(), u = size / n; doc.setFillColor(0, 0, 0);
    for (var r = 0; r < n; r++) { var c0 = -1; for (var c = 0; c <= n; c++) { var on = c < n && m.get(c, r); if (on && c0 < 0) c0 = c; if (!on && c0 >= 0) { doc.rect(x + c0 * u, y + r * u, (c - c0) * u + 0.05, u + 0.05, "F"); c0 = -1; } } }
    return true;
  }
  var LINK_SCAN = "https://polybius11.github.io/tasky-scan/";
  // the Tasky lite logo (240 px JPEG on the cover band's navy), inline so every app can print it offline
  var LOGO_JPG = "data:image/jpeg;base64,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";
  // page 1: the job at a glance (the same numbers as the progress line on screen), who made the file, when, with which app
  function coverPage(job, ix, st, P, stamp, by, opt) {
    P.newPage(); var W = P.W, H = P.H, M = 40, doc = P.doc;
    var font = function (sz, b, col) { doc.setFont("helvetica", b ? "bold" : "normal"); doc.setFontSize(sz); var c = col || [24, 33, 43]; doc.setTextColor(c[0], c[1], c[2]); };
    // band: logo, Tasky lite, which app made it
    doc.setFillColor(20, 28, 48); doc.rect(0, 0, W, 104, "F");
    try { doc.addImage(LOGO_JPG, "JPEG", M, 16, 72, 72, "taskylogo", "NONE"); } catch (e) {}
    font(32, true, [255, 255, 255]); doc.text("Tasky lite", M + 90, 56);
    font(13, false, [159, 196, 255]); doc.text(ascii(opt.app || "Tasky Scan") + "  -  " + (ix.sv ? "wiring diagram online / offline" : "wiring diagram scan"), M + 91, 80);
    font(10, false, [200, 212, 230]); doc.text(stamp, W - M, 56, { align: "right" }); if (by) doc.text(ascii(by), W - M, 72, { align: "right" });
    var y = 146;
    font(22, true); doc.splitTextToSize(ascii(job.job || "Scan job"), W - 2 * M).slice(0, 2).forEach(function (l) { doc.text(l, M, y); y += 26; });
    var src = srcName(job); if (src) { font(10, false, [93, 107, 122]); doc.text(ascii(src).slice(0, 140), M, y - 8); } y += 26;
    // progress
    var pct = Math.floor(st.pct), ok = st.done >= st.total, green = [29, 122, 62];
    font(60, true, ok ? green : [24, 33, 43]); doc.text(pct + "%", M, y + 50);
    var bx = M + 190, bw = W - M - bx, by0 = y + 8;
    doc.setFillColor(226, 231, 237); doc.roundedRect(bx, by0, bw, 20, 4, 4, "F");
    if (pct > 0) { doc.setFillColor(green[0], green[1], green[2]); doc.roundedRect(bx, by0, Math.max(8, bw * Math.min(100, pct) / 100), 20, 4, 4, "F"); }
    var t1 = st.done + " of " + st.total + " devices done"; font(14, true); doc.text(t1, bx, by0 + 42); var w1 = doc.getTextWidth(t1);
    font(11, false, [60, 70, 82]); doc.text("(" + st.scanned + " scanned, " + st.skipped + " skipped with a note)", bx + w1 + 8, by0 + 42);
    font(12); doc.text(st.done >= st.total ? "Nothing left to scan." : "Left: " + leftList(st, "  -  "), bx, by0 + 62);
    y = by0 + 84;
    var warn = [];
    if (ix.sv) { var tc = svCount(job.zones, ix); warn.push([tc.on + " online, " + tc.off + " offline in SensorView" + (tc.todo ? " (" + tc.todo + " not scanned)" : ""), tc.off ? [198, 40, 40] : green]); }
    if (st.skipNoNote) warn.push([st.skipNoNote + " skipped without a note (they do not count as done)", [138, 93, 0]]);
    if (st.conflicts) warn.push([st.conflicts + " CONFLICT" + (st.conflicts > 1 ? "S" : "") + ": scanned with two different IDs", [198, 40, 40]]);
    if (st.dupes) warn.push([st.dupes + " device" + (st.dupes > 1 ? "s share" : " shares") + " an ID with another device", [194, 94, 0]]);
    if (st.extras) warn.push([st.extras + " extra device" + (st.extras > 1 ? "s" : "") + " found that " + (st.extras > 1 ? "are" : "is") + " not on the drawing", [21, 101, 192]]);
    warn.forEach(function (w0) { font(11.5, true, w0[1]); doc.text(ascii(w0[0]), bx, y); y += 17; });
    // who / when / which app
    y = Math.max(y + 8, 352); doc.setDrawColor(210, 216, 224); doc.setLineWidth(0.8); doc.line(M, y - 14, W - M, y - 14);
    var who = {}; job.zones.forEach(function (z) { liveDevs(z).forEach(function (d) { recsOf(d).forEach(function (r) { var k = r.by || "(no name)"; who[k] = (who[k] || 0) + 1; }); }); });
    var rows = [["Generated by", by || "(no name set)"], ["Date and time", stamp], ["App", (opt.app || "Tasky Scan") + (opt.version ? " " + opt.version : "")], ["Job started", fmtAt(job.createdAt)],
      ["Scanned by", Object.keys(who).map(function (k) { return k + " (" + who[k] + ")"; }).join(", ") || "-"]];
    rows.forEach(function (r) { font(10, true, [93, 107, 122]); doc.text(r[0], M, y); font(11, false); var ls = doc.splitTextToSize(ascii(r[1]), 300).slice(0, 3); ls.forEach(function (l, i) { doc.text(l, M + 92, y + i * 13.5); }); y += 14 + 13.5 * ls.length; });
    // QR code: open Tasky Scan (the Tasky lite download code is gone: user, Dec 23 2026)
    var qs = 112, qy = 356, qx = [W - M - qs - 6];
    [[LINK_SCAN, "Open Tasky Scan", "polybius11.github.io/tasky-scan"]].forEach(function (q, i) {
      var x = qx[i], okq = drawQr(doc, q[0], x, qy, qs);
      if (!okq) { doc.setDrawColor(190); doc.rect(x, qy, qs, qs, "S"); }
      font(11, true); doc.text(q[1], x + qs / 2, qy + qs + 18, { align: "center" });
      font(7.5, false, [93, 107, 122]); doc.text(q[2], x + qs / 2, qy + qs + 30, { align: "center" });
    });
    font(8, false, [140, 150, 160]); doc.text("The scan job is inside this PDF: open it in Tasky Scan or the Tasky lite Barcode scanner to continue.", M, H - 24);
  }
  // the cover's / table's source line: the wiring diagram's file name, or that the job was built by hand (no drawing)
  function srcName(job) { var n = job.source && job.source.name; return job.hand ? "Built in Tasky Scan (no wiring diagram)" : n ? "Wiring diagram: " + n : ""; }
  function tablePages(job, ix, st, P, stamp, by) {
    P.newPage(); var W = P.W, H = P.H, M = 30, doc = P.doc;
    var y = M, line = function (txt, size, bold, col) { doc.setFont("helvetica", bold ? "bold" : "normal"); doc.setFontSize(size); var c = col || [24, 33, 43]; doc.setTextColor(c[0], c[1], c[2]);
      doc.splitTextToSize(ascii(txt), W - 2 * M).forEach(function (l) { if (y > H - M - size) { P.newPage(); doc = P.doc; y = M; doc.setFont("helvetica", bold ? "bold" : "normal"); doc.setFontSize(size); doc.setTextColor(c[0], c[1], c[2]); } doc.text(l, M, y + size); y += size * 1.45; }); };
    var ecyName = {}; (job.ecys || []).forEach(function (e) { ecyName[e.key] = e.name; });
    line(job.job + (ix.sv ? " - online / offline (" + (ix.svWhere ? "Eclypse" : "SensorView") + " check)" : " - barcode scan summary"), 18, true);
    line(["Exported " + stamp + (by ? " by " + by : ""), srcName(job), "job started " + fmtAt(job.createdAt)].filter(Boolean).join(" - "), 9, false, [93, 107, 122]);
    y += 4;
    if (ix.sv) { // Database Labeler: the scanned IDs checked against the SensorView database(s)
      var tc = svCount(job.zones, ix);
      line(tc.on + " online, " + tc.off + " offline (" + (tc.on + tc.off) + " scanned devices checked against SensorView)", 13, true, tc.off ? [198, 40, 40] : [29, 122, 62]);
      line("Online = the scanned ID is in the SensorView database (.svdb). Offline = it is not. " + (tc.todo ? tc.todo + " device" + (tc.todo > 1 ? "s on the drawing were" : " on the drawing was") + " not scanned (or skipped), so they could not be checked." : ""), 9.5);
      var offs = []; job.zones.forEach(function (z) { var ds = liveDevs(z).filter(function (d) { var v = svOf(ix, d); return v && !v.on; }); if (ds.length) offs.push({ z: z, ds: ds }); });
      if (offs.length) { y += 4; line("OFFLINE, port by port:", 11, true, [198, 40, 40]);
        offs.forEach(function (o) { line("  " + (ecyName[o.z.ecy] || o.z.ecy || "Standalone") + "  >  " + zoneTitle(o.z) + ":  " + o.ds.map(function (d) { return [d.model || d.tag || (d.extra ? "extra " + extraWord(d).toLowerCase() : ""), d.n ? "#" + d.n : "", recsOf(d).map(function (r) { return showId(r.id); }).join(" / ")].filter(Boolean).join(" "); }).join(",  "), 8.5, false, [198, 40, 40]); }); }
      y += 4;
    }
    line(Math.floor(st.pct) + "% done: " + st.done + " of " + st.total + " devices on the risers (" + st.scanned + " scanned, " + st.skipped + " skipped with a note)", 13, true, st.pct >= 100 ? [29, 122, 62] : [24, 33, 43]);
    if (st.done < st.total) line("Left to scan: " + leftList(st, ", ") + (st.left.other ? " (other = bridges, Eclypses, power supplies, fixtures...)" : ""), 10);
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
    y += 4; if (ix.sv) line("How to read the drawings: green box = ONLINE (the scanned ID is in SensorView), red box = OFFLINE (it is not), each with the date, time and who scanned it; \"WIRED TO\" = SensorView has the device on another bridge / port than drawn; red CONFLICT = two different IDs were scanned for one device (the one SensorView has is named); grey = skipped (with the note); devices with no box were not scanned. The scan job is inside this PDF too: it opens in the Barcode scanner, Tasky Scan and Database Labeler.", 8.5, false, [93, 107, 122]);
    else line("How to read the drawings: green box = scanned ID with date, time and who scanned it; red box = CONFLICT (two different IDs for one device, both shown); orange = the same ID is also on another device; grey = skipped (with the note). The whole scan job is inside this PDF: open it in the Tasky lite Barcode scanner or Tasky Scan to continue.", 8.5, false, [93, 107, 122]);
    // the device table
    var cols = [["Bridge", 40], ["Port", 26], ["Room", 124], ["Model", 92], ["Tag", 38], ["#", 22], ["ID", 54], ["Scanned by", 70], ["Date / time", 66], ["Status / notes", 200]];
    var x0 = M, rowH = 11.2, hdr = function () { doc.setFillColor(29, 40, 51); doc.rect(x0, y, W - 2 * M, rowH + 2, "F"); doc.setFont("helvetica", "bold"); doc.setFontSize(7.5); doc.setTextColor(255, 255, 255); var x = x0 + 2; cols.forEach(function (c) { doc.text(c[0], x, y + 8.6); x += c[1]; }); y += rowH + 3; };
    var fit = function (s, w) { s = ascii(s); while (s.length > 1 && doc.getTextWidth(s) > w - 3) s = s.slice(0, -2) + "~"; return s; };
    y += 8; if (y > H - 80) { P.newPage(); doc = P.doc; y = M; }
    line("Every device", 12, true); hdr();
    var lastZ = null;
    job.zones.forEach(function (z) { liveDevs(z).forEach(function (d) {
      doc.setFont("helvetica", "normal"); doc.setFontSize(7.2);
      var s = status(d), r0 = d.scan, notes = [], sv = svOf(ix, d);
      if (sv) notes.push(sv.on ? "ONLINE" + (s === "conflict" ? " (" + showId(sv.id) + ")" : "") + (sv.wired ? ", wired to " + sv.wired : "") : "OFFLINE");
      if (s === "conflict") notes.push("CONFLICT: also " + d.conflict.map(function (c) { return c.id + " (" + (c.by || "?") + " " + fmtAt(c.at) + ")"; }).join(", "));
      if (s === "skipped") notes.push("SKIPPED: " + d.skip.note + " (" + (d.skip.by || "?") + " " + fmtAt(d.skip.at) + ")");
      if (s === "skipnote") notes.push("Skipped, no note (not done)");
      if (s === "todo") notes.push("not scanned");
      if (d.extra) notes.push("EXTRA, not on the drawing");
      if (r0 && (ix.byId.get(r0.id) || []).length > 1) notes.push("Same ID also on " + ix.byId.get(r0.id).filter(function (k) { return k !== d.key; }).map(function (k) { return where(job, k, ix); }).join(", "));
      if (r0 && r0.how && s !== "todo") notes.push("(" + r0.how + ")");
      var nl = doc.splitTextToSize(ascii(notes.join(" ")), cols[cols.length - 1][1] - 3).slice(0, 3), rh = rowH + (nl.length - 1) * 8.2;
      // a port's band row (Eclypse > bridge port - room); again on a new page with "(continued)" when a port runs over the page end
      var band = function (more) { doc.setFillColor(232, 236, 241); doc.rect(x0, y - 0.5, W - 2 * M, rowH, "F"); doc.setFont("helvetica", "bold"); doc.setFontSize(7.5); doc.setTextColor(24, 33, 43); doc.text(fit((ecyName[z.ecy] || z.ecy || "Standalone") + "  >  " + zoneTitle(z) + (z.floor ? "  (" + z.floor + ")" : "") + (more ? "  (continued)" : ""), W - 2 * M), x0 + 2, y + 7.6); y += rowH; };
      // a new port's band never sits alone at the foot of a page: room for the band and its first row, else a new page
      if (y > H - M - rh - (lastZ !== z ? rowH : 0)) { P.newPage(); doc = P.doc; y = M; hdr(); if (lastZ === z) band(true); }
      if (lastZ !== z) { lastZ = z; band(false); }
      var vals = [z.net === "ecy" ? "" : z.bridge, z.port, d.room || z.room || z.floor || "", d.model, d.tag, d.n, r0 ? showId(r0.id) : "", r0 ? r0.by : "", r0 ? fmtAt(r0.at) : "", notes.join(" ")];
      var col = s === "conflict" || (sv && !sv.on) ? [198, 40, 40] : sv && sv.on ? [29, 122, 62] : s === "todo" || s === "skipnote" ? [120, 130, 140] : [24, 33, 43];
      var x = x0 + 2; doc.setFontSize(7.2);
      vals.forEach(function (v, i) { var last = i === vals.length - 1; doc.setFont(i === 6 ? "courier" : "helvetica", i === 6 ? "bold" : "normal"); doc.setTextColor(col[0], col[1], col[2]);
        if (last) nl.forEach(function (l, k) { doc.text(l, x, y + 7.8 + k * 8.2); }); else doc.text(fit(v, cols[i][1]), x, y + 7.8); x += cols[i][1]; });
      doc.setDrawColor(220); doc.setLineWidth(0.3); doc.line(x0, y + rh - 0.5, W - M, y + rh - 0.5);
      y += rh;
    }); });
  }

  /* ---------- sounds (WebAudio) ---------- */
  var AC = null, muted = false;
  function ac() { if (!AC) { try { AC = new (root.AudioContext || root.webkitAudioContext)(); } catch (e) { AC = null; } } if (AC && AC.state === "suspended") try { AC.resume(); } catch (e) {} return AC; }
  function tone(freq, dur, at, type, vol) { var a = ac(); if (!a || muted) return; var o = a.createOscillator(), g = a.createGain(), t0 = a.currentTime + (at || 0);
    o.type = type || "sine"; o.frequency.value = freq; g.gain.setValueAtTime(0.0001, t0); g.gain.exponentialRampToValueAtTime(vol || 0.25, t0 + 0.01); g.gain.exponentialRampToValueAtTime(0.0001, t0 + dur);
    o.connect(g); g.connect(a.destination); o.start(t0); o.stop(t0 + dur + 0.02); }
  var Sound = {
    unlock: function () { ac(); },
    good: function () { tone(1760, 0.09); }, // beeps only, no vibration (the user's rule)
    bad: function () { tone(140, 0.35, 0, "square", 0.18); },
    done: function () { tone(1320, 0.1); tone(1760, 0.14, 0.15); },
    setMuted: function (v) { muted = !!v; }, get muted() { return muted; }
  };

  /* ---------- USB barcode scanners (they type fast and press Enter) ----------
     onScan(text) for a burst of keys ending in Enter (or a long fast burst); onKey(event) for a single key pressed by a person
     (a short wait tells the two apart, so the A in a scanned ID never triggers the A shortcut). Keys typed into inputs are left alone. */
  function wedge(onScan, onKey, opt) {
    opt = opt || {}; var buf = [], timer = null, GAP = opt.gap || 45, lastAt = -1e9; // lastAt: the last key that went into a scan
    var flush = function () { timer = null; var b = buf; buf = []; if (!b.length) return;
      var txt = b.map(function (x) { return x.k; }).join(""), fast = b.length > 1 && (b[b.length - 1].t - b[0].t) / (b.length - 1) < GAP;
      if (b.length >= 8 && fast) onScan(txt.trim()); else b.forEach(function (x) { onKey(x.e); }); };
    var h = function (e) {
      var tg = e.target, typing = tg && (tg.tagName === "INPUT" || tg.tagName === "TEXTAREA" || tg.tagName === "SELECT" || tg.isContentEditable);
      if (typing || e.ctrlKey || e.metaKey || e.altKey || (opt.enabled && !opt.enabled())) return;
      var tm = performance.now();
      // Space / Enter on a button presses it, but not right after a scan (a scanner that ends with CR + LF sends a second Enter)
      if (!buf.length && tm - lastAt > 300 && (e.key === " " || e.key === "Enter") && tg && tg.closest && tg.closest("button,a[href],[role=button],summary")) return;
      if (e.key === "Enter") { e.preventDefault(); var b = buf; buf = []; clearTimeout(timer); timer = null; if (b.length) lastAt = tm;
        if (b.length >= 4) { onScan(b.map(function (x) { return x.k; }).join("").trim()); return; } b.forEach(function (x) { onKey(x.e); }); onKey(e); return; }
      if (e.key.length === 1 || e.key === "Backspace" || e.key === "Escape" || e.key === "Tab" || /^Arrow/.test(e.key)) {
        if (e.key.length !== 1) { if (buf.length) { clearTimeout(timer); flush(); } onKey(e); return; }
        if (buf.length && tm - buf[buf.length - 1].t > 250) { clearTimeout(timer); flush(); }
        e.preventDefault(); lastAt = tm; buf.push({ k: e.key, t: tm, e: { key: e.key, code: e.code, shiftKey: e.shiftKey, preventDefault: function () {}, target: e.target } });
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

  /* ---------- ZXing off the main thread (the website on a phone with no BarcodeDetector, e.g. iPhone Safari) ----------
     The live camera used to run ZXing (TRY_HARDER) on the page itself every ~110 ms and the screen stuttered. A Web Worker
     made from a Blob URL loads the same lib/zxing.min.js the page loaded (its absolute URL) and reads the frames there.
     No worker (file://, a blocked worker, a load error, no answer for 5 s): the camera reads on the page as before. */
  var ZXW_SRC = "var R=null,H=null;function rd(){if(R)return R;var Z=self.ZXing;H=new Map();H.set(Z.DecodeHintType.POSSIBLE_FORMATS,[Z.BarcodeFormat.QR_CODE,Z.BarcodeFormat.CODE_128,Z.BarcodeFormat.CODE_39,Z.BarcodeFormat.DATA_MATRIX]);H.set(Z.DecodeHintType.TRY_HARDER,true);R=new Z.MultiFormatReader();R.setHints(H);return R;}\n" +
    "function dec(px,w,h,n){var Z=self.ZXing,out=[],lum=new Uint8ClampedArray(w*h);for(var i=0,j=0;i<lum.length;i++,j+=4)lum[i]=(px[j]*77+px[j+1]*150+px[j+2]*29)>>8;rd();\n" +
    " for(var p=0;p<n;p++){var r=null;try{r=R.decode(new Z.BinaryBitmap(new Z.HybridBinarizer(new Z.RGBLuminanceSource(lum,w,h))),H);}catch(e){}if(!r)break;out.push(r.getText());var q=r.getResultPoints()||[];if(!q.length)break;\n" +
    "  var X=q.map(function(a){return a.getX();}),Y=q.map(function(a){return a.getY();}),x0=Math.min.apply(null,X),x1=Math.max.apply(null,X),y0=Math.min.apply(null,Y),y1=Math.max.apply(null,Y),sz=Math.max(x1-x0,y1-y0,20),pd=sz*(q.length<=2?0.3:0.18);\n" +
    "  var a0=Math.max(0,Math.floor(x0-pd)),a1=Math.min(w,Math.ceil(x1+pd)),b0=Math.max(0,Math.floor(y0-pd)),b1=Math.min(h,Math.ceil(y1+pd));for(var y=b0;y<b1;y++)lum.fill(255,y*w+a0,y*w+a1);}\n" + // the code read is painted white, then the next one is looked for
    " return out;}\n" +
    "onmessage=function(e){var m=e.data;if(m.src)importScripts(m.src);if(!self.ZXing||!self.ZXing.MultiFormatReader)throw new Error('no ZXing');if(m.src){postMessage({ready:1});return;}var t=[];try{t=dec(new Uint8ClampedArray(m.buf),m.w,m.h,m.n||2);}catch(x){}postMessage({id:m.id,texts:t});};";
  var zxw = null, zxwBad = false, zxwSeq = 0, zxwWait = new Map();
  function zxwFail() { zxwBad = true; var w = zxw; zxw = null; try { if (w) w.terminate(); } catch (e) {} zxwWait.forEach(function (p) { clearTimeout(p.t); p.res(null); }); zxwWait.clear(); }
  function zxWorker() {
    if (zxw || zxwBad) return zxw;
    try {
      if (typeof Worker === "undefined" || typeof Blob === "undefined" || !root.URL || !URL.createObjectURL || typeof document === "undefined") { zxwBad = true; return null; }
      if (!root.location || root.location.protocol === "file:") { zxwBad = true; return null; } // a file:// page cannot load the library into a worker
      var tag = Array.prototype.find.call(document.getElementsByTagName("script"), function (s) { return /(^|\/)zxing(\.min)?\.js(\?|#|$)/i.test(s.src || ""); });
      if (!tag || !/^https?:/i.test(tag.src)) { zxwBad = true; return null; }
      var url = URL.createObjectURL(new Blob([ZXW_SRC], { type: "text/javascript" })), w = new Worker(url);
      setTimeout(function () { try { URL.revokeObjectURL(url); } catch (e) {} }, 30000);
      w.onerror = function (e) { try { e.preventDefault(); } catch (x) {} zxwFail(); }; // e.g. the library did not load in the worker
      w.onmessageerror = function () { zxwFail(); };
      w.onmessage = function (e) { var m = e.data || {}, p = zxwWait.get(m.id); if (!p) return; zxwWait.delete(m.id); clearTimeout(p.t); p.res(Array.isArray(m.texts) ? m.texts : []); };
      w.postMessage({ src: tag.src }); // its absolute URL: a Blob worker cannot find "lib/zxing.min.js" on its own
      zxw = w; return w;
    } catch (e) { zxwFail(); return null; } // e.g. the page's Content-Security-Policy does not allow it
  }
  // one frame (RGBA pixels) read in the worker: the texts found, or null when the worker failed (read it on the page then)
  function zxwDecode(im, maxN) {
    var w = zxWorker(); if (!w) return Promise.resolve(null);
    return new Promise(function (res) {
      var id = ++zxwSeq, p = { res: res, t: setTimeout(function () { zxwFail(); }, 5000) }; // no answer: the worker is stuck or never loaded
      zxwWait.set(id, p);
      try { w.postMessage({ id: id, w: im.width, h: im.height, n: maxN || 2, buf: im.data.buffer }, [im.data.buffer]); } catch (e) { zxwFail(); }
    });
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
          var texts = [], wt = null;
          if (det) { try { (await det.detect(cv)).forEach(function (r) { texts.push(r.rawValue); }); } catch (e) {} }
          else {
            // ZXing: in the worker (one frame at a time: the next is taken after this answer); on the page when there is none
            if (opt.worker !== false && zxWorker()) wt = await zxwDecode(ctx.getImageData(0, 0, cv.width, cv.height), 2);
            if (wt) texts = wt; else zxDecodeAll(ctx, cv.width, cv.height, 2).forEach(function (r) { texts.push(r.text); });
          }
          if (run) texts.forEach(function (x) { onText(x); }); // not after stop() (a worker answer can come in after it)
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
    r.onsuccess = function () { var d = r.result; d.onversionchange = function () { try { d.close(); } catch (e) {} dbp = null; }; d.onclose = function () { dbp = null; }; res(d); };
    r.onerror = function () { dbp = null; rej(r.error); }; r.onblocked = function () { /* another tab still has v1 open: it closes on versionchange */ }; }); return dbp; }
  // iPhone: after the app has been in the background the storage connection can be lost ("Connection to Indexed Database server
  // lost", InvalidStateError / UnknownError) and every save fails until it is opened again: open it again and try once more
  function tx1(store, mode, fn) { return db().then(function (d) { return new Promise(function (res, rej) { var t2 = d.transaction(store, mode), s = t2.objectStore(store), out = fn(s); t2.oncomplete = function () { res(typeof IDBRequest !== "undefined" && out instanceof IDBRequest ? out.result : out); /* a get that finds nothing gives undefined, not the request */ }; t2.onerror = function () { rej(t2.error); }; t2.onabort = function () { rej(t2.error); }; }); }); }
  function tx(store, mode, fn) { return tx1(store, mode, fn).catch(function (e) { var n = e && e.name; if (n === "QuotaExceededError" || n === "ConstraintError" || n === "DataError" || n === "DataCloneError") throw e;
    var old = dbp; dbp = null; if (old) old.then(function (d) { try { d.close(); } catch (x) {} }, function () {}); return tx1(store, mode, fn); }); }
  /* The Jobs list: a small summary row per job, kept in the same "jobs" store under "~sum|" + job id (no new store, so no DB
     version change; older copies of this file skip these rows, they have no .job.zones). putJob writes it with the job, so
     the list no longer loads every job in full (up to 6000 log rows each). Jobs saved before this have none: list() makes
     them once from the full job and saves them. A summary left with no job (removed by an older copy) is dropped. */
  var SUM = "~sum|";
  function summaryOf(rec) { // rec = the saved record {job, savedAt}; null when it is not a job
    if (!rec || !rec.job || !rec.job.zones) return null;
    var st = stats(rec.job); return { id: rec.job.id, job: rec.job.job, savedAt: rec.savedAt, updatedAt: rec.job.updatedAt || "", pct: st.pct, total: st.total, done: st.done };
  }
  // the list as the Jobs screen shows it: newest save first (the same order list() always gave)
  function sortSummaries(a) { return a.filter(function (r) { return r && !r.none; }).map(function (r) { return { id: r.id, job: r.job, savedAt: r.savedAt, updatedAt: r.updatedAt || "", pct: r.pct, total: r.total, done: r.done }; }).sort(function (a2, b) { return a2.savedAt < b.savedAt ? 1 : -1; }); }
  var Saved = {
    putJob: function (job) { return tx("jobs", "readwrite", function (s) { var at = now(), sm = null; s.put({ job: job, savedAt: at }, job.id);
      try { sm = summaryOf({ job: job, savedAt: at }); } catch (e) {}
      if (sm) s.put(sm, SUM + job.id); else s.delete(SUM + job.id); }); }, // no summary: list() makes it again from the job
    getJob: function (id) { return tx("jobs", "readonly", function (s) { return s.get(id); }).then(function (r) { return r && r.job; }); },
    list: function () {
      var range = function () { return IDBKeyRange.bound(SUM, SUM + "\uffff"); };
      return tx("jobs", "readonly", function (s) { return { keys: s.getAllKeys(), sums: s.getAll(range()) }; }).then(function (o) {
        var ids = [], have = new Map(), gone = [];
        (o.keys.result || []).forEach(function (k) { k = String(k); if (k.indexOf(SUM) !== 0) ids.push(k); });
        var idSet = new Set(ids);
        (o.sums.result || []).forEach(function (r) { if (!r || r.id == null) return; if (idSet.has(String(r.id))) have.set(String(r.id), r); else gone.push(String(r.id)); });
        var missing = ids.filter(function (id) { return !have.has(id); });
        if (!missing.length && !gone.length) return sortSummaries(Array.from(have.values()));
        // once per job saved before summaries: read it in full (one at a time), make its summary
        var made = [];
        return missing.reduce(function (p, id) { return p.then(function () { return tx("jobs", "readonly", function (s) { return s.get(id); }).then(function (rec) {
          var sm = null; try { sm = summaryOf(rec); } catch (e) {}
          made.push(sm || { id: id, none: 1 }); // not a job (or unreadable): remembered, so it is not read in full every time
          if (sm) have.set(id, sm);
        }, function () {}); }); }, Promise.resolve()).then(function () {
          // saved only where there is still no summary (a putJob in the meantime wrote a newer one) / still no job
          return tx("jobs", "readwrite", function (s) {
            made.forEach(function (sm) { var g = s.get(SUM + sm.id); g.onsuccess = function () { if (!g.result) s.put(sm, SUM + sm.id); }; });
            gone.forEach(function (id) { var c = s.count(id); c.onsuccess = function () { if (!c.result) s.delete(SUM + id); }; });
          }).catch(function () {}); // the list is still shown; they are made again next time
        }).then(function () { return sortSummaries(Array.from(have.values())); });
      });
    },
    remove: function (id) { return tx("jobs", "readwrite", function (s) { s.delete(id); s.delete(SUM + id); }).then(function () { return tx("imgs", "readwrite", function (s) { s.delete(IDBKeyRange.bound(id + "|", id + "|￿")); }); }).then(function () { return tx("pdfs", "readwrite", function (s) { s.delete(id); }); }); },
    // the wiring diagram PDF of a job (stored as a Blob: it is not held in memory while saved)
    putPdf: function (id, bytes) { return tx("pdfs", "readwrite", function (s) { s.put(new Blob([bytes], { type: "application/pdf" }), id); }); },
    getPdf: function (id) { return tx("pdfs", "readonly", function (s) { return s.get(id); }).then(function (b) { return b && (b.size || b.byteLength) ? (b instanceof Blob ? b.arrayBuffer().then(function (a) { return new Uint8Array(a); }) : new Uint8Array(b)) : null; }); },
    hasPdf: function (id) { return tx("pdfs", "readonly", function (s) { return s.count(id); }).then(function (n) { return n > 0; }); },
    putImages: function (id, images) { return tx("imgs", "readwrite", function (s) { Object.keys(images).forEach(function (k) { if (images[k]) s.put(images[k], id + "|" + k); }); }); },
    getImages: function (id) { return tx("imgs", "readonly", function (s) { var out = {}, r = s.openCursor(IDBKeyRange.bound(id + "|", id + "|￿")); r.onsuccess = function () { var c = r.result; if (c) { out[String(c.key).slice(id.length + 1)] = c.value; c.continue(); } }; return out; }); }, // filled by the cursor before the transaction completes (tx gives back a plain value as is)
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
      var r = st.rect, ix = index(job), f = fsOf(job, z.page), html = [];
      if (opt.sv) { ix.sv = opt.sv() || null; ix.svWhere = opt.svWhere || null; } // the online / offline check (Tasky Scan's Eclypse check), when it is on
      var lay = z.page ? layoutPage(job, z.page, ix) : new Map();
      var pos = function (b) { return "left:" + (b[0] - r[0]) + "px;top:" + (b[1] - r[1]) + "px;width:" + (b[2] - b[0]) + "px;height:" + (b[3] - b[1]) + "px"; };
      job.zones.forEach(function (zz) { if (zz.page !== z.page || zz.net) return; zz.devices.forEach(function (d) {
        if (d.removed) return; var L = lay.get(d.key), a = d.box || (L && L.anchor); if (!a) return;
        if (a[2] < r[0] || a[0] > r[2] || a[3] < r[1] || a[1] > r[3]) return;
        var s = status(d), sv = ix.sv ? svOf(ix, d) : null, cls = "tsv-dev s-" + s + (sv ? (sv.on ? " v-on" : sv.nf ? " v-nf" : " v-off") : "") + (d.key === st.cur ? " cur" : "") + (zz !== z ? " other" : "") + (d.key === st.hover ? " hov" : "") + (L && L.virt ? " virt" : "");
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
      var ik = z.key + ":" + (blob ? blob.size : 0) + ":" + (z.img && z.img.crc || ""); if (st.imgKey !== ik) { if (st.url) URL.revokeObjectURL(st.url); st.url = blob ? URL.createObjectURL(blob) : null; st.imgKey = ik;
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
    ".tsv-dev.v-on{border-color:#1d7a3e}.tsv-dev.v-off{border-color:#c62828;background:rgba(198,40,40,.1)}.tsv-dev.v-nf{border-color:#c77700;background:rgba(199,119,0,.1)}.tsv-dev.other{opacity:.45}.tsv-dev.virt{border-style:dashed;border-color:#1565c0;background:rgba(21,101,192,.08)}.tsv-dev.cur{border-color:#f5b800!important;background:rgba(245,184,0,.18);box-shadow:0 0 0 4px rgba(245,184,0,.55);animation:tsvp 1.2s ease-in-out infinite}" +
    ".tsv-dev.hov{background:rgba(31,122,184,.18);border-color:#1f7ab8}@keyframes tsvp{50%{box-shadow:0 0 0 10px rgba(245,184,0,.25)}}" +
    ".tsv-stamp{position:absolute;box-sizing:border-box;font-family:'Courier New',Courier,monospace;white-space:pre;overflow:visible}.tsv-l{position:absolute;color:#282e36}.tsv-l.b{font-weight:700}.tsv-l.c{color:inherit}" +
    ".tsv-lead{position:absolute;transform-origin:0 0;height:0}.tsv-empty{position:absolute;inset:0;display:flex;align-items:center;justify-content:center;padding:20px;text-align:center;color:#5d6b7a;font:15px/1.4 system-ui,sans-serif}" +
    ".tsv-zoom{position:absolute;right:8px;bottom:8px;display:flex;gap:6px;z-index:3}.tsv-zoom button{width:38px;height:38px;border-radius:8px;border:1px solid #b9c2cc;background:rgba(255,255,255,.92);color:#18212b;font:700 20px/1 system-ui,sans-serif;cursor:pointer;padding:0}";
  function addCss() { if (typeof document === "undefined" || document.getElementById("tsv-css")) return; var s = document.createElement("style"); s.id = "tsv-css"; s.textContent = VIEW_CSS; document.head.appendChild(s); }

  /* ---------- jobs built by hand (no wiring diagram): Tasky Scan's + button ----------
     job.hand = 1. The same job format, built from taps instead of a drawing:
     - an Eclypse = job.ecys[{key, name}] + its "ecy" network zone: its own sticker first, then devices wired straight to it
     - a bridge   = a "bridge" network zone (zone.bid) holding its sticker; its ports are zones with the same bid, port number and room
     - a standalone room = a zone with standalone:true
     Keys are random (H...), so anything can be renamed. Deleting marks devices removed and zones gone (merges keep that), and
     renames carry edAt so the newer name wins in a merge.
     handPlan() lays the job out as drawn pages (page 1 = the riser, then one page per bridge, then the standalone rooms), giving
     each device a box like a wiring diagram's (so taps, ID stamps and the scan PDF work as usual), and lists what to draw on each
     page; handImage() draws one port as a picture for the phone, the scan PDF draws the pages as vector. */
  var HL = { f: 10, m: 40, lbl: 300, w: 200, h: 147, gx: 60, per: 4, rp: 377, head: 170 };
  HL.pw = HL.m + HL.lbl + HL.per * (HL.w + HL.gx) + HL.m;
  var INK = "#1d2833", GREY = "#5f6b78", PALE = "#c9d1da", SOFT = "#f3f5f7";
  var HKIND = { sensor: "SENSOR", "switch": "SWITCH", relay: "RELAY / PACK", other: "DEVICE" };
  var live = function (z) { return !z.gone; };
  function handNew(name, ctx) {
    ctx = ctx || {}; var at = now();
    return { format: "tasky-scan", v: V, id: "ts-" + rid(), job: String(name || "New job").trim() || "New job", hand: 1, createdAt: at, updatedAt: at,
      source: { name: "", size: 0, pages: [] }, ecys: [], zones: [], log: [{ at: at, by: ctx.by || "", what: "new-hand" }] };
  }
  function handEcy(job, name, ctx) {
    ctx = ctx || {}; var k = "E" + rid(), at = now(), zk = "NET:E:" + k;
    job.ecys.push({ key: k, name: name, at: at });
    job.zones.push({ key: zk, ecy: k, bridge: "", port: "", room: "", floor: "", net: "ecy", at: at, devices: [{ key: zk + "/ECY", n: "", model: "nECY", tag: name, room: "", sl: "", kind: "other", net: "ecy" }] });
    addLog(job, { at: at, by: ctx.by || "", what: "add-ecy", key: zk }); zoneSort(job); return k;
  }
  function handBridge(job, ecy, name, ctx) {
    ctx = ctx || {}; var id = "H" + rid(), at = now(), zk = "NET:B:" + id;
    job.zones.push({ key: zk, ecy: ecy, bid: id, bridge: name, port: "", room: "", floor: "", net: "bridge", at: at, devices: [{ key: zk + "/BRG", n: "", model: "nBRG 8", tag: name, room: "", sl: "", kind: "other", net: "bridge" }] });
    addLog(job, { at: at, by: ctx.by || "", what: "add-bridge", key: zk }); zoneSort(job); return id;
  }
  function handPort(job, bid, port, room, ctx) {
    ctx = ctx || {}; var b = job.zones.find(function (z) { return z.net === "bridge" && z.bid === bid && live(z); }); if (!b) return null;
    var at = now(), zk = "H:" + rid();
    job.zones.push({ key: zk, ecy: b.ecy, bid: bid, bridge: b.bridge, port: String(port), room: room || "", floor: "", at: at, devices: [] });
    addLog(job, { at: at, by: ctx.by || "", what: "add-port", key: zk }); zoneSort(job); return zk;
  }
  // an Eclypse's own nLight port (devices wired straight to the Eclypse, no bridge): bridge "NECY" like a wiring diagram's
  // "NECY Port 2", so every other Tasky tool files it under that Eclypse's ports
  function handEcyPort(job, ecy, port, room, ctx) {
    ctx = ctx || {}; if (!job.ecys.some(function (e) { return e.key === ecy && !e.gone; })) return null;
    var at = now(), zk = "H:" + rid();
    job.zones.push({ key: zk, ecy: ecy, bid: "NECY:" + ecy, bridge: "NECY", eport: 1, port: String(port), room: room || "", floor: "", at: at, devices: [] });
    addLog(job, { at: at, by: ctx.by || "", what: "add-port", key: zk }); zoneSort(job); return zk;
  }
  function handRoom(job, room, ctx) {
    ctx = ctx || {}; var at = now(), zk = "H:" + rid();
    job.zones.push({ key: zk, ecy: "", bridge: "", port: "", room: room || "", floor: "", standalone: true, at: at, devices: [] });
    addLog(job, { at: at, by: ctx.by || "", what: "add-room", key: zk }); zoneSort(job); return zk;
  }
  // kind: sensor / switch / relay / other; name: the device's own name (blank = standard naming from the port's room)
  function handDevice(job, zkey, kind, model, name, ctx) {
    ctx = ctx || {}; var z = index(job).zone.get(zkey); if (!z) return null;
    var at = now(), k = zkey + "/H" + rid(), d = { key: k, n: "", model: model || "", tag: "", room: name || "", sl: "", kind: HKIND[kind] ? kind : "other", hand: 1, addedAt: at, addedBy: ctx.by || "" };
    if (z.net) { d.net = z.net; d.tag = name || model || ""; d.room = ""; }
    z.devices.push(d); addLog(job, { at: at, by: ctx.by || "", what: "add-device", key: k }); return k;
  }
  // delete: devices are marked removed (their scans stay in the history), zones gone
  function handDelete(job, keys, ctx) {
    ctx = ctx || {}; var at = now(), ix = index(job), n = 0;
    (keys.zones || []).forEach(function (zk) { var z = ix.zone.get(zk); if (!z || z.gone) return; z.gone = { at: at, by: ctx.by || "" }; n++;
      z.devices.forEach(function (d) { if (!d.removed) d.removed = { at: at, by: ctx.by || "", hand: 1 }; }); addLog(job, { at: at, by: ctx.by || "", what: "delete", key: zk }); });
    (keys.devices || []).forEach(function (dk) { var o = ix.dev.get(dk); if (!o || o.d.removed) return; o.d.removed = { at: at, by: ctx.by || "", hand: 1 }; n++; addLog(job, { at: at, by: ctx.by || "", what: "delete", key: dk }); });
    (keys.ecys || []).forEach(function (ek) { var e = job.ecys.find(function (x) { return x.key === ek; }); if (e && !e.gone) e.gone = { at: at, by: ctx.by || "" }; });
    job.updatedAt = at; return n;
  }
  // a change of name / model / port: the fields, stamped so a merge keeps the newest
  function handSet(job, obj, fields) { Object.keys(fields).forEach(function (k) { obj[k] = fields[k]; }); obj.edAt = now(); job.updatedAt = obj.edAt; }
  // devices in the riser order (a port's daisy chain), counting only live ones
  function handMove(job, dkey, step) {
    var o = index(job).dev.get(dkey); if (!o) return false; var ds = o.z.devices, i = ds.indexOf(o.d), j = i;
    do { j += step; } while (j >= 0 && j < ds.length && ds[j].removed);
    if (j < 0 || j >= ds.length) return false;
    ds.splice(i, 1); ds.splice(j, 0, o.d); o.z.edAt = now(); job.updatedAt = o.z.edAt; return true;
  }

  function handMoveEcy(job, ek, step) {
    var es = job.ecys.filter(function (e) { return !e.gone; }), i = es.findIndex(function (e) { return e.key === ek; }), j = i + step;
    if (i < 0 || j < 0 || j >= es.length) return false;
    var a = job.ecys.indexOf(es[i]), b = job.ecys.indexOf(es[j]), t2 = job.ecys[a]; job.ecys[a] = job.ecys[b]; job.ecys[b] = t2; zoneSort(job); job.updatedAt = now(); return true;
  }
  // text that fits a width (Helvetica-ish: ~0.58 of the size per letter, a little more in bold)
  var fitT = function (s, size, w, bold) { return clip(String(s || ""), Math.max(3, Math.floor(w / (size * (bold ? 0.62 : 0.56))))); };
  var T_ = function (ops, t, x, y, s, o) { o = o || {}; if (!t) return; ops.push({ t: String(t), x: x, y: y, s: s, b: !!o.b, a: o.a || "left", c: o.c || INK }); };
  var R_ = function (ops, x, y, w, h, o) { o = o || {}; ops.push({ r: [x, y, w, h], lw: o.lw == null ? 2 : o.lw, s: o.s === undefined ? INK : o.s, fill: o.fill || null, rad: o.rad || 0 }); };
  var L_ = function (ops, pts, o) { o = o || {}; ops.push({ l: pts, lw: o.lw || 3, c: o.c || INK }); };
  function wrapW(s, size, w, n) { return wrapText(String(s || "").toUpperCase(), Math.max(4, Math.floor(w / (size * 0.62))), n); }

  // lay the job out. Sets z.page, z.box, z.tbox, d.page, d.box and job.source.pages; returns {pages:[{w, h, f, ops}]}
  function handPlan(job) {
    var pages = [], ix = index(job), tr = tree(job);
    var page = function () { var p = { w: HL.pw, h: 0, f: HL.f, hand: 1, ops: [] }; pages.push(p); return pages.length; };
    var nDev = function (z) { return liveDevs(z).length; };
    var ecyName = {}; job.ecys.forEach(function (e) { ecyName[e.key] = e.name; });
    // page 1: the riser (Eclypse > bridges > ports, devices wired to the Eclypse, standalone rooms)
    var p1 = page(), R = pages[0].ops, y = 60;
    T_(R, "RISER", HL.m, y + 40, 44, { b: true }); T_(R, fitT(ascii(job.job), 26, HL.pw - 2 * HL.m - 220, false), HL.m + 200, y + 40, 26, { c: GREY }); y += 90;
    tr.forEach(function (e) {
      if (!e.key) return;
      var ez = e.bridges.find(function (b) { return !b.name; }), netE = ez ? ez.zones.find(function (z) { return z.net === "ecy"; }) : null;
      var others = netE ? liveDevs(netE).slice(1) : [], brs = e.bridges.filter(function (b) { return b.name; });
      var y0 = y, ex = HL.m, ew = 280, eh = 110;
      R_(R, ex, y0, ew, eh, { lw: 3, rad: 10, fill: SOFT }); T_(R, "ECLYPSE", ex + 16, y0 + 34, 20, { b: true, c: GREY }); T_(R, fitT(ascii(ecyName[e.key] || e.key), 30, ew - 32, true), ex + 16, y0 + 78, 30, { b: true });
      var oy = y0 + eh + 18;
      others.forEach(function (d) { R_(R, ex + 20, oy, ew - 20, 56, { lw: 1.5, rad: 8 }); T_(R, fitT(ascii(d.model), 20, ew - 50, true), ex + 34, oy + 24, 20, { b: true }); T_(R, fitT(ascii(d.tag && d.tag !== d.model ? d.tag : ""), 18, ew - 50, false), ex + 34, oy + 47, 18, { c: GREY });
        L_(R, [ex + 8, oy - 18, ex + 8, oy + 28, ex + 20, oy + 28], { lw: 2 }); oy += 70; });
      var bx = 430, bw = 230, by0 = y0, bus = [];
      brs.forEach(function (b) {
        var ports = b.zones.filter(function (z) { return !z.net; }), bh = Math.max(90, 26 + ports.length * 36);
        var ep = ports.some(function (z) { return z.eport; });
        R_(R, bx, by0, bw, 90, { lw: 3, rad: 10 }); T_(R, ep ? "ECLYPSE" : "BRIDGE", bx + 14, by0 + 30, 18, { b: true, c: GREY }); T_(R, fitT(ep ? "nECY PORTS" : ascii(b.name), 28, bw - 28, true), bx + 14, by0 + 70, 28, { b: true });
        bus.push(by0 + 45);
        var py = by0 + 30;
        ports.forEach(function (z) { var n = nDev(z); L_(R, [bx + bw, by0 + 45, bx + bw + 20, by0 + 45, bx + bw + 20, py - 8, bx + bw + 34, py - 8], { lw: 1.5 });
          T_(R, "P" + z.port, bx + bw + 40, py, 22, { b: true }); T_(R, fitT(ascii(z.room).toUpperCase(), 22, HL.pw - HL.m - (bx + bw + 110) - 120, false), bx + bw + 100, py, 22);
          T_(R, n + (n === 1 ? " device" : " devices"), HL.pw - HL.m, py, 20, { a: "right", c: GREY }); py += 36; });
        by0 += bh + 24;
      });
      if (bus.length) { var vx = ex + ew + 70; L_(R, [ex + ew, y0 + eh / 2, vx, y0 + eh / 2]); L_(R, [vx, Math.min(y0 + eh / 2, bus[0]), vx, bus[bus.length - 1]]); bus.forEach(function (yy) { L_(R, [vx, yy, bx, yy]); }); }
      y = Math.max(oy, by0, y0 + eh + 20) + 30;
      L_(R, [HL.m, y - 15, HL.pw - HL.m, y - 15], { lw: 1, c: PALE });
    });
    var rooms = []; tr.forEach(function (e) { if (!e.key) e.bridges.forEach(function (b) { b.zones.forEach(function (z) { if (!z.net) rooms.push(z); }); }); });
    if (rooms.length) {
      T_(R, "STANDALONE (NOT NETWORKED)", HL.m, y + 30, 22, { b: true, c: GREY }); y += 50;
      rooms.forEach(function (z) { var n = nDev(z); T_(R, fitT(ascii(z.room || "ROOM").toUpperCase(), 24, HL.pw - 2 * HL.m - 160, true), HL.m + 20, y + 26, 24, { b: true }); T_(R, n + (n === 1 ? " device" : " devices"), HL.pw - HL.m, y + 26, 20, { a: "right", c: GREY }); y += 40; });
    }
    if (y < 200) { T_(R, "(nothing added yet)", HL.m, y + 30, 22, { c: GREY }); y += 50; }
    pages[0].h = y + HL.m;
    // one block per port / room: the label on the left, then the devices in daisy-chain order, 4 to a row
    var block = function (p, z, yb, title, sub) {
      var ops = pages[p - 1].ops, ds = liveDevs(z), rows = Math.max(1, Math.ceil(ds.length / HL.per)), bh = 40 + rows * HL.rp;
      z.page = p; z.box = [HL.m, yb, HL.pw - HL.m, yb + bh]; z.tbox = [HL.m, yb, HL.m + HL.lbl - 20, yb + bh];
      R_(ops, HL.m, yb, HL.pw - 2 * HL.m, bh, { lw: 1.5, s: PALE, rad: 12 });
      T_(ops, title, HL.m + 20, yb + 62, 38, { b: true });
      var ly = yb + 104; wrapW(ascii(sub), 26, HL.lbl - 50, 4).forEach(function (l) { T_(ops, l, HL.m + 20, ly, 26); ly += 32; });
      T_(ops, ds.length + (ds.length === 1 ? " device" : " devices"), HL.m + 20, ly + 6, 20, { c: GREY });
      var x0 = HL.m + HL.lbl, cy = function (r) { return yb + 40 + r * HL.rp + HL.rp / 2; }, bxOf = function (c) { return x0 + HL.gx / 2 + c * (HL.w + HL.gx); };
      z.devices.forEach(function (d) { if (d.removed) { delete d.box; delete d.page; } });
      if (ds.length) L_(ops, [x0 - 30, cy(0), bxOf(0), cy(0)]);
      ds.forEach(function (d, i) {
        var r = Math.floor(i / HL.per), c = i % HL.per, x = bxOf(c), yy = cy(r) - HL.h / 2;
        d.page = p; d.box = [x, yy, x + HL.w, yy + HL.h];
        if (i + 1 < ds.length) {
          if (c + 1 < HL.per) L_(ops, [x + HL.w, cy(r), x + HL.w + HL.gx, cy(r)]);
          else { var xr = x + HL.w + HL.gx / 2 - 6, xl = bxOf(0) - HL.gx / 2 + 6, ym = cy(r) + HL.rp / 2; L_(ops, [x + HL.w, cy(r), xr, cy(r), xr, ym, xl, ym, xl, cy(r + 1), bxOf(0), cy(r + 1)]); }
        }
        R_(ops, x, yy, HL.w, HL.h, { lw: 3, rad: 10, fill: "#ffffff" });
        T_(ops, "#" + (i + 1), x + 12, yy + 28, 20, { b: true, c: GREY }); T_(ops, HKIND[d.kind] || "DEVICE", x + HL.w - 12, yy + 28, 16, { b: true, c: GREY, a: "right" });
        var mt = ascii(d.model || "?"), ms = Math.max(19, Math.min(30, Math.floor((HL.w - 20) / (mt.length * 0.62)))), nt = ascii(d.room).toUpperCase(), ns = Math.max(15, Math.min(22, Math.floor((HL.w - 20) / (Math.max(1, nt.length) * 0.58))));
        T_(ops, fitT(mt, ms, HL.w - 20, true), x + HL.w / 2, yy + 82, ms, { b: true, a: "center" }); // smaller letters before cutting a long model / name
        T_(ops, fitT(nt, ns, HL.w - 20, false), x + HL.w / 2, yy + 122, ns, { a: "center" });
      });
      return bh;
    };
    tr.forEach(function (e) {
      if (!e.key) return;
      e.bridges.forEach(function (b) {
        var ports = b.name ? b.zones.filter(function (z) { return !z.net; }) : []; if (!ports.length) return;
        var p = page(), ops = pages[p - 1].ops, yb = HL.head;
        var ep = ports.some(function (z) { return z.eport; });
        T_(ops, fitT(ascii((ecyName[e.key] || e.key) + "  >  " + (ep ? "nECY PORTS" : b.name)), 44, HL.pw - 2 * HL.m, true), HL.m, 100, 44, { b: true });
        T_(ops, fitT(ascii((ep ? "nECY" : "nBRG 8") + "  -  " + job.job), 22, HL.pw - 2 * HL.m, false), HL.m, 138, 22, { c: GREY });
        ports.forEach(function (z) { yb += block(p, z, yb, "PORT " + z.port, z.room) + 24; });
        pages[p - 1].h = yb + HL.m - 24;
      });
    });
    if (rooms.length) {
      var p2 = page(), o2 = pages[p2 - 1].ops, y2 = HL.head;
      T_(o2, "STANDALONE ROOMS", HL.m, 100, 44, { b: true }); T_(o2, fitT(ascii(job.job), 22, HL.pw - 2 * HL.m, false), HL.m, 138, 22, { c: GREY });
      rooms.forEach(function (z) { y2 += block(p2, z, y2, "ROOM", z.room) + 24; });
      pages[p2 - 1].h = y2 + HL.m - 24;
    }
    // zones with no page now (gone, network zones): no drawing
    job.zones.forEach(function (z) { if (z.net || z.gone) { delete z.page; delete z.box; delete z.tbox; z.devices.forEach(function (d) { delete d.box; delete d.page; }); if (z.gone) delete z.img; } });
    job.source = job.source || {}; job.source.pages = pages.map(function (p) { return { w: p.w, h: p.h, f: p.f, hand: 1 }; });
    fsCache.delete(job);
    return { pages: pages };
  }
  // the drawing operations on one pen: {rect(x, y, w, h, o), line(pts, lw, c), text(t, x, y, size, bold, align, color)}
  function handDraw(ops, pen, clipR) {
    var hit = function (b) { return !clipR || (b[0] < clipR[2] && b[2] > clipR[0] && b[1] < clipR[3] && b[3] > clipR[1]); };
    ops.forEach(function (o) {
      if (o.r) { if (hit([o.r[0], o.r[1], o.r[0] + o.r[2], o.r[1] + o.r[3]])) pen.rect(o.r[0], o.r[1], o.r[2], o.r[3], o); }
      else if (o.l) { var xs = o.l.filter(function (v, i) { return !(i % 2); }), ys = o.l.filter(function (v, i) { return i % 2; }); if (hit([Math.min.apply(null, xs), Math.min.apply(null, ys), Math.max.apply(null, xs) + 1, Math.max.apply(null, ys) + 1])) pen.line(o.l, o.lw, o.c); }
      else if (o.t) { var w = o.t.length * o.s * 0.62, x0 = o.a === "center" ? o.x - w / 2 : o.a === "right" ? o.x - w : o.x; if (hit([x0, o.y - o.s, x0 + w, o.y + o.s * 0.3])) pen.text(o.t, o.x, o.y, o.s, o.b, o.a, o.c); }
    });
  }
  function canvasPen(g) {
    var path = function (x, y, w, h, r) { g.beginPath(); if (r && g.roundRect) g.roundRect(x, y, w, h, r); else g.rect(x, y, w, h); };
    return {
      rect: function (x, y, w, h, o) { path(x, y, w, h, o.rad); if (o.fill) { g.fillStyle = o.fill; g.fill(); } if (o.s && o.lw) { g.strokeStyle = o.s; g.lineWidth = o.lw; g.stroke(); } },
      line: function (p, lw, c) { g.beginPath(); g.moveTo(p[0], p[1]); for (var i = 2; i < p.length; i += 2) g.lineTo(p[i], p[i + 1]); g.strokeStyle = c; g.lineWidth = lw; g.lineJoin = "round"; g.stroke(); },
      text: function (t, x, y, s, b, a, c) { g.font = (b ? "bold " : "") + s + "px Helvetica, Arial, sans-serif"; g.textAlign = a || "left"; g.textBaseline = "alphabetic"; g.fillStyle = c; g.fillText(t, x, y); }
    };
  }
  function pdfPen(doc) {
    return {
      rect: function (x, y, w, h, o) { var st = (o.fill ? "F" : "") + (o.s && o.lw ? "D" : ""); if (!st) return; if (o.fill) doc.setFillColor.apply(doc, hex(o.fill)); if (o.s && o.lw) { doc.setDrawColor.apply(doc, hex(o.s)); doc.setLineWidth(o.lw); }
        if (o.rad && doc.roundedRect) doc.roundedRect(x, y, w, h, o.rad, o.rad, st); else doc.rect(x, y, w, h, st); },
      line: function (p, lw, c) { doc.setDrawColor.apply(doc, hex(c)); doc.setLineWidth(lw); for (var i = 2; i < p.length; i += 2) doc.line(p[i - 2], p[i - 1], p[i], p[i + 1]); },
      text: function (t, x, y, s, b, a, c) { doc.setFont("helvetica", b ? "bold" : "normal"); doc.setFontSize(s); doc.setTextColor.apply(doc, hex(c)); doc.text(ascii(t), x, y, a && a !== "left" ? { align: a } : undefined); }
    };
  }
  // what one port's picture shows: redrawn only when this changes
  function handSig(plan, z) { if (!z.page || !z.box) return ""; var b = z.box, ops = plan.pages[z.page - 1].ops.filter(function (o) { var r = o.r ? [o.r[0], o.r[1], o.r[0] + o.r[2], o.r[1] + o.r[3]] : o.l ? [o.l[0], o.l[1], o.l[0], o.l[1]] : [o.x, o.y, o.x, o.y]; return r[0] < b[2] && r[2] > b[0] && r[1] < b[3] && r[3] > b[1]; });
    return crc32(new TextEncoder().encode(JSON.stringify([b, ops]))).toString(16); }
  // the zones whose picture is missing or out of date
  function handStale(job, plan, images) { return job.zones.filter(function (z) { return z.page && z.box && !z.net && !z.gone && (!images[z.key] || !z.img || z.img.sig !== handSig(plan, z)); }); }
  async function handImage(job, z, plan) {
    var r = z.box.slice(), w = r[2] - r[0], h = r[3] - r[1], s = Math.min(1.25, 2600 / Math.max(w, h)); s = Math.round(s * 1000) / 1000;
    var cv = document.createElement("canvas"); cv.width = Math.round(w * s); cv.height = Math.round(h * s);
    var g = cv.getContext("2d"); g.fillStyle = "#fff"; g.fillRect(0, 0, cv.width, cv.height); g.setTransform(s, 0, 0, s, -r[0] * s, -r[1] * s);
    handDraw(plan.pages[z.page - 1].ops, canvasPen(g), r);
    var blob = await new Promise(function (res) { cv.toBlob(res, "image/jpeg", 0.8); }); cv.width = cv.height = 1;
    var u8 = new Uint8Array(await blob.arrayBuffer());
    z.img = { rect: r, s: s, w: Math.round(w * s), h: Math.round(h * s), crc: crc32(u8), len: u8.length, sig: handSig(plan, z) };
    return blob;
  }

  /* ---------- tree (Eclypse > bridge > port), for both apps ---------- */
  function tree(job) {
    var out = [], ecyName = {}; (job.ecys || []).forEach(function (e) { ecyName[e.key] = e.name; });
    job.zones.forEach(function (z) {
      if (z.gone) return;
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
    var z = job.zones[zi]; if (!z) return null; // a job with no rows yet
    var ds = liveDevs(z), i = after ? ds.findIndex(function (d) { return d.key === after; }) : -1;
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
    jobFromPdfBytes: jobFromPdfBytes, jpegsFromPdf: jpegsFromPdf, readFile: readFile, applyFixes: applyFixes,
    cropRect: cropRect, renderZone: renderZone, renderAll: renderAll, renderPage: renderPage, pagesToDraw: pagesToDraw, imageKeys: imageKeys, pageList: pageList, layoutPage: layoutPage, fsOf: fsOf, exportPdf: exportPdf, fmtAt: fmtAt,
    handNew: handNew, handEcy: handEcy, handBridge: handBridge, handPort: handPort, handEcyPort: handEcyPort, handRoom: handRoom, handDevice: handDevice, handDelete: handDelete, handSet: handSet, handMove: handMove, handMoveEcy: handMoveEcy, handSort: zoneSort,
    handPlan: handPlan, handStale: handStale, handImage: handImage, handDraw: handDraw, canvasPen: canvasPen,
    Sound: Sound, wedge: wedge, scanPhoto: scanPhoto, Camera: Camera, Saved: Saved, View: View, crc32: crc32, esc: esc
  };
})(typeof window !== "undefined" ? window : this);
