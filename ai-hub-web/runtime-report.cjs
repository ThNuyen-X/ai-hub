#!/usr/bin/env node
// Summarize AI Hub server memory from runtime.log (+ runtime.previous.log).
// Usage: node runtime-report.cjs [--hours 72] [--threshold 300]
'use strict';
const fs = require('node:fs');
const path = require('node:path');

const logDir = path.join(process.env.LOCALAPPDATA || process.env.USERPROFILE || '.', 'ai-hub', 'logs');
const arg = (name, def) => { const i = process.argv.indexOf(name); return i > 0 ? Number(process.argv[i + 1]) : def; };
const hours = arg('--hours', 72);
const threshold = arg('--threshold', 300);
const since = Date.now() - hours * 3600e3;

function load() {
  const rows = [];
  for (const f of ['runtime.previous.log', 'runtime.log']) {
    let text = '';
    try { text = fs.readFileSync(path.join(logDir, f), 'utf8'); } catch { continue; }
    for (const line of text.split('\n')) {
      if (!line.trim()) continue;
      try { const r = JSON.parse(line); if (Date.parse(r.time) >= since) rows.push(r); } catch {}
    }
  }
  return rows.sort((a, b) => Date.parse(a.time) - Date.parse(b.time));
}

function report(rows) {
  const byPid = new Map();
  for (const r of rows) { if (!byPid.has(r.pid)) byPid.set(r.pid, []); byPid.get(r.pid).push(r); }
  const out = [];
  out.push(`AI Hub runtime report (last ${hours}h, threshold ${threshold} MB) - ${logDir}`);
  for (const [pid, list] of byPid) {
    const hb = list.filter(r => r.event === 'heartbeat');
    if (!hb.length) continue;
    const first = hb[0], last = hb[hb.length - 1];
    const peak = hb.reduce((m, r) => (r.rssMB > m.rssMB ? r : m), first);
    const upH = ((Date.parse(last.time) - Date.parse(first.time)) / 3600e3).toFixed(1);
    out.push('');
    out.push(`PID ${pid}: ${first.time} -> ${last.time} (${upH}h, ${hb.length} samples)`);
    out.push(`  rss start ${first.rssMB} MB | now ${last.rssMB} MB | peak ${peak.rssMB} MB at ${peak.time}`);
    out.push(`  heap peak ${Math.max(...hb.map(r => r.heapMB || 0))} MB | external peak ${Math.max(...hb.map(r => r.externalMB || 0))} MB`);
    const issues = list.filter(r => !['heartbeat', 'start'].includes(r.event));
    if (issues.length) out.push(`  events: ${issues.map(r => `${r.event}@${r.time}`).join(', ')}`);
    // Jumps: rss grew by >=100 MB between consecutive samples
    const jumps = [];
    for (let i = 1; i < hb.length; i++) {
      const d = hb[i].rssMB - hb[i - 1].rssMB;
      if (d >= 100) jumps.push(hb[i]);
    }
    for (const j of jumps.slice(-8)) {
      out.push(`  JUMP ${j.time} rss=${j.rssMB} heap=${j.heapMB} ext=${j.externalMB ?? '?'} sessions=${j.activeSessions ?? '?'} terminals=${j.terminals ?? '?'} res=${JSON.stringify(j.resources || {})}`);
    }
    const over = hb.filter(r => r.rssMB >= threshold);
    if (over.length) out.push(`  WARNING: ${over.length} samples >= ${threshold} MB (first ${over[0].time})`);
    const maxRes = {};
    for (const r of hb) for (const [k, v] of Object.entries(r.resources || {})) maxRes[k] = Math.max(maxRes[k] || 0, v);
    if (Object.keys(maxRes).length) out.push(`  max live resources: ${JSON.stringify(maxRes)}`);
  }
  if (out.length === 1) out.push('No heartbeat samples in range.');
  return out.join('\n');
}

if (require.main === module) console.log(report(load()));
module.exports = { report };
