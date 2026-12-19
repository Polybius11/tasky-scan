/* Tasky Scan <-> Tasky Hub: what goes in a sync (window.TaskyHubSync). ONE copy, used by Tasky Scan (mobile/tasky-scan) and
   Tasky Hub's server (hub/server.js). app/assemble.py copies it into both.

   A Hub job is an ordinary scan job (scanjob.js) that Tasky Hub keeps the master copy of. A sync sends only the devices that
   changed: a "part" = { id, job, ecys, zones: [zone without its other devices], log } that scanjob's merge() takes like any
   other job file. Merging is the same as merging two phones' files today: union of scans, conflicts kept, newest skip / fix wins,
   the same part twice changes nothing.

   fp(d) = a short fingerprint of everything a device carries that a sync must move (two equal devices give the same fp).
   changes(job, fps) = { part, fps } with every device whose fp differs from fps[key] (a device fps does not have is new).
   partOf(job, keys) = a part with just those devices. code() = a new job code. */
(function (root) {
  "use strict";
  function hash(s) { var h = 0x811c9dc5; for (var i = 0; i < s.length; i++) { h ^= s.charCodeAt(i); h = Math.imul(h, 16777619); } return (h >>> 0).toString(36); }
  var FIELDS = ["scan", "conflict", "skip", "removed", "fix", "rej", "model", "kind", "room", "tag", "edAt", "extra", "n", "sl"];
  function fp(d) { return hash(JSON.stringify(FIELDS.map(function (f) { return d[f] == null ? null : d[f]; }))) + ":" + (d.scan ? 1 : 0); }
  function zoneHead(z) { var o = {}; Object.keys(z).forEach(function (k) { if (k !== "devices") o[k] = JSON.parse(JSON.stringify(z[k])); }); o.devices = []; return o; }
  function partOf(job, keys) {
    var want = keys instanceof Set ? keys : new Set(keys), zones = [];
    job.zones.forEach(function (z) { var ds = z.devices.filter(function (d) { return want.has(d.key); }); if (!ds.length) return;
      var h = zoneHead(z); h.devices = JSON.parse(JSON.stringify(ds)); zones.push(h); });
    return { format: "tasky-scan", v: 1, id: job.id, job: job.job, ecys: JSON.parse(JSON.stringify(job.ecys || [])), zones: zones, log: [] };
  }
  function changes(job, fps) {
    fps = fps || {}; var keys = [], now = {};
    job.zones.forEach(function (z) { z.devices.forEach(function (d) { var f = fp(d); now[d.key] = f; if (fps[d.key] !== f) keys.push(d.key); }); });
    return { part: partOf(job, keys), fps: now, n: keys.length };
  }
  // the newest log entries (a merge drops the ones it already has)
  function logSince(job, at, max) { var l = (job.log || []).filter(function (e) { return !at || String(e.at || "") >= at; }); return l.slice(-(max || 2000)); }
  var ABC = "ABCDEFGHJKMNPQRSTUVWXYZ23456789"; // no 0 / O, 1 / I / L
  function code(n) { var s = ""; for (var i = 0; i < (n || 6); i++) s += ABC[Math.floor(Math.random() * ABC.length)]; return s; }
  // "TASKYHUB:<address>|<code>" (the QR Tasky Hub shows) -> { url, code } | null
  // "TASKYHUB:<code>" (a Hub on the internet: the directory finds it) or "TASKYHUB:<address>|<code>" (a Hub on this network)
  function readQr(text) { var t = String(text || "").trim(), m = /^TASKYHUB:([A-Z0-9]{4,12})$/i.exec(t); if (m) return { url: "", code: m[1].toUpperCase() };
    m = /^TASKYHUB:([^|\s]+)\|([A-Z0-9]{4,12})$/i.exec(t); return m ? { url: m[1], code: m[2].toUpperCase() } : null; }
  root.TaskyHubSync = { fp: fp, partOf: partOf, changes: changes, logSince: logSince, code: code, readQr: readQr, hash: hash, ABC: ABC };
})(typeof window !== "undefined" ? window : this);
