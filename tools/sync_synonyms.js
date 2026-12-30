#!/usr/bin/env node
// Generates symmetric `syn` and directed `typedSyn` fields on a pack's words.json
// using engine/core.js's exact gloss matcher (VC.glossAltKeys / VC.glossParts).
// Invariant:
//   - syn (symmetric): any two words sharing a glossAltKeys sense key (never each other's MCQ/cloze distractor).
//   - typedSyn (directed, subset of syn): same POS (when both carry pos) AND `other`'s gloss covers
//     `target`'s primary sense without conflicting parenthetical qualifiers — so typing `other` on
//     `target`'s meaning stimulus is accepted ("also right: ...").
//   - Gate: no two distinct words with identical normalized full gloss can lack typedSyn between them.
"use strict";
const fs = require("fs");
const path = require("path");
const VC = require(path.join(__dirname, "..", "engine", "core.js"));

function primarySense(en) {
  const s = VC.glossSenses(en).first;
  return String(s || "").trim();
}

function qualifiersOf(s) {
  return VC.parenPieces(s).filter(p => p.g).map(p => VC.glossKey(p.t)).filter(Boolean);
}

function bareKeysOf(s, pack) {
  const bare = VC.parenPieces(s).filter(p => !p.g).map(p => p.t).join(" ");
  return VC.glossAltKeys(bare, pack);
}

function allBareKeys(en, pack) {
  const out = new Set();
  for (const part of VC.splitTopLevel(String(en || ""), [";", "\u061b", ","])) {
    if (VC.isPronNote(part)) continue;
    for (const k of bareKeysOf(part, pack)) out.add(k);
  }
  return out;
}

function normFull(en) {
  return String(en || "").replace(/\s+/g, " ").trim().toLowerCase();
}

function syncPack(packDir, opts = {}) {
  const wordsPath = path.join(packDir, "words.json");
  const packPath = path.join(packDir, "pack.json");
  const words = JSON.parse(fs.readFileSync(wordsPath, "utf8"));
  const pack = fs.existsSync(packPath) ? JSON.parse(fs.readFileSync(packPath, "utf8")) : {};

  // Strip old generated syn/typedSyn before recomputing cleanly
  for (const w of words) {
    delete w.syn;
    delete w.typedSyn;
  }

  const byKey = new Map();
  const fullKeys = new Map();
  for (const w of words) {
    const ks = VC.glossAltKeys(w.en || "", pack);
    fullKeys.set(w.id, ks);
    for (const k of ks) {
      if (!byKey.has(k)) byKey.set(k, []);
      byKey.get(k).push(w);
    }
  }

  const syn = new Map(words.map(w => [w.id, new Set()]));
  const tsyn = new Map(words.map(w => [w.id, new Set()]));
  const linkSyn = (a, b) => {
    if (a.id !== b.id) {
      syn.get(a.id).add(b.id);
      syn.get(b.id).add(a.id);
    }
  };

  for (const [, group] of byKey) {
    if (group.length < 2) continue;
    for (const a of group) {
      for (const b of group) linkSyn(a, b);
    }
  }

  // Directed typedSyn: target -> other when `other` is genuinely interchangeable on `target`'s meaning prompt.
  const primCache = new Map();
  const bareAllCache = new Map();
  for (const w of words) {
    const p = primarySense(w.en || "");
    primCache.set(w.id, {
      raw: p,
      bareKeys: bareKeysOf(p, pack),
      quals: qualifiersOf(p)
    });
    bareAllCache.set(w.id, allBareKeys(w.en || "", pack));
  }

  for (const t of words) {
    const tp = primCache.get(t.id);
    if (!tp.bareKeys.size) continue;
    for (const id of syn.get(t.id)) {
      const x = words.find(w => w.id === id);
      if (!x || x.w.toLowerCase() === t.w.toLowerCase()) continue;
      // Same POS when both specify POS (avoid noun "reason" accepted for conj "because")
      if (t.pos && x.pos && t.pos !== x.pos) continue;
      const xp = primCache.get(x.id);
      const xAll = bareAllCache.get(x.id);
      // Must cover every bare key of target's primary sense
      const coversPrimary = [...tp.bareKeys].every(k => xAll.has(k));
      if (!coversPrimary) continue;
      // If target has parenthetical qualifier(s) in its primary sense (e.g. "(পুরুষ)" vs "(নারী)"),
      // only accept `other` if `other`'s primary sense carries the exact same qualifier(s).
      if (tp.quals.length) {
        const sameQuals = tp.quals.length === xp.quals.length && tp.quals.every((q, i) => q === xp.quals[i]);
        if (!sameQuals) continue;
      } else if (xp.quals.length) {
        // Target is unqualified, other is specifically qualified -> only accept if exact full gloss matches
        if (normFull(t.en) !== normFull(x.en)) continue;
      }
      tsyn.get(t.id).add(x.id);
    }
  }

  // Exact full-gloss gate: if two distinct words still have identical full gloss (even across POS),
  // a learner literally cannot distinguish them on a meaning stimulus -> ensure typedSyn links them.
  const exactIssues = [];
  for (const t of words) {
    for (const x of words) {
      if (t.id === x.id || t.w.toLowerCase() === x.w.toLowerCase()) continue;
      if (normFull(t.en) && normFull(t.en) === normFull(x.en) && !tsyn.get(t.id).has(x.id)) {
        linkSyn(t, x);
        tsyn.get(t.id).add(x.id);
        exactIssues.push(`${t.id}(${t.w}/${t.pos}) <-> ${x.id}(${x.w}/${x.pos}) "${t.en}"`);
      }
    }
  }

  let synCount = 0, tsynCount = 0, maxSyn = 0;
  for (const w of words) {
    const s = [...syn.get(w.id)].sort();
    const ts = [...tsyn.get(w.id)].sort();
    if (s.length) { w.syn = s; synCount++; if (s.length > maxSyn) maxSyn = s.length; }
    if (ts.length) { w.typedSyn = ts; tsynCount++; }
  }

  if (!opts.dryRun) {
    fs.writeFileSync(wordsPath, JSON.stringify(words, null, 2) + "\n", "utf8");
  }
  return { total: words.length, synCount, tsynCount, maxSyn, exactIssues };
}

if (require.main === module) {
  const args = process.argv.slice(2);
  const dryRun = args.includes("--dry-run");
  const dirs = args.filter(a => !a.startsWith("--"));
  if (!dirs.length) {
    console.error("Usage: node tools/sync_synonyms.mjs [--dry-run] <packDir> [...]");
    process.exit(1);
  }
  for (const d of dirs) {
    const r = syncPack(path.resolve(d), { dryRun });
    console.log(`${d}: ${r.total} words | syn=${r.synCount} (maxDeg=${r.maxSyn}) | typedSyn=${r.tsynCount} | crossPosExact=${r.exactIssues.length}`);
    if (r.exactIssues.length) console.log("  crossPosExact:", r.exactIssues.slice(0, 6).join("; "));
  }
}

module.exports = { syncPack };
