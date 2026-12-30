"use strict";
// One table of every pack-gated flag and the engine sha that introduced it. Flag-off control tests
// build the pack an old engine shipped with packAsOf(pack, PINNED_SHA) instead of keeping their own
// delete lists: a new pack flag is appended here once and every pinned control strips it.
const { execFileSync } = require("child_process");
const path = require("path");

const ROOT = path.join(__dirname, "..", "..");

// sha = first commit on main's history carrying the flag in packs/zh/pack.json (or the schema doc for
// flags the zh pack does not use). Order = time order; append new flags at the end. A collapsed flag
// (COLLAPSED below, default engine behaviour) loses its row once its collapse stage lands: no suite
// builds a pack without it any more.
const FLAG_SINCE = [
  { key: "characters", sha: "1753d44", path: ["characters"] },
  { key: "pronFirst", sha: "6e8fec5", path: ["pronFirst"] },
  { key: "script", sha: "c394f7b", path: ["script"] },
  { key: "tones", sha: "3343dcb", path: ["tones"] },
  { key: "soundsReference", sha: "3343dcb", path: ["soundsReference"] },
  { key: "audio", sha: "e5ebb11", path: ["audio"] },
  { key: "typedFrom", sha: "5f5fd1f", path: ["typedFrom"] },
  { key: "optsOneScript", sha: "e957fe7", path: ["optsOneScript"] },
  { key: "characters.learn", sha: "f004799", path: ["characters", "learn"] },
  { key: "characters.bareBy", sha: "a2159fa", path: ["characters", "bareBy"] },
  { key: "characters.bareWords", sha: "a2159fa", path: ["characters", "bareWords"] },
  { key: "progressMap", sha: "8dc8fd6", path: ["progressMap"] },
  { key: "characters.start", sha: "a20398c", path: ["characters", "start"] },
  { key: "characters.ramp", sha: "a20398c", path: ["characters", "ramp"] },
  { key: "levelExam", sha: "a2dd814", path: ["levelExam"] },
  { key: "patterns", sha: "b41a85b", path: ["patterns"] },
  { key: "patternCue", sha: "34c5df3", path: ["patternCue"] },
  { key: "characters.bareByPair", sha: "34c5df3", path: ["characters", "bareByPair"] },
  { key: "eta", sha: "77e046a", path: ["eta"] },
  { key: "gapGender", sha: "cd94707", path: ["gapGender"] },
  { key: "credits", sha: "2fdf29d", path: ["credits"] },
  { key: "storyFirst", sha: "3e2129d", path: ["storyFirst"] },
];

// Flag collapse (TODO.md "Flag collapse"): the pack keys that read the same in all 14 live packs (scout: .cache/briefs/flag-collapse-scout.md),
// so they become default engine behaviour. pronUntilPrimer and placementChars are derived from script / characters, progressMap by presence,
// rereadPerfectDays is absent everywhere. tests/live_lock.js --check --strip boots every live pack without them and must equal the goldens once
// the collapse is done. progressMap carries the goals data the engine still reads, so a strip keeps it (COLLAPSED_DATA).
const COLLAPSED = [
  "glossFocus", "dayAware", "pauseNew", "helpClose", "readAnswerBlock", "optsMix", "listenQuestions", "readRotation", "wordsBy",
  "glossStyle", "pairs", "freqTiers", "progressView", "appView", "levelGate", "placementWhole", "placementEarlyStop", "placedRead",
  "placedKnown", "pronUntilPrimer", "placementChars", "progressMap", "rereadPerfectDays",
];
const COLLAPSED_DATA = ["progressMap"];
// The value every live pack shipped for each collapsed key. An engine older than the collapse reads them; the current engine
// ignores them. A control that compares this engine with an older sha boots the older side with withCollapsed(pack), so both
// run the behaviour that is now default. The derived keys (stage 3) follow the pack: pronUntilPrimer on a script pack,
// placementChars on a characters.learn "lag" pack (COLLAPSED_DERIVED); progressMap stays the pack's goals data.
const COLLAPSED_LIVE = {
  dayAware: true, pauseNew: true, listenQuestions: "all", readRotation: true, wordsBy: "typed", pairs: true, freqTiers: true,
  levelGate: 0.7, placementWhole: true, placementEarlyStop: true, placedRead: true, placedKnown: true,
  // stage 2
  appView: "v2", progressView: "v2", glossFocus: true, glossStyle: "primary", helpClose: true, readAnswerBlock: true, optsMix: true,
};
const COLLAPSED_DERIVED = {
  pronUntilPrimer: p => !!(p.script && typeof p.script === "object"),
  placementChars: p => !!(p.characters && typeof p.characters === "object" && p.characters.learn === "lag"),
};
function withCollapsed(pack) {
  const out = Object.assign(JSON.parse(JSON.stringify(pack)), COLLAPSED_LIVE);
  Object.keys(COLLAPSED_DERIVED).forEach(k => { if (COLLAPSED_DERIVED[k](out)) out[k] = true; else delete out[k]; });
  return out;
}

