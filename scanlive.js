/* Tasky Scan / Tasky Hub: a scan job against the Eclypse checks (window.TaskyScanLive). ONE copy of the online / offline rules,
   used by Tasky Scan (mobile/tasky-scan/index.html) and Tasky Hub (hub/). app/assemble.py copies this file into both.

   gws = the Eclypse checks kept for one job: { <gateway ID>: { at, label, host, devs: { <device ID>: [on 0|1, parent ID, port,
   model, label] }, batt?: { <device ID>: Battery Status 1-5 } } } (one entry per Eclypse; checking the next Eclypse adds to
   it; batt only when the check could read the Battery Status objects: the battery devices only, see battObjs below).

   make(job, gws) -> L: { n (Eclypses checked), gws, map, covered, ecyOf, ecyGw, brName, zoneOf, nost,
                          one(id, z), state(d, z), sv(id, d), fix(d, z), count(zones), nostGroups(ek, ecyPortsName), panels(T) }
   mergeGws(a, b) = both sets of checks, the newest check of each Eclypse kept.
   summary(job, gws) = the numbers Tasky Hub shows for a job (the scan bar and the Eclypse check). */
(function (root) {
  "use strict";
  var SJ = function () { return root.TaskyScanJob || (typeof require === "function" ? require("./scanjob.js").TaskyScanJob : null); };
  var up = function (x) { return String(x == null ? "" : x).toUpperCase(); };
  // every ID scanned on a device (a conflict has more than one)
  function scanIds(d) { return (d.scan ? [d.scan.id] : []).concat((d.conflict || []).map(function (c) { return c.id; })).map(up); }
  // a port wired straight to the Eclypse: a hand job's Eclypse port, or a wiring diagram's "NECY" / "NECY1" ports
  function ecyPortZ(z) { return !!(z && (z.eport || /^N?ECY[A-Z]?\d*$/i.test(String(z.bridge || "").replace(/\s+/g, "")))); }

  function make(job, gws) {
    var S = SJ(); gws = gws || {};
    var gids = Object.keys(gws), map = new Map();
    gids.forEach(function (g) { map.set(g, { on: 1, parent: "", port: "", model: "nECY", gw: g });
      Object.keys(gws[g].devs || {}).forEach(function (id) { var v = gws[g].devs[id]; map.set(id, { on: v[0], parent: v[1], port: v[2], model: v[3], label: v[4], gw: g }); }); });
    // Battery Status of the battery devices (rPOD Micro, rCMSB), when the check could read it: ID -> { v: 1-5, gw }
    var batt = new Map();
    gids.forEach(function (g) { var b = gws[g].batt; if (b && typeof b === "object") Object.keys(b).forEach(function (id) { var v = +b[id]; if (v >= 1 && v <= 5) batt.set(up(id), { v: v, gw: g }); }); });
    var L = { job: job, n: gids.length, gws: gws, map: map, covered: new Set(), ecyOf: new Map(), ecyGw: new Map(), brName: new Map(), zoneOf: new Map(), nost: new Map() };
    // 1 Unknown, 2 Replace Battery, 3 Poor, 4 Fair, 5 Good; 0 = not read (no battery, or the check could not read it)
    L.batt = function (id) { var x = batt.get(up(id)); return x ? x.v : 0; };
    // the devices the Eclypse says need a new battery (2 = Replace Battery), every Eclypse of the job
    L.battDue = function () { var n = 0; batt.forEach(function (x) { if (x.v === 2) n++; }); return n; };
    if (job) {
      var tr = S.tree(job), seen = new Set();
      tr.forEach(function (e) { e.bridges.forEach(function (b) { b.zones.forEach(function (z) {
        L.ecyOf.set(z.key, e.key);
        z.devices.forEach(function (d) {
          L.zoneOf.set(d.key, z); if (d.removed) return;
          scanIds(d).forEach(function (id) {
            seen.add(id);
            if (map.has(id)) { L.covered.add(e.key); if (!L.ecyGw.has(e.key)) L.ecyGw.set(e.key, map.get(id).gw); }
            if (z.net === "bridge" && z.bridge) L.brName.set(id, z.bridge);
          });
        });
      }); }); });
      // one Eclypse of the job that no scanned ID ties to a list, and one list tied to none: they go together (a new job where only
      // the Eclypse is added). Only for the "no sticker" devices and the punch list: scans are still checked against their own list.
      var used = new Set(L.ecyGw.values()), freeE = tr.filter(function (e) { return (e.key || !job.hand) && !L.ecyGw.has(e.key); }), freeG = gids.filter(function (g) { return !used.has(g); });
      if (freeE.length === 1 && freeG.length === 1) L.ecyGw.set(freeE[0].key, freeG[0]);
      // "no sticker": online on that Eclypse, but no device of the job has its ID scanned
      L.ecyGw.forEach(function (g, ek) {
        var devs = gws[g].devs || {}, l = Object.keys(devs).filter(function (id) { return devs[id][0] && !seen.has(id); })
          .map(function (id) { var v = devs[id]; return { id: id, parent: v[1], port: v[2], model: v[3], label: v[4] }; });
        if (l.length) L.nost.set(ek, l);
      });
    }
    // one ID on one port: {st: "on" | "off", bridge, wired} when an Eclypse list has it, else null
    L.one = function (id, z) {
      var v = map.get(up(id)); if (!v) return null;
      var wired = "";
      if (z && z.bridge && !z.net && v.parent) {
        var toEcy = map.has(v.parent) && map.get(v.parent).model === "nECY", bn = toEcy ? "Eclypse" : L.brName.get(v.parent);
        if (bn && (toEcy !== ecyPortZ(z) || (!toEcy && bn !== z.bridge) || String(v.port) !== String(z.port))) wired = bn + " " + S.t("port") + " " + v.port;
      }
      return { st: v.on ? "on" : "off", bridge: /^nBRG/i.test(v.model), wired: wired };
    };
    // nLight AIR numbers (4 characters) are not in the list; a wired ID in no list is NOT FOUND only when its Eclypse was checked
    L.nf = function (ids, z) { return ids.some(function (id) { return /^[0-9A-F]{8}$/.test(id); }) && L.covered.has(L.ecyOf.get(z.key)); };
    // one scanned device: {st: "on" | "off" | "nf", bridge, wired} or null (no Eclypse checked for it, or not scanned)
    L.state = function (d, z) {
      if (!L.n || !d.scan || !z) return null;
      var ids = scanIds(d), i, s;
      for (i = 0; i < ids.length; i++) { s = L.one(ids[i], z); if (s && s.st === "on") return s; }
      for (i = 0; i < ids.length; i++) { s = L.one(ids[i], z); if (s) return s; }
      return L.nf(ids, z) ? { st: "nf" } : null;
    };
    // for the drawing's stamps (scanjob's svOf): one ID -> {on, wired} | {nf} | {none}
    L.sv = function (id, d) {
      var z = L.zoneOf.get(d.key); if (!z) return { none: true };
      var s = L.one(id, z); if (s) return { on: s.st === "on", wired: s.wired };
      return L.nf([up(id)], z) ? { nf: true } : { none: true };
    };
    // the contractor's fix on one device, against the newest Eclypse check of that device's Eclypse
    L.fix = function (d, z) {
      var f = d.fix; if (!f) return null;
      if (!f.fixed) return { st: "note", f: f };
      if (!d.scan) return { st: "wait", f: f }; // nothing scanned to check yet
      var g = z ? L.ecyGw.get(L.ecyOf.get(z.key)) : null, at = g && gws[g] ? gws[g].at : "";
      if (!at || at < f.at) return { st: "wait", f: f };
      var s = L.state(d, z); return { st: s && s.st === "on" ? "ok" : "still", f: f };
    };
    L.count = function (zones) {
      var c = { on: 0, off: 0, nf: 0, chk: 0, todo: 0, kind: { on: {}, off: {}, nf: {} } };
      zones.forEach(function (z) { S.liveDevs(z).forEach(function (d) {
        if (!d.scan) { if (!d.extra && !z.net) c.todo++; return; }
        var s = L.state(d, z); if (!s) { c.chk++; return; }
        c[s.st]++; var k = d.kind || "other"; c.kind[s.st][k] = (c.kind[s.st][k] || 0) + 1;
      }); });
      return c;
    };
    // the "no sticker" devices of one Eclypse of the job, in the tree's order: the Eclypse's own ports, then each bridge
    // [{ k, name, ecy, own (the bridge itself when it has no sticker either), ports: [{ p, list }] }]
    L.nostGroups = function (ek, ecyPortsName) {
      var l = L.nost.get(ek); if (!l) return [];
      var g = L.ecyGw.get(ek), devs = gws[g].devs, by = new Map(), rk = { relay: 0, "switch": 1, sensor: 2 }, num = function (x) { return isNaN(+x) || x === "" ? 1e9 : +x; };
      var nameOf = function (b) { return b === g ? ecyPortsName || "Eclypse ports" : L.brName.get(b) || (devs[b] && devs[b][4]) || ((devs[b] && devs[b][3]) || "nBRG 8") + " " + b; };
      var grp = function (b) { if (!by.has(b)) by.set(b, { k: b, name: nameOf(b), ecy: b === g, own: null, ports: new Map() }); return by.get(b); };
      l.forEach(function (x) {
        if (/^nBRG/i.test(x.model) && x.parent === g) { grp(x.id).own = x; return; }
        var b = grp(x.parent || "?"), p = String(x.port == null ? "" : x.port); if (!b.ports.has(p)) b.ports.set(p, []); b.ports.get(p).push(x);
      });
      var kr = function (x) { var r = rk[S.kindOf(x.model)]; return r == null ? 3 : r; };
      return Array.from(by.values()).sort(function (a, b) { return (b.ecy - a.ecy) || String(a.name).localeCompare(String(b.name), undefined, { numeric: true }); })
        .map(function (b) { b.ports = Array.from(b.ports.entries()).sort(function (x, y) { return num(x[0]) - num(y[0]); })
          .map(function (e) { return { p: e[0], list: e[1].sort(function (x, y) { return kr(x) - kr(y) || x.id.localeCompare(y.id); }) }; }); return b; });
    };
    // the punch list's panels (TaskyPunch): one per Eclypse checked, every device, plus the online ones with no sticker.
    // T(key, ...) gives the notes: wiredN, notScanN, noEcyN, noStNote, hEcyPorts, fxOk / fxStill / fxWait / fxNote (by, when)
    L.panels = function (T) {
      var panels = [];
      S.tree(job).forEach(function (e) {
        var items = [], gw = L.ecyGw.get(e.key);
        if (!gw) return; // an Eclypse not checked yet stays out (nothing to compare)
        e.bridges.forEach(function (b) { b.zones.forEach(function (z) { S.liveDevs(z).forEach(function (d) {
          var s = d.scan ? L.state(d, z) : null, bk = z.net === "ecy" ? "" : ecyPortZ(z) ? "ECY" : String(z.bridge || "").toUpperCase().replace(/\s+/g, "");
          var it = { bk: bk, port: z.net ? "" : z.port === "" || isNaN(+z.port) ? z.port : +z.port, room: z.room || z.floor || "", n: d.n || "", model: d.model || "", dev: [d.model, d.tag].filter(Boolean).join(" · "), id: d.scan ? d.scan.id : "", src: "sticker" };
          if (z.net === "bridge") it.bridge = true;
          it.fk = d.key;
          if (s) { it.on = s.st === "on"; it.st = s.st === "on" ? (s.wired ? "MOVED" : "") : s.st === "off" ? (s.bridge ? "BRIDGE DOWN" : "OFFLINE") : "NOT FOUND"; if (s.wired) it.note = T("wiredN", s.wired); }
          else { it.on = "?"; it.st = ""; it.note = !d.scan ? (d.skip && d.skip.note ? d.skip.note : T("notScanN")) : T("noEcyN"); }
          var fx = L.fix(d, z); if (fx && fx.st !== "ok") it.note = [it.note, fixText(fx, T)].filter(Boolean).join(". ");
          items.push(it);
        }); }); });
        L.nostGroups(e.key, T("hEcyPorts")).forEach(function (b) { // online, never scanned: listed as ONLINE with "No sticker"
          var bk = b.ecy ? "ECY" : String(b.name).toUpperCase().replace(/\s+/g, ""),
            base = function (x) { return { bk: bk, bname: b.ecy ? undefined : b.name, room: "", n: "", model: x.model || "", dev: x.model || "", id: x.id, label: x.label || "", on: true, st: "", note: T("noStNote"), nost: true, src: "sticker" }; };
          if (b.own) items.push(Object.assign(base(b.own), { port: "", bridge: true, bnote: T("noStNote") })); // (a bridge shows in its banner: the note goes there)
          b.ports.forEach(function (p) { p.list.forEach(function (x) { items.push(Object.assign(base(x), { port: p.p === "" || isNaN(+p.p) ? p.p : +p.p })); }); });
        });
        var panel = { name: gw && gws[gw] ? gws[gw].label : e.name, items: items }, bat = battList(gw, items);
        if (bat.length) panel.battery = bat; // TaskyPunch: the "Replace battery" section of this Eclypse
        panels.push(panel);
      });
      return panels;
    };
    // one Eclypse's devices at 2 = Replace Battery, placed like the other rows: a scanned (or "no sticker") device where the job
    // has it, otherwise where the Eclypse's list has it. [{ id, model, label, bk, bname?, port, room }]
    function battList(gw, items) {
      var r = gws[gw], b = r && r.batt, devs = (r && r.devs) || {}, out = [];
      if (!b || typeof b !== "object") return out;
      Object.keys(b).forEach(function (k) {
        if (+b[k] !== 2) return;
        var id = up(k), it = null, v = devs[id], i;
        for (i = 0; i < items.length && !it; i++) if (items[i].id && up(items[i].id) === id && items[i].on !== "?") it = items[i];
        var o = { id: id, model: (v && v[3]) || (it && it.model) || "", label: (v && v[4]) || (it && it.label) || "", bk: "", port: "", room: "" };
        if (it) { o.bk = it.bk; if (it.bname) o.bname = it.bname; o.port = it.port; o.room = it.room || ""; }
        else if (v) {
          var par = up(v[1]), pv = v[2];
          if (par === up(gw)) o.bk = "ECY";
          else if (par) o.bname = L.brName.get(par) || (devs[par] && devs[par][4]) || ((devs[par] && devs[par][3]) || "nBRG 8") + " " + par;
          o.port = pv === "" || pv == null || isNaN(+pv) ? (pv || "") : +pv;
        }
        out.push(o);
      });
      return out;
    }
    return L;
  }
  // ----- Battery Status over the Eclypse's REST API (read only). The "Battery Status" BACnet object (Acuity's nLight BMS guide:
  // Multi-state 1-5, 1 Unknown, 2 Replace Battery, 3 Poor, 4 Fair, 5 Good; battery nLight devices only, e.g. rPOD Micro, rCMSB)
  // is only there when the Eclypse's BACnet object mapping has "Battery Status" on (settings/features/batteryStatus,
  // createBacnetObject). Its object name ends in _<device ID>, like the other mapped objects ("lobby pp_RelayStateP1_041AF8AC").
  // a presentValue as the Eclypse writes it (a number, or the state's text) -> 1-5, 0 = not a battery level
  function battLevel(v) {
    var s = String(v == null ? "" : v).trim();
    if (/^[1-5](\.0+)?$/.test(s)) return Math.round(+s);
    return /replace/i.test(s) ? 2 : /poor/i.test(s) ? 3 : /fair/i.test(s) ? 4 : /good/i.test(s) ? 5 : /unknown/i.test(s) ? 1 : 0;
  }
  // the engine's resource list (GET engine/resources) -> the Battery Status objects [{ type (BACnet object type), inst, id (device) }]
  function battObjs(rows) {
    if (!Array.isArray(rows)) return [];
    var out = [];
    rows.forEach(function (r) {
      if (!r || !r.bacnetObjectType || r.resourceNumber == null) return;
      var nm = String(r.objectName || ""), m = /_([0-9A-F]{8})\s*$/i.exec(nm);
      if (!m || !(/batt/i.test(String(r.resourceType || "")) || /_Batt[A-Za-z]*(P\d+)?_[0-9A-F]{8}\s*$/i.test(nm))) return;
      out.push({ type: String(r.bacnetObjectType), inst: +r.resourceNumber, id: m[1].toUpperCase() });
    });
    return out;
  }
  // the REST path of a BACnet object type: multiStateInput -> multi-state-input
  function battPath(t) { return String(t).replace(/([a-z])([A-Z])/g, "$1-$2").toLowerCase(); }
  // the objects + each type's list with every property (GET objects/<type>?$expand=*($levels=3)) -> { <device ID>: 1-5 }
  function battRead(objs, lists) {
    var val = new Map(), out = {};
    Object.keys(lists || {}).forEach(function (t) { (Array.isArray(lists[t]) ? lists[t] : []).forEach(function (o) {
      if (!o || o.objectInstance == null) return;
      var pv = (Array.isArray(o.bacnetProperties) ? o.bacnetProperties : []).filter(function (p) { return p && p.name === "presentValue"; })[0];
      if (pv) val.set(t + ":" + (+o.objectInstance), pv.value);
    }); });
    (objs || []).forEach(function (o) { var lv = battLevel(val.get(o.type + ":" + o.inst)); if (lv) out[o.id] = lv; });
    return out;
  }
  function fixText(x, T) { return T({ ok: "fxOk", still: "fxStill", wait: "fxWait", note: "fxNote" }[x.st], x.f.by || "?", SJ().fmtAt(x.f.at)) + (x.f.note ? ": " + x.f.note : ""); }

  // two sets of Eclypse checks for one job: the newest check of each Eclypse wins (the same check twice changes nothing)
  function mergeGws(a, b) {
    var out = {}; [a || {}, b || {}].forEach(function (s) { Object.keys(s).forEach(function (g) { var r = s[g]; if (!r || !r.devs) return;
      if (!out[g] || String(r.at || "") > String(out[g].at || "")) out[g] = JSON.parse(JSON.stringify(r)); }); });
    return out;
  }
  // what Tasky Hub shows for a job: the scan bar (as on the phone) and the Eclypse check (online counts include "no sticker")
  function summary(job, gws) {
    var S = SJ(), st = S.stats(job), L = make(job, gws), c = L.count(job.zones), ns = 0;
    L.nost.forEach(function (l) { ns += l.length; l.forEach(function (x) { var k = S.kindOf(x.model) || "other"; c.kind.on[k] = (c.kind.on[k] || 0) + 1; }); });
    var checked = Object.keys(gws || {}).map(function (g) { return gws[g].at; }).sort().pop() || "";
    return { pct: st.pct, total: st.total, done: st.done, left: st.leftTotal, scanned: st.scanned, skipped: st.skipped, conflicts: st.conflicts, extras: st.extras,
      ecys: L.n, on: c.on + ns, off: c.off, nf: c.nf, notChecked: c.chk, nost: ns, checkedAt: checked,
      leftBy: st.left, kind: c.kind }; // leftBy / kind: { sensor, switch, relay, other } (Tasky Hub's bars, as the phone shows them)
  }

  root.TaskyScanLive = { make: make, mergeGws: mergeGws, summary: summary, scanIds: scanIds, ecyPortZ: ecyPortZ, fixText: fixText,
    battLevel: battLevel, battObjs: battObjs, battPath: battPath, battRead: battRead };
})(typeof window !== "undefined" ? window : this);
