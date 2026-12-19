/* Tasky Scan / Tasky Hub: a scan job against the Eclypse checks (window.TaskyScanLive). ONE copy of the online / offline rules,
   used by Tasky Scan (mobile/tasky-scan/index.html) and Tasky Hub (hub/). app/assemble.py copies this file into both.

   gws = the Eclypse checks kept for one job: { <gateway ID>: { at, label, host, devs: { <device ID>: [on 0|1, parent ID, port,
   model, label] } } } (one entry per Eclypse; checking the next Eclypse adds to it).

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
    var L = { job: job, n: gids.length, gws: gws, map: map, covered: new Set(), ecyOf: new Map(), ecyGw: new Map(), brName: new Map(), zoneOf: new Map(), nost: new Map() };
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
        panels.push({ name: gw && gws[gw] ? gws[gw].label : e.name, items: items });
      });
      return panels;
    };
    return L;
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

  root.TaskyScanLive = { make: make, mergeGws: mergeGws, summary: summary, scanIds: scanIds, ecyPortZ: ecyPortZ, fixText: fixText };
})(typeof window !== "undefined" ? window : this);