const byKey = new Map(FLAG_SINCE.map(f => [f.key, f]));
const ancestorCache = new Map();

function git(args) { return execFileSync("git", ["-C", ROOT].concat(args), { encoding: "utf8", stdio: ["ignore", "pipe", "pipe"] }); }

function requireInHistory(sha) {
  try { git(["cat-file", "-e", sha + "^{commit}"]); }
  catch (e) { throw new Error("pack_flags: sha " + sha + " is not in this repo's history (fetch it or fix the pin)"); }
}

// true when `ancestor` is an ancestor of (or equal to) `sha`; one git call per pair
function isAncestor(ancestor, sha) {
  const k = ancestor + ">" + sha;
  if (ancestorCache.has(k)) return ancestorCache.get(k);
  requireInHistory(sha); requireInHistory(ancestor);
  let r;
  try { git(["merge-base", "--is-ancestor", ancestor, sha]); r = true; }
  catch (e) { if (e.status === 1) r = false; else throw e; }
  ancestorCache.set(k, r);
  return r;
}

function removePath(obj, p) {
  let o = obj;
  for (let i = 0; i < p.length - 1; i++) { o = o && o[p[i]]; if (!o || typeof o !== "object") return; }
  if (o) delete o[p[p.length - 1]];
}

// deep copy of `pack` without the named flags (keys of FLAG_SINCE; a top-level pack key not in the table
// is accepted too, for fields older than any flag that a test drops on purpose)
function stripFlags(pack, keys) {
  const out = JSON.parse(JSON.stringify(pack));
  // sub-keys first: a parent removed earlier would hide them
  keys.slice().sort((a, b) => b.split(".").length - a.split(".").length).forEach(k => {
    const f = byKey.get(k);
    removePath(out, f ? f.path : k.split("."));
  });
  return out;
}

// deep copy of `pack` without the collapsed flags, keeping the data they carry
function stripCollapsed(pack) { return stripFlags(pack, COLLAPSED.filter(k => !COLLAPSED_DATA.includes(k))); }

// deep copy of `pack` as it shipped at `sha`: every flag introduced after `sha` removed.
// opts.keep: newer flags to leave on; opts.strip: extra keys to drop (isolation, not age).
function packAsOf(pack, sha, opts) {
  const o = opts || {};
  const keep = new Set(o.keep || []);
  const drop = FLAG_SINCE.filter(f => !keep.has(f.key) && !isAncestor(f.sha, sha)).map(f => f.key);
  return stripFlags(pack, drop.concat(o.strip || []));
}

// pack as it was just before flag `key` landed (the suite's feature-era pack); same opts as packAsOf
function packBefore(pack, key, opts) {
  const f = byKey.get(key);
  if (!f) throw new Error("pack_flags: unknown flag " + key);
  return packAsOf(pack, f.sha + "~1", opts);
}

// Level exam + critical set (engine default, 2026-10-12): a pinned-sha control compares the current screens without the
// chrome the base never had: Today's "Level exam ready" line and the Words-tab flag button (tests/exam_checks.js covers both).
const stripExam = h => typeof h === "string" ? h.replace(/<p class="pvs"><button type="button" class="showw" id="examReady"[^>]*>[^<]*<\/button><\/p>/g, "").replace(/<button type="button" class="cflag[^"]*" id="cf_[^"]*"[^>]*>[\s\S]*?<\/svg><\/button>/g, "") : h;
module.exports = { stripExam, FLAG_SINCE, COLLAPSED, COLLAPSED_DATA, COLLAPSED_LIVE, COLLAPSED_DERIVED, withCollapsed, stripCollapsed, packAsOf, packBefore, stripFlags, isAncestor };
