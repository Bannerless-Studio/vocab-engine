"use strict";
// Unit, parity, owner-progress, and validator checks for pack.storyFirst.
// Run: node tests/story_first_checks.js
const fs = require("fs");
const os = require("os");
const path = require("path");
const { spawnSync, execFileSync } = require("child_process");
const core = require("../engine/core.js");

const ROOT = path.join(__dirname, "..");
const ZH_DIR = path.join(ROOT, "packs", "zh");
const PACK = JSON.parse(fs.readFileSync(path.join(ZH_DIR, "pack.json"), "utf8"));
const WORDS = JSON.parse(fs.readFileSync(path.join(ZH_DIR, "words.json"), "utf8"));
const UNITS = JSON.parse(fs.readFileSync(path.join(ZH_DIR, "characters.json"), "utf8"));
const PASSAGES = JSON.parse(fs.readFileSync(path.join(ZH_DIR, "passages.json"), "utf8"));
const OWNER_PATH = path.join(ROOT, "..", ".cache", "owner-progress.json");

let passes = 0, fails = 0;
function check(name, cond, extra) {
  if (cond) { passes++; console.log(`PASS  ${name}`); }
  else { fails++; console.log(`FAIL  ${name}`); if (extra !== undefined) console.log("    " + String(extra).replace(/\n/g, "\n    ")); }
}
const eq = (a, b) => JSON.stringify(a) === JSON.stringify(b);
const sfPack = (cfg, base) => Object.assign(JSON.parse(JSON.stringify(base || PACK)), { storyFirst: cfg });
const plainPack = base => { const p = JSON.parse(JSON.stringify(base || PACK)); delete p.storyFirst; return p; };
const fresh = p => core.defaultProg(p || PACK);

// Tiny synthetic pack for deterministic edge-case tests
const mkPack = (extra) => Object.assign({
  key: "sf_test",
  name: "SF Test",
  tts: "zh-CN",
  levels: [{ id: "1", label: "L1" }, { id: "2", label: "L2" }, { id: "3", label: "L3" }],
  setSize: 10,
  placement: [["1", 1]],
  functionWords: [],
  typing: "pron",
  showPron: true,
  hasLessons: false,
  spaced: false,
  eta: {},
  characters: {
    label: "Chars",
    stages: [{ after: "2", levels: ["1", "2"] }, { after: "3", levels: ["3"] }],
    setSize: 10,
    mastered: 3,
    bare: 6,
    learnKinds: ["charPick", "charRead"],
    reviewKinds: ["charRead", "charSound"],
    learn: "lag",
    ramp: [3, 5, 8],
  },
  levelExam: { "1": "pinyin", "2": "characters", "3": "characters" },
}, extra || {});

const mkWords = () => [
  ...Array.from({ length: 10 }, (_, i) => ({ id: `w1_${i}`, w: `a${i}`, pron: `a${i}`, en: `e1_${i}`, lv: "1" })),
  ...Array.from({ length: 10 }, (_, i) => ({ id: `w2_${i}`, w: `b${i}`, pron: `b${i}`, en: `e2_${i}`, lv: "2" })),
  ...Array.from({ length: 5 }, (_, i) => ({ id: `w3_${i}`, w: `c${i}`, pron: `c${i}`, en: `e3_${i}`, lv: "3" })),
];
const mkUnits = (words) => words.map((w, i) => ({ id: `u_${i}`, t: w.w, lv: w.lv, words: [w.id] }));

// ---- 1. storyFirstConfig / storyFirstOn
check("config: absent / false / null / string / number -> null & off",
  [undefined, false, null, "yes", 1, []].every(v => {
    const p = plainPack();
    if (v !== undefined) p.storyFirst = v;
    return core.storyFirstConfig(p) === null && core.storyFirstOn(p) === false;
  }));
check("config: true returns defaults", eq(core.storyFirstConfig(sfPack(true)), {
  learnSize: core.STORY_LEARN_SIZE,
  charSize: core.STORY_CHAR_SIZE,
  readReady: core.STORY_READ_READY,
  tapCap: core.STORY_TAP_CAP,
}) && core.storyFirstOn(sfPack(true)) === true);
check("config: custom overrides accepted", eq(core.storyFirstConfig(sfPack({ learnSize: 4, charSize: 6, readReady: 0.9, tapCap: 0 })), {
  learnSize: 4, charSize: 6, readReady: 0.9, tapCap: 0,
}));
check("config: invalid subfields fall back to defaults", eq(core.storyFirstConfig(sfPack({
  learnSize: 0, charSize: -2, readReady: 0, tapCap: -1,
})), { learnSize: 5, charSize: 5, readReady: 0.85, tapCap: 3 })
  && eq(core.storyFirstConfig(sfPack({ learnSize: 2.5, charSize: "3", readReady: 1.2, tapCap: 1.5 })), {
    learnSize: 5, charSize: 5, readReady: 0.85, tapCap: 3,
  })
  && core.storyFirstConfig(sfPack({ readReady: 1 })).readReady === 1);

// ---- 2. Flag-off parity
{
  const pOff = plainPack();
  const prOff = fresh(pOff);
  const prOn = fresh(sfPack(true));
  check("flag-off: defaultProg unchanged with/without storyFirst", eq(prOff, prOn));
  check("flag-off: storyLearnPlan returns null", core.storyLearnPlan(PASSAGES, WORDS, pOff, prOff, UNITS) === null);
  const snapOff = core.todaySnapshot(pOff, WORDS, UNITS, prOff);
  check("flag-off: todaySnapshot works unchanged", snapOff && snapOff.stage && snapOff.stage.kind === "words");
  // nextReadItem delegates to rotation when off (returns null with 0 learned words)
  check("flag-off: nextReadItem returns null on fresh prog", core.nextReadItem(PASSAGES, WORDS, pOff, prOff, null, false, 1, () => 0.5, () => true) === null);
  // lagCharSet ignores charSize cap when off: L1 (10 units) with ramp [3, 5, 8] gives [3, 5, 2], L2 (10 units) gives [6, 4]
  const sw = mkWords(), su = mkUnits(sw), sp = mkPack();
  const pr = fresh(sp);
  sw.slice(0, 20).forEach(w => { pr.w[w.id] = { r: 2, w: 0, s: 2 }; });
  su.slice(0, 10).forEach(u => { pr.chars.c[u.id] = { r: 2, w: 0, s: 2 }; });
  const cOff = core.lagCharSet(sp, sw, su, pr);
  check("flag-off: lagCharSet uses full ramp [3, 5, 8] -> 6 remaining ramp units at L2 start", cOff && cOff.units.length === 6 && cOff.lv === "2", cOff && { len: cOff.units.length, lv: cOff.lv });
  const psOff = core.charPlanSets(sp, su);
  const psOn = core.charPlanSets(mkPack({ storyFirst: true }), su);
  check("flag-off vs on: charPlanSets ramp for L1 is [3,5,2] both; L2 is [6,4] off vs [5,5] on",
    eq(psOff.filter(s => s.lv === "1").map(s => s.units.length), [3, 5, 2])
    && eq(psOff.filter(s => s.lv === "2").map(s => s.units.length), [6, 4])
    && eq(psOn.filter(s => s.lv === "1").map(s => s.units.length), [3, 5, 2])
    && eq(psOn.filter(s => s.lv === "2").map(s => s.units.length), [5, 5]));
}

// ---- 3. passageFamiliarity
{
  const sw = mkWords();
  const sp = mkPack({ storyFirst: { readReady: 0.8 } });
  const pr = fresh(sp);
  // Known w1_0..w1_3 (4 words)
  sw.slice(0, 4).forEach(w => { core.markWordKnown(pr, w.id, sw, sp, 1); });
  const passage = {
    id: "p1", lv: "1", title: "T", text: "a0a4a0a5a6",
    sentences: [
      {
        t: "a0a4a0a5",
        en: "s1",
        words: ["w1_0", "w1_4", "w1_5", "w1_6"], // w1_6 has no span -> counted once
        spans: [[0, 2, "w1_0"], [2, 4, "w1_4"], [4, 6, "w1_0"], [6, 8, "w1_5"]],
      },
      {
        t: "a1a4",
        en: "s2",
        words: ["w1_1", "w1_4"], // fallback (no spans)
      },
    ],
    questions: [],
  };
  // Occurrences: s1 = [w1_0, w1_4, w1_0, w1_5, w1_6] (5), s2 = [w1_1, w1_4] (2) -> total 7
  // Learned: w1_0 (x2), w1_1 (x1) -> seen 3, known 3
  // Unknown freq: w1_4 (x2), w1_5 (x1), w1_6 (x1) -> sorted [w1_4, w1_5, w1_6]
  const fArr = core.passageFamiliarity(passage, sw, pr, sp);
  const fMap = core.passageFamiliarity(passage, new Map(sw.map(w => [w.id, w])), pr, sp);
  const fObj = core.passageFamiliarity(passage, Object.fromEntries(sw.map(w => [w.id, w])), pr, sp);
  check("passageFamiliarity: exact token counts, unspanned inclusion, freq sort",
    fArr.total === 7 && fArr.seen === 3 && fArr.known === 3
    && Math.abs(fArr.pct - 3 / 7) < 1e-9 && Math.abs(fArr.knownPct - 3 / 7) < 1e-9
    && fArr.uniqueTotal === 5 && eq(fArr.unknownIds, ["w1_4", "w1_5", "w1_6"])
    && fArr.newCount === 3 && fArr.ready === false, fArr);
  check("passageFamiliarity: accepts Map and plain object word lookup",
    eq(fArr, fMap) && eq(fArr, fObj));

  // Learned-only vs known-only distinction
  const prSeen = fresh(sp);
  sw.slice(0, 4).forEach(w => { prSeen.w[w.id] = { r: 1, w: 0, s: 1 }; });
  const fSeen = core.passageFamiliarity(passage, sw, prSeen, sp);
  check("passageFamiliarity: seen != known when words not yet mastered", fSeen.seen === 3 && fSeen.known === 0, fSeen);

  // Ready threshold boundary
  sw.slice(4, 6).forEach(w => { prSeen.w[w.id] = { r: 1, w: 0, s: 1 }; }); // 6/7 = 0.857 >= 0.8
  check("passageFamiliarity: ready true when pct >= readReady", core.passageFamiliarity(passage, sw, prSeen, sp).ready === true);
}

// ---- 4. storyLearnPlan
{
  const sw = mkWords(), su = mkUnits(sw);
  const sp = mkPack({ storyFirst: { learnSize: 3, charSize: 5, readReady: 0.85, tapCap: 3 } });
  const ps = [
    { id: "big", lv: "1", title: "Big", text: "x", sentences: [{ t: "x", en: "x", words: ["w1_0", "w1_1", "w1_2", "w1_3", "w1_4"] }], questions: [] },
    { id: "micro", lv: "1", title: "Micro", text: "x", sentences: [{ t: "x", en: "x", words: ["w1_5", "w1_6", "w1_5", "w2_0"] }], questions: [] },
    { id: "tiny2", lv: "1", title: "Tiny2", text: "x", sentences: [{ t: "x", en: "x", words: ["w1_7", "w1_8", "w1_9"] }], questions: [] },
    { id: "l2p", lv: "2", title: "L2", text: "x", sentences: [{ t: "x", en: "x", words: ["w2_0", "w2_1"] }], questions: [] },
  ];
  const pr = fresh(sp);
  const plan1 = core.storyLearnPlan(ps, sw, sp, pr, su);
  // micro has 3 unique unknowns (w1_5 x2, w1_6, w2_0); tiny2 also has 3 unique unknowns (w1_7, w1_8, w1_9)
  // Both 0% seen, micro has total 4 > tiny2 total 3 -> tiny2 wins tie-break!
  check("storyLearnPlan: picks fewest newCount, tie-breaks by smallest total",
    plan1 && plan1.passage && plan1.passage.id === "tiny2" && eq(plan1.words.map(w => w.id), ["w1_7", "w1_8", "w1_9"]) && plan1.remainingAfter === 0,
    plan1 && { pid: plan1.passage && plan1.passage.id, words: plan1.words.map(w => w.id) });

  // Mark tiny2 done; now micro (3 unk, 0%, total 4) beats big (5 unk)
  pr.read = { unlocked: {}, done: { tiny2: { sc: 1, n: 1, d: "2026-01-01", x: 1, s: 1 } } };
  const plan2 = core.storyLearnPlan(ps, sw, sp, pr, su);
  check("storyLearnPlan: same-level words ordered first, then freq DESC",
    plan2 && plan2.passage.id === "micro" && eq(plan2.words.map(w => w.id), ["w1_5", "w1_6", "w2_0"]),
    plan2 && plan2.words.map(w => w.id));

  // Learn big's words + micro's words (including w2_0) -> all unread L1 passages have 0 unknowns, L1 still has w1_7..w1_9 unlearned -> fallback to nextNewSet
  ["w1_0", "w1_1", "w1_2", "w1_3", "w1_4", "w1_5", "w1_6", "w2_0"].forEach(id => { pr.w[id] = { r: 2, w: 0, s: 2 }; });
  const planFallback = core.storyLearnPlan(ps, sw, sp, pr, su);
  check("storyLearnPlan: falls back to non-story level words when unread L1 passages have 0 unknowns",
    planFallback && planFallback.passage === null && eq(planFallback.words.map(w => w.id), ["w1_7", "w1_8", "w1_9"]) && planFallback.remainingAfter === 0,
    planFallback);

  // Finish L1 words but do NOT mark them known -> levelGateHold blocks L2 storyLearnPlan!
  ["w1_7", "w1_8", "w1_9"].forEach(id => { pr.w[id] = { r: 1, w: 0, s: 1 }; });
  check("storyLearnPlan: respects levelGateHold", core.storyLearnPlan(ps, sw, sp, pr, su) === null);

  // Mark 7/10 L1 known -> gate opens for L2
  sw.slice(0, 7).forEach(w => { core.markWordKnown(pr, w.id, sw, sp, 1); });
  const planL2 = core.storyLearnPlan(ps, sw, sp, pr, su);
  check("storyLearnPlan: opens L2 once gate met", planL2 && planL2.lv === "2" && planL2.passage.id === "l2p", planL2 && planL2.lv);
}

// ---- 5. storyNextPassage + storyCatalog
{
  const sw = mkWords();
  const sp = mkPack({ storyFirst: { readReady: 0.85 } });
  // 20-word helper builder
  const mkP = (id, lv, knownN, totalN) => {
    const ws = [];
    for (let i = 0; i < knownN; i++) ws.push(sw[i % 10].id);
    for (let i = 0; i < totalN - knownN; i++) ws.push(sw[10 + (i % 10)].id);
    return { id, lv, title: id, text: "x", sentences: [{ t: "x", en: "x", words: ws }], questions: [] };
  };
  const pr = fresh(sp);
  sw.slice(0, 10).forEach(w => { pr.w[w.id] = { r: 1, w: 0, s: 1 }; }); // L1 learned (10 words)
  const ps = [
    mkP("p86", "2", 18, 21), // 85.7% (band 2)
    mkP("p95", "2", 19, 20), // 95.0% (band 1)
    mkP("p100", "2", 10, 10), // 100% (band 0)
    mkP("p100_l1", "1", 10, 10), // 100% (band 0, lower lv)
    mkP("p50", "2", 5, 10), // 50% (not ready)
  ];
  const r1 = core.storyNextPassage(ps, sw, sp, pr, false, 1, () => 0.1, () => true);
  check("storyNextPassage: band 0 (100%) lower lv wins first", r1 && r1.p.id === "p100_l1" && r1.reason === "new" && r1.mode === "read", r1 && r1.p.id);
  pr.read = { unlocked: {}, done: { p100_l1: { sc: 1, n: 1, d: "2026-01-01", x: 1, s: 1 } } };
  // Session 2 after read pass in session 1 -> listen pass alternation!
  const rListen = core.storyNextPassage(ps, sw, sp, pr, false, 2, () => 0.1, () => true);
  check("storyNextPassage: alternates to listen pass after a reading pass", rListen && rListen.mode === "listen" && rListen.p.id === "p100_l1", rListen);
  // After listen pass (ls: 2), next read pick is p100 (band 0)
  pr.read.done.p100_l1.ls = 2;
  const r2 = core.storyNextPassage(ps, sw, sp, pr, false, 2, () => 0.1, () => true);
  check("storyNextPassage: picks next band 0 after listen pass", r2 && r2.p.id === "p100", r2 && r2.p.id);
  pr.read.done.p100 = { sc: 1, n: 1, d: "2026-01-01", x: 1, s: 2, ls: 2 };
  const r3 = core.storyNextPassage(ps, sw, sp, pr, false, 3, () => 0.1, () => true);
  check("storyNextPassage: band 1 (95%) beats band 2 (85.7%)", r3 && r3.p.id === "p95", r3 && r3.p.id);
  pr.read.done.p95 = { sc: 1, n: 1, d: "2026-01-01", x: 1, s: 3, ls: 3 };
  const r4 = core.storyNextPassage(ps, sw, sp, pr, false, 4, () => 0.1, () => true);
  check("storyNextPassage: band 2 (85.7%) served when band 0 & 1 done", r4 && r4.p.id === "p86", r4 && r4.p.id);

  // prog.pl ranking within band
  const prPl = fresh(sp);
  sw.slice(0, 10).forEach(w => { prPl.w[w.id] = { r: 1, w: 0, s: 1 }; });
  prPl.pl = "2";
  const rPl = core.storyNextPassage([mkP("l1_100", "1", 10, 10), mkP("l2_100", "2", 10, 10)], sw, sp, prPl, false, 1, () => 0.1, () => true);
  check("storyNextPassage: prog.pl prefers placed level within same band", rPl && rPl.p.id === "l2_100", rPl && rPl.p.id);

  // Paused with no done passages -> null
  check("storyNextPassage: returns null when reviewOnly and no done passages",
    core.storyNextPassage(ps, sw, sp, fresh(sp), true, 1, () => 0.1, () => true) === null);

  // Early sessions (0 words -> no story >= 85%): advances Read S1 -> Listen S1 -> Read S2 -> Listen S2 -> Read S3 (no S1 loop!)
  {
    const prEarly = fresh(sp);
    const ePs = [mkP("s1", "1", 4, 10), mkP("s2", "1", 6, 12), mkP("s3", "1", 8, 14)];
    const e1 = core.storyNextPassage(ePs, sw, sp, prEarly, false, 1, () => 0.1, () => true);
    check("storyNextPassage early S1: picks smallest unread warmup story s1", e1 && e1.p.id === "s1" && e1.mode === "read" && e1.warmup === true, e1);
    prEarly.read = { unlocked: {}, done: { s1: { sc: 1, n: 1, d: "2026-01-01", x: 1, s: 1 } } };
    const e2 = core.storyNextPassage(ePs, sw, sp, prEarly, false, 2, () => 0.1, () => true);
    check("storyNextPassage early S2: gives s1 its single listen pass", e2 && e2.p.id === "s1" && e2.mode === "listen", e2);
    prEarly.read.done.s1 = { sc: 1, n: 1, d: "2026-01-01", x: 2, s: 2, ls: 2 };
    const e3 = core.storyNextPassage(ePs, sw, sp, prEarly, false, 3, () => 0.1, () => true);
    check("storyNextPassage early S3: advances to unread s2 instead of looping s1", e3 && e3.p.id === "s2" && e3.mode === "read" && e3.warmup === true, e3);
    prEarly.read.done.s2 = { sc: 1, n: 1, d: "2026-01-01", x: 1, s: 3 };
    const e4 = core.storyNextPassage(ePs, sw, sp, prEarly, false, 4, () => 0.1, () => true);
    check("storyNextPassage early S4: gives s2 its single listen pass", e4 && e4.p.id === "s2" && e4.mode === "listen", e4);
    prEarly.read.done.s2 = { sc: 1, n: 1, d: "2026-01-01", x: 2, s: 4, ls: 4 };
    const e5 = core.storyNextPassage(ePs, sw, sp, prEarly, false, 5, () => 0.1, () => true);
    check("storyNextPassage early S5: advances to unread s3 instead of looping s1/s2", e5 && e5.p.id === "s3" && e5.mode === "read" && e5.warmup === true, e5);
    // All stories done: review reread avoids repeating previous session's story back-to-back
    prEarly.read.done.s3 = { sc: 1, n: 1, d: "2026-01-01", x: 2, s: 5, ls: 5 };
    const e6 = core.storyNextPassage(ePs, sw, sp, prEarly, false, 6, () => 0.1, () => true);
    check("storyNextPassage all-done reread: avoids immediately repeating session 5 story s3", e6 && e6.reason === "reread" && e6.p.id !== "s3", e6);
  }

  // nextReadItem delegates to storyNextPassage when storyFirst is on
  const rDeleg = core.nextReadItem(ps, sw, sp, pr, null, false, 4, () => 0.1, () => true);
  check("nextReadItem: routes to storyNextPassage when storyFirst on", rDeleg && rDeleg.p.id === "p86", rDeleg && rDeleg.p.id);

  // storyCatalog Day-1 highlight (no ready unread -> fewest newCount)
  const catDay1 = core.storyCatalog(ps, sw, sp, fresh(sp));
  check("storyCatalog: Day-1 beginner gets recommended unread with fewest unknowns",
    catDay1.items.length === ps.length && catDay1.recommended && catDay1.recommended.p.id === "p100",
    catDay1.recommended && catDay1.recommended.p.id);
}

// ---- 6. lagCharSet cap under storyFirst
{
  const sw = mkWords(), su = mkUnits(sw);
  const sp = mkPack({ storyFirst: { charSize: 5 } });
  const pr = fresh(sp);
  // Learn all L1 (10) and L2 (10) words; teach all L1 units (10)
  sw.slice(0, 20).forEach(w => { pr.w[w.id] = { r: 2, w: 0, s: 2 }; });
  su.slice(0, 10).forEach(u => { pr.chars.c[u.id] = { r: 2, w: 0, s: 2 }; });
  // L2 has 10 units; without storyFirst ramp [3,5,8] gives chunk 8; with charSize 5 it caps to 5!
  const cs = core.lagCharSet(sp, sw, su, pr);
  check("lagCharSet: caps L2 chunk at charSize 5 under storyFirst", cs && cs.units.length === 5 && cs.lv === "2", cs && { len: cs.units.length, lv: cs.lv });
  // Fresh L1 still ramps with [3] first, then [5]!
  const prFresh = fresh(sp);
  sw.slice(0, 10).forEach(w => { prFresh.w[w.id] = { r: 2, w: 0, s: 2 }; });
  const c1 = core.lagCharSet(sp, sw, su, prFresh);
  su.slice(0, 3).forEach(u => { prFresh.chars.c[u.id] = { r: 2, w: 0, s: 2 }; });
  const c2 = core.lagCharSet(sp, sw, su, prFresh);
  check("lagCharSet: preserves ramp entries below charSize ([3], then 5)",
    c1 && c1.units.length === 3 && c2 && c2.units.length === 5,
    [c1 && c1.units.length, c2 && c2.units.length]);
}

// ---- 7. capPassageWeakWords
{
  const sw = mkWords(), su = mkUnits(sw);
  const sp = mkPack({ storyFirst: { tapCap: 2 } });
  const pr = fresh(sp);
  // Learn L1 words (10), mark only 3 known -> levelGateHold gates L2!
  sw.slice(0, 10).forEach(w => { pr.w[w.id] = { r: 1, w: 0, s: 1 }; });
  sw.slice(0, 3).forEach(w => { core.markWordKnown(pr, w.id, sw, sp, 1); });
  // Now make w1_9 unlearned by leaving only w1_0..w1_8 learned -> unlearned w1_9 (below gate), w2_0 (gated), w2_1 (pinned gated)
  const pr2 = fresh(sp);
  sw.slice(0, 5).forEach(w => { pr2.w[w.id] = { r: 1, w: 0, s: 1 }; });
  const entries = [
    { id: "w1_0", weight: 1, why: ["tapped"] }, // learned -> keep
    { id: "w1_6", weight: 1, why: ["tapped"] }, // unlearned, below gate -> keep (#1)
    { id: "w1_7", weight: 1, why: ["tapped"] }, // unlearned, below gate -> keep (#2)
    { id: "w1_8", weight: 1, why: ["tapped"] }, // unlearned, below gate -> capped (weight 0)
    { id: "w2_0", weight: 1, why: ["tapped"] }, // unlearned, gated? (L1 not full so no gate yet)
  ];
  const out = core.capPassageWeakWords(entries, pr2, sw, sp, undefined, new Set(), su);
  check("capPassageWeakWords: keeps learned + up to tapCap unlearned, zeroes overflow without mutating input",
    eq(out.map(e => e.weight), [1, 1, 1, 0, 0]) && entries[3].weight === 1,
    out.map(e => [e.id, e.weight]));

  // Now with gate active on L2 (all L1 learned, <70% known):
  const entriesG = [
    { id: "w1_0", weight: 2, why: ["wrong"] }, // learned -> keep
    { id: "w2_0", weight: 1, why: ["tapped"] }, // unlearned, gated -> weight 0
    { id: "w2_1", weight: 1, why: ["tapped"] }, // unlearned, gated BUT pinned -> keep
  ];
  const outG = core.capPassageWeakWords(entriesG, pr, sw, sp, 3, new Set(["w2_1"]), su);
  check("capPassageWeakWords: suppresses gated higher-level unlearned taps unless pinned",
    eq(outG.map(e => e.weight), [2, 0, 1]),
    outG.map(e => [e.id, e.weight]));
}

// ---- 8. markWordKnown
{
  const sw = mkWords(), su = mkUnits(sw);
  const sp = mkPack({ storyFirst: true });
  const pr = fresh(sp);
  pr.w.w2_0 = { r: 1, w: 2, s: 0, prov: 1, d: 1, k: 1 };
  pr.crit = { w2_0: 1 };
  const rec = core.markWordKnown(pr, "w2_0", sw, sp, 5);
  const vRes = core.validateProgShape(pr, core.levelIds(sp));
  check("markWordKnown: wordKnown true, clears prov/d/k/crit, passes validateProgShape",
    !!rec
    && core.wordKnown(pr.w.w2_0, sw.find(w => w.id === "w2_0"), sp) === true
    && pr.w.w2_0.prov === undefined && pr.w.w2_0.d === undefined && pr.w.w2_0.k === undefined
    && !core.critHas(pr, "w2_0")
    && vRes.ok === true,
    { rec: pr.w.w2_0, v: vRes });
  check("markWordKnown: does NOT spoof chars.c under levelExam characters",
    !pr.chars.c.u_10
    && core.wordKnownX(pr.w.w2_0, sw.find(w => w.id === "w2_0"), sp, pr, core.unitByWord(su)) === false);
  // Accepts Map / object lookup and returns null for unknown id
  check("markWordKnown: handles unknown id and Map words",
    core.markWordKnown(pr, "no_such_id", sw, sp, 5) === null
    && !!core.markWordKnown(pr, "w1_0", new Map(sw.map(w => [w.id, w])), sp, 5)
    && core.wordKnown(pr.w.w1_0, sw[0], sp) === true);
}

// ---- 9. Owner progress (.cache/owner-progress.json)
if (fs.existsSync(OWNER_PATH)) {
  const raw = fs.readFileSync(OWNER_PATH, "utf8");
  const owner = JSON.parse(raw);
  const before = JSON.stringify(owner);
  const sfZh = sfPack(true);

  const booted = core.bootProg(raw, sfZh, null, UNITS);
  const vOwner = core.validateProgShape(owner, core.levelIds(sfZh));
  check("owner: validateProgShape ok", vOwner.ok === true, vOwner);
  check("owner: bootProg round-trip preserves exact JSON",
    !booted.reason && JSON.stringify(booted.prog) === JSON.stringify(owner));

  const cat = core.storyCatalog(PASSAGES, WORDS, sfZh, owner, UNITS);
  const done = (owner.read && owner.read.done) || {};
  const hsk4Unread = cat.items.filter(it => it.p.lv === "4" && !done[it.p.id]);
  const pcts = hsk4Unread.map(it => it.fam.pct).sort((a, b) => a - b);
  const median = pcts[Math.floor(pcts.length / 2)];
  const ge85 = hsk4Unread.filter(it => it.fam.ready).length;
  check("owner: HSK 4 unread stories show ~84% median & 6+ stories >= 85%",
    hsk4Unread.length >= 6 && median >= 0.78 && median <= 0.90 && ge85 >= 6,
    { n: hsk4Unread.length, median: +(median * 100).toFixed(1), ge85 });

  const nextP = core.storyNextPassage(PASSAGES, WORDS, sfZh, owner, false, core.daySn(owner) + 1, () => 0.1, () => true);
  check("owner: storyNextPassage returns a ready story without READ_UNLOCK wall",
    nextP && (nextP.mode === "listen" || (nextP.fam && nextP.fam.ready)),
    nextP && { id: nextP.p.id, lv: nextP.p.lv, mode: nextP.mode, pct: nextP.fam && nextP.fam.pct });

  // Simulate finishing all HSK 3 unread stories -> HSK 4 ready story is served even with HSK 3 gate held!
  const ownerNo3 = JSON.parse(raw);
  PASSAGES.filter(p => p.lv === "3" && !ownerNo3.read.done[p.id]).forEach(p => {
    ownerNo3.read.done[p.id] = { sc: 1, n: 1, d: "2026-10-13", x: 1, s: 1, ls: 1 };
  });
  Object.values(ownerNo3.read.done).forEach(r => { r.ls = Math.max(r.ls || 0, r.s || 0); });
  const next4 = core.storyNextPassage(PASSAGES, WORDS, sfZh, ownerNo3, false, core.daySn(ownerNo3) + 1, () => 0.1, () => true);
  check("owner: unlocks HSK 4 ready story once HSK 3 unread stories done",
    next4 && next4.p.lv === "4" && next4.fam && next4.fam.ready,
    next4 && { id: next4.p.id, lv: next4.p.lv, pct: next4.fam && next4.fam.pct });

  check("owner: storyCatalog / storyNextPassage do not mutate prog", JSON.stringify(owner) === before);
} else {
  console.log("SKIP  .cache/owner-progress.json not present");
}

// ---- 10. validate_pack.py checks for storyFirst + titleEn
{
  const tmp = fs.mkdtempSync(path.join(os.tmpdir(), "sf-val-"));
  const runVal = (packMod, passagesMod) => {
    const d = path.join(tmp, "pack");
    fs.rmSync(d, { recursive: true, force: true });
    fs.mkdirSync(d);
    fs.readdirSync(ZH_DIR).forEach(f => fs.copyFileSync(path.join(ZH_DIR, f), path.join(d, f)));
    fs.writeFileSync(path.join(d, "pack.json"), JSON.stringify(packMod, null, 1));
    if (passagesMod) fs.writeFileSync(path.join(d, "passages.json"), JSON.stringify(passagesMod, null, 1));
    execFileSync("python3", [path.join(ROOT, "tools", "jsonify_pack.py"), d], { stdio: ["ignore", "pipe", "pipe"] });
    const r = spawnSync("python3", [path.join(ROOT, "tools", "validate_pack.py"), d], { encoding: "utf8", maxBuffer: 1 << 26 });
    return { code: r.status, out: (r.stdout || "") + (r.stderr || "") };
  };
  try {
    const ok1 = runVal(sfPack(true), [Object.assign({}, PASSAGES[0], { titleEn: "Test Story" }), ...PASSAGES.slice(1)]);
    check("validate_pack: storyFirst: true + passage.titleEn passes", ok1.code === 0, ok1.out);
    const ok2 = runVal(sfPack({ learnSize: 5, charSize: 5, readReady: 0.85, tapCap: 3 }));
    check("validate_pack: valid storyFirst object passes", ok2.code === 0, ok2.out);
    const bad = runVal(sfPack({ learnSize: 0, readReady: 1.5, tapCap: -1, bogus: 1 }));
    check("validate_pack: invalid storyFirst keys/ranges error",
      bad.code === 1
      && /unknown keys/.test(bad.out)
      && /learnSize/.test(bad.out)
      && /readReady/.test(bad.out)
      && /tapCap/.test(bad.out), bad.out);
    const badTitle = runVal(sfPack(true), [Object.assign({}, PASSAGES[0], { titleEn: "   " }), ...PASSAGES.slice(1)]);
    check("validate_pack: empty passage.titleEn errors", badTitle.code === 1 && /titleEn/.test(badTitle.out), badTitle.out);
  } catch (e) {
    if (e && e.code === "EPERM") console.log("SKIP  validate_pack subprocess blocked by sandbox (EPERM)");
    else throw e;
  } finally {
    fs.rmSync(tmp, { recursive: true, force: true });
  }
}

// ---- 11. UI / DOM checks (app.html harness, storyFirst ON vs OFF)
function loadPackConst(file, name) {
  return new Function(fs.readFileSync(file, "utf8") + `\nreturn ${name};`)();
}
function matchSimple(el, sel) {
  sel = sel.trim();
  if (!sel || sel === "*") return true;
  let rest = sel;
  const tagM = /^([a-zA-Z][\w-]*)/.exec(rest);
  if (tagM) {
    if (el.tagName !== tagM[1].toUpperCase()) return false;
    rest = rest.slice(tagM[0].length);
  }
  let m;
  const re = /#([\w-]+)|\.([\w-]+)|\[([a-zA-Z_:][\w:.-]*)(?:="([^"]*)")?\]/g;
  while ((m = re.exec(rest))) {
    if (m[1] && el.id !== m[1]) return false;
    if (m[2] && !el.classList.contains(m[2])) return false;
    if (m[3]) {
      if (!(m[3] in el._attrs)) return false;
      if (m[4] !== undefined && String(el._attrs[m[3]]) !== m[4]) return false;
    }
  }
  return true;
}
function makeSfDom(appHtml) {
  const registry = new Map();
  const tabButtons = [];
  function parseAttrs(str) {
    const attrs = {};
    const re = /([a-zA-Z_:][\w:.-]*)(?:\s*=\s*"([^"]*)")?/g;
    let m;
    while ((m = re.exec(str || ""))) attrs[m[1]] = m[2] !== undefined ? m[2] : "";
    return attrs;
  }
  class El {
    constructor(tag, attrs) {
      this.tagName = (tag || "div").toUpperCase();
      this._attrs = Object.assign({}, attrs);
      this._classes = new Set((this._attrs.class || "").split(/\s+/).filter(Boolean));
      this._html = "";
      this._text = "";
      this.style = { setProperty(k, v) { this[k] = v; } };
      this.hidden = "hidden" in this._attrs;
      this.disabled = "disabled" in this._attrs;
      this.value = "";
      this.onclick = null;
      this.oninput = null;
      this.onchange = null;
      this.onkeydown = null;
      this._listeners = {};
      this._children = [];
      this._all = [];
      this._parent = null;
      this._rect = { top: 200, bottom: 230, left: 40, right: 100, width: 60, height: 30 };
      this.offsetHeight = 240;
      if (this._attrs.id) registry.set(this._attrs.id, this);
    }
    get id() { return this._attrs.id || ""; }
    set id(v) { this._attrs.id = v; registry.set(v, this); }
    get className() { return [...this._classes].join(" "); }
    set className(v) { this._classes = new Set(String(v || "").split(/\s+/).filter(Boolean)); }
    get classList() {
      const s = this._classes;
      return {
        add: (...c) => c.forEach(x => { if (x) s.add(x); }),
        remove: (...c) => c.forEach(x => s.delete(x)),
        toggle: (c, f) => { if (f === undefined) { s.has(c) ? s.delete(c) : s.add(c); } else { f ? s.add(c) : s.delete(c); } },
        contains: c => s.has(c),
      };
    }
    get dataset() {
      const attrs = this._attrs;
      const toKebab = k => k.replace(/[A-Z]/g, m => "-" + m.toLowerCase());
      return new Proxy({}, {
        get(_, k) { return attrs["data-" + toKebab(String(k))]; },
        set(_, k, v) { attrs["data-" + toKebab(String(k))] = String(v); return true; },
      });
    }
    get children() { return this._children; }
    get innerHTML() { return this._html; }
    set innerHTML(h) {
      this._html = String(h == null ? "" : h);
      this._children = [];
      this._all = [];
      parseSubtree(this, this._html);
    }
    get textContent() { return this._text || this._html.replace(/<[^>]+>/g, ""); }
    set textContent(t) { this._text = String(t); this._html = String(t); }
    setAttribute(k, v) {
      this._attrs[k] = String(v);
      if (k === "id") registry.set(String(v), this);
      if (k === "class") this.className = v;
    }
    getAttribute(k) { return k in this._attrs ? this._attrs[k] : undefined; }
    addEventListener(t, f) { (this._listeners[t] = this._listeners[t] || []).push(f); }
    removeEventListener() {}
    appendChild(c) { if (c) { c._parent = this; this._children.push(c); this._all.push(c); } return c; }
    insertBefore(c) { if (c) { c._parent = this; this._children.unshift(c); this._all.push(c); } return c; }
    get firstChild() { return this._children[0] || null; }
    remove() { this._removed = true; }
    focus() {}
    scrollIntoView() {}
    getBoundingClientRect() { return this._rect; }
    contains(x) {
      for (let n = x; n; n = n._parent) if (n === this) return true;
      return false;
    }
    closest(sel) {
      const parts = String(sel).split(",");
      for (let n = this; n; n = n._parent) {
        if (parts.some(p => matchSimple(n, p))) return n;
      }
      return null;
    }
    click() {
      const ev = { target: this, preventDefault() {}, stopPropagation() {} };
      if (this.onclick) this.onclick(ev);
      (this._listeners.click || []).forEach(f => f(ev));
    }
    querySelectorAll(sel) {
      const parts = String(sel).split(",").map(s => s.trim()).filter(Boolean);
      return this._all.filter(n => !n._removed && parts.some(p => matchSimple(n, p)));
    }
    querySelector(sel) { return this.querySelectorAll(sel)[0] || null; }
  }
  const VOID = new Set(["input", "br", "hr", "img", "meta", "link", "path"]);
  function parseSubtree(root, html) {
    const stack = [root];
    const re = /<!--[\s\S]*?-->|<(\/?)([a-zA-Z][\w-]*)((?:\s+[a-zA-Z_:][\w:.-]*(?:\s*=\s*"[^"]*")?)*)\s*(\/?)>|([^<]+)/g;
    let m;
    while ((m = re.exec(html))) {
      if (m[0].startsWith("<!--")) continue;
      if (m[5] !== undefined) {
        for (let i = 1; i < stack.length; i++) stack[i]._text += m[5];
        continue;
      }
      const closing = m[1] === "/", tag = m[2].toLowerCase(), selfClose = m[4] === "/" || VOID.has(tag);
      if (closing) {
        for (let i = stack.length - 1; i > 0; i--) {
          if (stack[i].tagName === tag.toUpperCase()) { stack.length = i; break; }
        }
        continue;
      }
      const el = new El(tag, parseAttrs(m[3]));
      const parent = stack[stack.length - 1];
      el._parent = parent;
      for (const anc of stack) anc._all.push(el);
      parent._children.push(el);
      if (!selfClose) stack.push(el);
    }
  }
  const docEl = new El("html", {});
  const body = new El("body", {});
  const docListeners = {};
  const document = {
    documentElement: docEl,
    body,
    head: new El("head", {}),
    title: "",
    readyState: "complete",
    visibilityState: "visible",
    activeElement: null,
    lastChild: null,
    _listeners: docListeners,
    getElementById: id => registry.get(id) || null,
    createElement: tag => new El(tag, {}),
    createTextNode: t => ({ nodeType: 3, textContent: t }),
    addEventListener(t, f) { (docListeners[t] = docListeners[t] || []).push(f); },
    removeEventListener() {},
    querySelector(sel) {
      const m = /^#tabs button\[data-t="([^"]+)"\]$/.exec(sel);
      if (m) return tabButtons.find(b => b.dataset.t === m[1]) || null;
      return sel === ".wrap" ? registry.get("wrap") || null : null;
    },
    querySelectorAll(sel) { return sel === "#tabs button" ? tabButtons : []; },
  };
  for (const id of ["htitle", "score", "storeWarn", "panel", "live", "tabs", "wrap"]) {
    registry.set(id, new El("div", { id }));
  }
  const navM = /<nav[^>]*id="tabs"[^>]*>([\s\S]*?)<\/nav>/.exec(appHtml);
  if (navM) {
    const bRe = /<button([^>]*)>([\s\S]*?)<\/button>/g;
    let m;
    while ((m = bRe.exec(navM[1]))) {
      const b = new El("button", parseAttrs(m[1]));
      b._parent = registry.get("tabs");
      tabButtons.push(b);
    }
  }
  return { document, registry, tabButtons };
}
function memStore() {
  const m = new Map();
  return {
    getItem: k => m.has(k) ? m.get(k) : null,
    setItem: (k, v) => { m.set(k, String(v)); },
    removeItem: k => { m.delete(k); },
  };
}
async function bootApp(o) {
  const appHtml = fs.readFileSync(path.join(ROOT, "engine", "app.html"), "utf8");
  const scripts = [...appHtml.matchAll(/<script>([\s\S]*?)<\/script>/g)];
  const bodySrc = scripts[scripts.length - 1][1];
  const { document, tabButtons } = makeSfDom(appHtml);
  const spoken = [];
  const spokenUtterances = [];
  const audioPlayed = [];
  const win = {
    innerWidth: o.width || 390,
    innerHeight: o.height || 844,
    addEventListener() {},
    scrollTo() {},
    VocabCore: core,
    speechSynthesis: {
      speaking: false,
      pending: false,
      paused: false,
      getVoices: () => o.voices || [{ lang: "zh-CN", name: "Ting-Ting", voiceURI: "zh" }],
      speak(u) { spoken.push(u.text); spokenUtterances.push(u); },
      cancel() {},
      resume() {},
    },
    SpeechSynthesisUtterance: function(t) { this.text = t; },
  };
  const ls = o.ls || memStore();
  const fnBody = `${bodySrc}\nreturn { prog: () => prog, RD: () => RD, tab: () => tab, STORY_FIRST, clickTab: t => { const b = document.querySelector('#tabs button[data-t="' + t + '"]'); if (b) b.click(); }, el: id => document.getElementById(id), doc: document, startPassage, sessionRecord, sessionResume, todayStepState: () => todayStepState, todayStep };`;
  const names = ["window", "document", "innerHeight", "scrollBy", "localStorage", "sessionStorage", "navigator", "location", "matchMedia", "requestAnimationFrame", "Audio", "SpeechSynthesisUtterance", "confirm", "alert", "setTimeout", "clearTimeout", "PACK", "WORDS", "SENTENCES", "PASSAGES", "PATTERNS", "LESSONS", "CHARACTERS"];
  const args = [
    win, document, o.height || 844, () => {}, ls, memStore(), { userAgent: "Chrome" }, { protocol: "https:", search: "", href: "https://example.com/" },
    () => ({ matches: false }), fn => setTimeout(fn, 0), function() { return { play() { audioPlayed.push(this.src || "audio"); return Promise.resolve(); }, pause() {} }; }, win.SpeechSynthesisUtterance,
    () => true, () => {}, (f) => setTimeout(f, 0), clearTimeout,
    o.pack, o.words, o.sentences, o.passages, o.patterns, o.lessons, o.characters,
  ];
  const api = new Function(...names, fnBody)(...args);
  await new Promise(r => setImmediate(r));
  await new Promise(r => setImmediate(r));
  return { api, win, document, ls, spoken, spokenUtterances, audioPlayed, tabButtons };
}

(async function runUiChecks() {
  const WORDS_JS = loadPackConst(path.join(ZH_DIR, "words.js"), "WORDS");
  const SENTENCES_JS = loadPackConst(path.join(ZH_DIR, "sentences.js"), "SENTENCES");
  const PASSAGES_JS = loadPackConst(path.join(ZH_DIR, "sentences.js"), "PASSAGES");
  const PATTERNS_JS = loadPackConst(path.join(ZH_DIR, "sentences.js"), "PATTERNS");
  const LESSONS_JS = loadPackConst(path.join(ZH_DIR, "lessons.js"), "LESSONS");
  const CHARS_JS = loadPackConst(path.join(ZH_DIR, "characters.js"), "CHARACTERS");
  const PACK_ON = sfPack(true);
  const PACK_OFF = plainPack();
  const baseData = { words: WORDS_JS, sentences: SENTENCES_JS, passages: PASSAGES_JS, patterns: PATTERNS_JS, lessons: LESSONS_JS, characters: CHARS_JS };

  // 1. Flag-off control
  {
    const { api, document } = await bootApp(Object.assign({ pack: PACK_OFF }, baseData));
    check("UI flag-off: STORY_FIRST false & no data-storyfirst attribute",
      api.STORY_FIRST === false && document.documentElement.getAttribute("data-storyfirst") === undefined);
    const todayHtml = api.el("panel").innerHTML;
    check("UI flag-off: Today has no #sfHero and starts with Review",
      !todayHtml.includes('id="sfHero"') && /<div class="tst"><span>Review<\/span>/.test(todayHtml));
    api.clickTab("read");
    check("UI flag-off: Read has no #sfRec", !api.el("panel").innerHTML.includes('id="sfRec"'));
    api.startPassage(PASSAGES_JS[0]);
    check("UI flag-off: reader uses #gloss, not #wpop or .sf-bar",
      api.el("panel").innerHTML.includes('id="gloss"') && !api.el("panel").innerHTML.includes('id="wpop"') && !api.el("panel").innerHTML.includes("sf-bar"));
  }

  // 2. Day-1 fresh boot with storyFirst ON
  {
    const { api, document, ls } = await bootApp(Object.assign({ pack: PACK_ON }, baseData));
    check("UI flag-on: STORY_FIRST true & data-storyfirst='1'",
      api.STORY_FIRST === true && document.documentElement.getAttribute("data-storyfirst") === "1");
    check("UI flag-on: boot does NOT create prog.read.disp",
      !(api.prog().read && "disp" in api.prog().read));
    const todayHtml = api.el("panel").innerHTML;
    check("UI today (Day 1): #sfHero appears before onboarding hints, Story precedes New words, button says Start",
      todayHtml.includes('id="sfHero"') && todayHtml.includes('id="sfReadNow"')
      && todayHtml.indexOf('id="sfHero"') < todayHtml.indexOf('id="hintPlace"')
      && todayHtml.indexOf('id="sfHero"') < todayHtml.indexOf('id="hintSounds"')
      && todayHtml.indexOf("<span>Story</span>") > -1
      && todayHtml.indexOf("<span>Story</span>") < todayHtml.indexOf("<span>New words</span>")
      && todayHtml.indexOf("<span>New words</span>") < todayHtml.indexOf("<span>Review</span>")
      && api.el("go").textContent === "Start"
      && /<ruby>/.test(todayHtml),
      JSON.stringify({ go: api.el("go") && api.el("go").textContent, heroIdx: todayHtml.indexOf('id="sfHero"'), hintPlaceIdx: todayHtml.indexOf('id="hintPlace"'), storyIdx: todayHtml.indexOf("<span>Story</span>"), ruby: /<ruby>/.test(todayHtml) }));
    // Click Start on Day 1 -> opens Story Reader immediately as Step 0 (NOT vocabTeach!)
    api.el("go").click();
    check("UI today (Day 1): clicking Start opens Story Reader immediately on Step 0",
      api.tab() === "today" && !!api.RD() && api.RD().today === true && api.RD().sfWarmup === true
      && !!api.el("wpop") && !!api.el("sfPlay") && api.el("panel").innerHTML.includes("sf-tip")
      && api.todayStepState().at === 0);
    // Tap a word during Step 0 warmup, complete questions -> Step 1 opens vocabTeach for that story
    const pbox0 = api.el("pbox");
    const firstWordEl = pbox0.querySelector(".pw");
    if (firstWordEl) pbox0._listeners.click.forEach(f => f({ target: firstWordEl }));
    api.el("rdone").click();
    const qs0 = api.RD().p.questions.length;
    for (let i = 0; i < qs0; i++) {
      const o0 = api.el("o");
      o0.children[0].click();
      api.el("nx").click();
    }
    check("UI today (Day 1): Step 0 warmup results do not bloat Session 1 with unlearned taps",
      !api.el("weak"));
    api.el("rcont").click();
    check("UI today (Day 1): after Step 0 Story, Step 1 opens New words from that story",
      api.RD() === null && api.todayStepState().at === 1 && !!api.el("dr")
      && api.el("panel").innerHTML.includes("From ")
      && api.el("tl").children.filter(c => c.classList.contains("rowset")).length === core.storyFirstConfig(PACK_ON).learnSize,
      JSON.stringify({ at: api.todayStepState() && api.todayStepState().at, hasDr: !!api.el("dr"), rows: api.el("tl") && api.el("tl").children.filter(c => c.classList.contains("rowset")).length }));
    // Reset to Today via fresh boot to test #sfReadNow & Read library cleanly
    const fresh2 = await bootApp(Object.assign({ pack: PACK_ON }, baseData));
    fresh2.api.el("sfReadNow").click();
    check("UI today: #sfReadNow jumps to Read tab passage reader",
      fresh2.api.tab() === "read" && !!fresh2.api.RD() && !!fresh2.api.el("wpop") && !!fresh2.api.el("sfPlay"));
    // Check Read library default filter on Day 1 (HSK 1, fewest-newCount story first)
    fresh2.api.clickTab("read");
    const readHtml = fresh2.api.el("panel").innerHTML;
    const firstPid = (fresh2.api.el("panel").querySelector(".sf-row") || {}).dataset;
    const hsk1Top = core.storyCatalog(PASSAGES_JS, WORDS_JS, PACK_ON, fresh(PACK_ON), CHARS_JS)
      .items.filter(it => it.p.lv === "1")
      .sort((a, b) => a.fam.newCount - b.fam.newCount || b.fam.pct - a.fam.pct || a.fam.total - b.fam.total)[0];
    check("UI read (Day 1): shows #sfRec, defaults to HSK 1 with fewest-newCount story first",
      readHtml.includes('id="sfRec"')
      && /data-sff="1"[^>]*aria-selected="true"/.test(readHtml)
      && firstPid && hsk1Top && firstPid.pid === hsk1Top.p.id,
      { got: firstPid && firstPid.pid, want: hsk1Top && hsk1Top.p.id });
    check("UI read (Day 1): localStorage untouched by browsing", fresh2.ls.getItem(core.storageKey(PACK_ON)) === null);
  }

  // 3. Owner progress: Today, Read (HSK 4 open!), Reader controls, Floating Popover (#wpop), Session Resume
  if (fs.existsSync(OWNER_PATH)) {
    const rawOwner = fs.readFileSync(OWNER_PATH, "utf8");
    const ls = memStore();
    ls.setItem(core.storageKey(PACK_ON), rawOwner);
    const { api, win, document, spoken, audioPlayed } = await bootApp(Object.assign({ pack: PACK_ON, ls, width: 1200, height: 800 }, baseData));
    check("UI owner: boot does NOT mutate owner progress",
      JSON.stringify(api.prog()) === JSON.stringify(JSON.parse(rawOwner)));
    // Owner Today: Story/Listen comes before Characters, and clicking Start opens the story first
    {
      const lsOwnerStart = memStore();
      lsOwnerStart.setItem(core.storageKey(PACK_ON), rawOwner);
      const os = await bootApp(Object.assign({ pack: PACK_ON, ls: lsOwnerStart, width: 390, height: 844 }, baseData));
      const h = os.api.el("panel").innerHTML;
      const storyIdx = Math.min(...[h.indexOf("<span>Story</span>"), h.indexOf("<span>Listen</span>")].filter(i => i >= 0));
      const charIdx = h.indexOf("<span>Characters</span>");
      check("UI owner today: Story/Listen precedes Characters and Start opens story immediately",
        storyIdx >= 0 && charIdx > storyIdx
        && os.api.el("go").textContent === "Start");
      os.api.el("go").click();
      check("UI owner today: clicking Start enters passage Step 0 (not Characters)",
        !!os.api.RD() && os.api.RD().today === true && os.api.todayStepState().at === 0);
    }
    // Read tab: HSK 4 is open & clickable
    api.clickTab("read");
    const hsk4Btn = api.el("panel").querySelector('[data-sff="4"]');
    check("UI owner read: #sfRec present and HSK 4 filter pill present", !!api.el("sfRec") && !!hsk4Btn);
    hsk4Btn.click();
    const hsk4Rows = api.el("panel").querySelectorAll(".sf-row");
    check("UI owner read: HSK 4 shows clickable stories with no lock message",
      hsk4Rows.length > 0 && !api.el("panel").innerHTML.includes("open at"));

    // Open a passage containing both known and unknown words
    const targetP = PASSAGES_JS.find(p => {
      const ids = [...new Set(p.sentences.flatMap(s => s.words || []))];
      const hasK = ids.some(id => core.wordKnown(api.prog().w[id], WORDS_JS.find(w => w.id === id), PACK_ON));
      const hasU = ids.some(id => !api.prog().w[id]);
      return hasK && hasU;
    }) || PASSAGES_JS[0];
    api.startPassage(targetP);
    const pbox = api.el("pbox");
    check("UI reader: toolbar has #sfPlay, #sfDisp=Auto, #sfTr aria-pressed=false",
      !!api.el("sfPlay") && api.el("sfDisp").textContent === "Auto" && api.el("sfTr").getAttribute("aria-pressed") === "false");
    check("UI reader: known word gets w-known and unknown word gets w-new",
      !!pbox.querySelector(".pw.w-known") && !!pbox.querySelector(".pw.w-new"));

    // #sfDisp cycles Auto -> Pinyin -> Hanzi -> Auto, lazily writing prog.read.disp
    api.el("sfDisp").click();
    check("UI reader: #sfDisp Auto -> Pinyin saves prog.read.disp='pinyin'",
      api.el("sfDisp").textContent === "Pinyin" && pbox.classList.contains("sf-disp-pinyin") && api.prog().read.disp === "pinyin");
    api.el("sfDisp").click();
    check("UI reader: #sfDisp Pinyin -> Hanzi saves prog.read.disp='hanzi'",
      api.el("sfDisp").textContent === "Hanzi" && pbox.classList.contains("sf-disp-hanzi") && api.prog().read.disp === "hanzi");
    api.el("sfDisp").click();
    check("UI reader: #sfDisp Hanzi -> Auto",
      api.el("sfDisp").textContent === "Auto" && pbox.classList.contains("sf-disp-auto") && api.prog().read.disp === "auto");

    // #sfTr toggles all translations; single-sentence peek works when global is off
    const psen0 = pbox.querySelector('[data-psen="0"]');
    const trBtn0 = pbox.querySelector('[data-tr="0"]');
    check("UI reader: sentence translation hidden initially", psen0 && psen0.hidden === true);
    pbox._listeners.click.forEach(f => f({ target: trBtn0 }));
    check("UI reader: single-sentence translate peek shows only sentence 0",
      psen0.hidden === false && trBtn0.getAttribute("aria-pressed") === "true");
    pbox._listeners.click.forEach(f => f({ target: trBtn0 }));
    api.el("sfTr").click();
    check("UI reader: #sfTr shows all translations",
      api.el("sfTr").getAttribute("aria-pressed") === "true" && pbox.querySelectorAll("[data-psen]").every(e => !e.hidden));

    // #sfPlay starts and stops continuous playback
    const beforeSpoke = spoken.length + audioPlayed.length;
    api.el("sfPlay").click();
    check("UI reader: #sfPlay starts playback and shows Stop",
      api.el("sfPlay").textContent === "Stop" && (spoken.length + audioPlayed.length) > beforeSpoke);
    api.el("sfPlay").click();
    check("UI reader: #sfPlay stops playback cleanly", api.el("sfPlay").textContent === "Play");

    // Floating word popover #wpop on an unknown word
    const unkEl = pbox.querySelector(".pw.w-new");
    const unkId = unkEl.dataset.pw;
    const unkWord = WORDS_JS.find(w => w.id === unkId);
    pbox._listeners.click.forEach(f => f({ target: unkEl }));
    const pop = api.el("wpop");
    check("UI popover: opens with Hanzi, pinyin, #wpopSay, #wpopRev, #wpopKnow, desktop top/left",
      pop.hidden === false
      && pop.innerHTML.includes(unkWord.w)
      && !!api.el("wpopSay") && !!api.el("wpopRev") && !!api.el("wpopKnow")
      && pop.style.top !== "" && pop.style.left !== "");

    // Mobile positioning clears inline top/left
    win.innerWidth = 390; win.innerHeight = 844;
    pbox._listeners.click.forEach(f => f({ target: unkEl }));
    check("UI popover: mobile clears inline top/left for bottom sheet",
      pop.style.top === "" && pop.style.left === "");

    // + Review toggles prog.crit and RD.saved
    api.el("wpopRev").click();
    check("UI popover: #wpopRev adds to prog.crit & RD.saved and marks w-crit",
      core.critHas(api.prog(), unkId) && api.RD().saved.has(unkId) && api.el("wpopRev").textContent.includes("In review")
      && unkEl.classList.contains("w-crit"));
    api.el("wpopRev").click();
    check("UI popover: #wpopRev toggles off cleanly",
      !core.critHas(api.prog(), unkId) && !api.RD().saved.has(unkId));
    // Re-add to verify sessionRecord/sessionResume preserves saved
    api.el("wpopRev").click();
    const srec = api.sessionRecord();
    check("UI session: sessionRecord serializes RD.saved",
      srec && srec.rd && Array.isArray(srec.rd.saved) && srec.rd.saved.includes(unkId));

    // I know it marks word known without spoofing chars.c, removes from tapped & saved, flips w-known
    const hadCharBefore = !!(api.prog().chars && api.prog().chars.c && api.prog().chars.c[UNITS.find(u => (u.words || []).includes(unkId))?.id]);
    api.el("wpopKnow").click();
    const uUnk = UNITS.find(u => (u.words || []).includes(unkId));
    const hasCharAfter = !!(api.prog().chars && api.prog().chars.c && uUnk && api.prog().chars.c[uUnk.id]);
    check("UI popover: #wpopKnow marks known, removes from tapped/saved, flips w-known, no char spoof",
      core.wordKnown(api.prog().w[unkId], unkWord, PACK_ON) === true
      && !api.RD().tapped.includes(unkId)
      && !api.RD().saved.has(unkId)
      && unkEl.classList.contains("w-known")
      && api.el("wpopKnow").hidden === true
      && hadCharBefore === hasCharAfter);

    // Escape closes #wpop
    (document._listeners.keydown || []).forEach(f => f({ key: "Escape", target: null, preventDefault() {} }));
    check("UI popover: Escape closes #wpop", pop.hidden === true);

    // Reopen then click outside closes #wpop
    pbox._listeners.click.forEach(f => f({ target: unkEl }));
    check("UI popover: reopened before outside click", pop.hidden === false);
    const outsideEl = { closest: () => null };
    (document._listeners.pointerdown || []).forEach(f => f({ target: outsideEl }));
    check("UI popover: outside pointerdown closes #wpop", pop.hidden === true);

    // Verify owner-progress.json on disk is untouched
    check("UI owner: .cache/owner-progress.json untouched on disk",
      fs.readFileSync(OWNER_PATH, "utf8") === rawOwner);
  }

  // 4. Multi-language labels & non-ruby/RTL packs (ja, ko, fa)
  {
    const jaPack = sfPack(true, Object.assign({}, PACK_ON, { langTag: "ja", tts: "ja-JP" }));
    const jaBoot = await bootApp(Object.assign({ pack: jaPack }, baseData));
    jaBoot.api.startPassage(PASSAGES_JS[0]);
    jaBoot.api.el("sfDisp").click();
    check("UI ja: #sfDisp cycles Auto -> Furigana -> Kanji",
      jaBoot.api.el("sfDisp").textContent === "Furigana" && (jaBoot.api.el("sfDisp").click(), jaBoot.api.el("sfDisp").textContent === "Kanji"));

    const noRubyPassages = PASSAGES_JS.slice(0, 2).map(p => ({
      id: p.id, lv: p.lv, title: p.title, titleEn: "Test", text: p.text,
      sentences: p.sentences.map(s => ({ t: s.t, en: s.en, words: s.words, spans: s.spans })),
      questions: p.questions.map(q => ({ type: q.type, q: q.q, en: q.en, options: q.options, answer: q.answer, sentence: q.sentence })),
    }));
    const faPack = sfPack(true, Object.assign({}, PACK_ON, { langTag: "fa", tts: "fa-IR", rtl: true }));
    const faBoot = await bootApp(Object.assign({ pack: faPack }, baseData, { passages: noRubyPassages }));
    faBoot.api.startPassage(noRubyPassages[0]);
    check("UI non-ruby/RTL (fa/ko): #sfDisp omitted when passage has no ruby, RTL attr set",
      faBoot.api.el("sfDisp") === null && faBoot.document.documentElement.getAttribute("data-tlrtl") === ""
      && !faBoot.api.el("pbox").innerHTML.includes("hasruby"));

    // 5. UI localization + RTL UI (pack.ui: ar RTL UI + en LTR target, bn LTR UI + en LTR target)
    const arUiPack = sfPack(true, Object.assign({}, PACK_ON, {
      key: "en_ar_test", langTag: "en", tts: "en-GB", rtl: false,
      ui: {
        lang: "ar", rtl: true,
        strings: {
          navToday: "اليوم", startBtn: "ابدأ", stepStory: "قصة", stepNewWords: "كلمات جديدة",
          stepRead: "اقرأ", trBtn: "عربي",
        },
      },
    }));
    const arBoot = await bootApp(Object.assign({ pack: arUiPack }, baseData, { passages: noRubyPassages }));
    check("UI i18n (ar RTL): sets dir=rtl, lang=ar, data-uirtl, renders Arabic nav & button",
      arBoot.document.documentElement.getAttribute("data-uirtl") === ""
      && arBoot.document.documentElement.getAttribute("dir") === "rtl"
      && arBoot.document.documentElement.getAttribute("lang") === "ar"
      && arBoot.api.el("go").textContent === "ابدأ"
      && arBoot.api.el("panel").innerHTML.includes("اقرأ"));
    arBoot.api.startPassage(noRubyPassages[0]);
    const arPtxt = arBoot.api.el("pbox").querySelector(".ptxt");
    check("UI i18n (ar RTL): English target passage carries dir=\"ltr\" and trBtn uses Arabic label",
      arPtxt && arPtxt.getAttribute("dir") === "ltr"
      && arBoot.api.el("sfTr").textContent === "عربي",
      JSON.stringify({ dir: arPtxt && arPtxt.getAttribute("dir"), sfTr: arBoot.api.el("sfTr") && arBoot.api.el("sfTr").textContent }));

    const bnUiPack = sfPack(true, Object.assign({}, PACK_ON, {
      key: "en_bn_test", langTag: "en", tts: "en-US", rtl: false,
      ui: { lang: "bn", rtl: false, strings: { navToday: "আজ", startBtn: "শুরু", trBtn: "বাংলা" } },
    }));
    const bnBoot = await bootApp(Object.assign({ pack: bnUiPack, voices: [{ lang: "en-US", name: "US" }, { lang: "en-GB", name: "Daniel" }] }, baseData, { passages: noRubyPassages }));
    check("UI i18n (bn LTR): sets lang=bn without data-uirtl and renders Bengali button",
      bnBoot.document.documentElement.getAttribute("data-uirtl") === undefined
      && bnBoot.document.documentElement.getAttribute("lang") === "bn"
      && bnBoot.api.el("go").textContent === "শুরু");
    bnBoot.api.startPassage(noRubyPassages[0]);
    bnBoot.api.el("sfPlay").click();
    check("English TTS always uses en-GB even if pack.tts is en-US",
      bnBoot.spokenUtterances.length > 0 && bnBoot.spokenUtterances[0].lang === "en-GB"
      && bnBoot.spokenUtterances[0].voice && bnBoot.spokenUtterances[0].voice.lang === "en-GB",
      JSON.stringify(bnBoot.spokenUtterances[0]));
    check("core pickVoice prefers en-GB subtag over en-US",
      core.pickVoice([{ lang: "en-US" }, { lang: "en-GB-x-gba-local" }], "en-GB").lang === "en-GB-x-gba-local");

    const gs = core.glossSenses("سعيد؛ مسرور");
    check("core glossSenses splits Arabic semicolon (؛)",
      gs.first === "سعيد" && gs.rest.length === 1 && gs.rest[0] === "مسرور");

    check("core firstTwoWords preserves non-Latin scripts (Bengali, Arabic)",
      core.firstTwoWords("সে; তিনি") === "সে তিনি" && core.firstTwoWords("يتحدث; يتكلم") === "يتحدث يتكلم");
    check("core glossKey preserves Bengali vowel signs while folding Latin accents",
      core.glossKey("সে") !== core.glossKey("স")
      && core.glossKey("তার") !== core.glossKey("তর")
      && core.checkGlossTyped("সে", "সে (পুরুষ); তিনি (পুরুষ)", {})
      && !core.checkGlossTyped("স", "সে (পুরুষ); তিনি (পুরুষ)", {})
      && core.checkGlossTyped("cafe", "café", {}));
    const gById = {
      w1: { id: "w1", w: "he", en: "সে (পুরুষ)", syn: ["w2"], gapSyn: ["w2"] },
      w2: { id: "w2", w: "she", en: "সে (নারী)", syn: ["w1"], gapSyn: ["w1"] },
      w3: { id: "w3", w: "talk", en: "কথা বলা", syn: ["w4"], typedSyn: ["w4"] },
      w4: { id: "w4", w: "speak", en: "কথা বলা", syn: ["w3"], typedSyn: ["w3"] },
    };
    check("core gapSynHit accepts both typedSyn and gapSyn partners",
      core.gapSynHit(gById.w1, gById, s => s.w === "she") === gById.w2
      && core.gapSynHit(gById.w3, gById, s => s.w === "speak") === gById.w4
      && core.typedSynHit(gById.w1, gById, s => s.w === "she") === null);

    // 6. Story-first progress credit & Progress tab visibility before legacy 70% READ_UNLOCK
    const sfGoalPack = sfPack(true, Object.assign({}, PACK_ON, {
      progressMap: { goals: [{ label: "Goal 1", upTo: "1" }] },
    }));
    const sfProgRead = core.defaultProg(sfGoalPack);
    const l1P = baseData.passages.find(p => String(p.lv) === "1");
    sfProgRead.read = { done: { [l1P.id]: { sc: 2, n: 2, d: "2026-12-30", x: 1 } } };
    const sfPosRead = core.goalPosition(sfProgRead, sfGoalPack, sfGoalPack.progressMap.goals[0], baseData.words, baseData.characters, baseData.passages);
    const sfProgListen = JSON.parse(JSON.stringify(sfProgRead));
    sfProgListen.read.done[l1P.id].l = 1;
    const sfPosListen = core.goalPosition(sfProgListen, sfGoalPack, sfGoalPack.progressMap.goals[0], baseData.words, baseData.characters, baseData.passages);
    check("storyFirst goalPosition awards 0.5 passage credit on reading pass and 1.0 on listening pass",
      sfPosRead > 0 && Math.abs(sfPosListen - sfPosRead * 2) < 1e-9,
      `read=${sfPosRead} listen=${sfPosListen}`);

    const sfProgLs = memStore();
    sfProgLs.setItem(core.storageKey(sfGoalPack), JSON.stringify(sfProgRead));
    const sfProgBoot = await bootApp(Object.assign({ pack: sfGoalPack, ls: sfProgLs }, baseData));
    sfProgBoot.api.clickTab("progress");
    const pvHtml = sfProgBoot.api.el("panel").innerHTML;
    check("storyFirst Progress tab shows reading count and mastered count from Session 1 (before 70% READ_UNLOCK)",
      pvHtml.includes("reading 1 of ") && pvHtml.includes("mastered"),
      pvHtml.slice(0, 400));

    // 7. Adaptive pacing: rolling window, learnSize 3..12, charSize scaling, demand-sized drills, notePair fast-track & soft decay
    {
      const apPack = sfPack({ learnSize: 4, charSize: 5, readReady: 0.85, tapCap: 3 }, PACK_ON);
      const pFresh = core.defaultProg(apPack);
      const paceFresh = core.adaptivePace(pFresh, apPack, baseData.words, baseData.characters, false);
      check("adaptivePace: fresh prog keeps base learnSize=4, charSize=5, and shrinks early drills",
        paceFresh.learnSize === 4 && paceFresh.charSize === 5
        && paceFresh.review === 6 && paceFresh.listen === 4 && paceFresh.recall === 4 && paceFresh.sentences === 5,
        JSON.stringify(paceFresh));

      // Rolling window caps at ADAPTIVE_WINDOW (30)
      const pWin = core.defaultProg(apPack);
      for (let i = 0; i < 40; i++) core.noteAdaptive(pWin, apPack, i >= 10);
      check("noteAdaptive: caps rolling window at 30 and computes exact accuracy",
        pWin.ap.length === 30 && core.adaptiveStats(pWin).acc === 1);

      // High accuracy (>=92%, n>=24) ramps to learnSize=12 and scales charSize up to 10 (and lagCharSet reflects it past ramp)
      const pFast = core.defaultProg(apPack);
      pFast.ap = Array(26).fill(1);
      const paceFast = core.adaptivePace(pFast, apPack, baseData.words, baseData.characters, true);
      baseData.words.slice(0, 40).forEach(w => { pFast.w[w.id] = { r: 2, w: 0, s: 2 }; });
      pFast.chars = { v: 1, c: {} };
      baseData.characters.slice(0, 16).forEach(u => { pFast.chars.c[u.id] = { r: 3, w: 0, s: 3 }; });
      const csFast = core.lagCharSet(apPack, baseData.words, baseData.characters, pFast);
      check("adaptivePace: >=92% acc (n>=24) ramps learnSize to 12 and scales charSize/lagCharSet to 10",
        paceFast.learnSize === 12 && paceFast.charSize === 10 && csFast && csFast.units.length === 10,
        JSON.stringify({ paceFast, csLen: csFast && csFast.units.length }));
      pFast.w = {}; delete pFast.chars;

      // Backlog brake pulls fast learner down when pending misses accumulate across sessions
      const pBrake = JSON.parse(JSON.stringify(pFast));
      pBrake.sn = 5;
      pBrake.day = { d: "2026-12-30", n: 1, a: {} };
      for (let i = 0; i < 16; i++) pBrake.day.a["w:w" + i] = { mk: ["recall"], ms: 5 };
      const paceBrake16 = core.adaptivePace(pBrake, apPack, baseData.words, baseData.characters, false);
      for (let i = 16; i < 22; i++) pBrake.day.a["w:w" + i] = { mk: ["recall"], ms: 5 };
      const paceBrake22 = core.adaptivePace(pBrake, apPack, baseData.words, baseData.characters, false);
      check("adaptivePace: backlog brake caps learnSize at 4 (16+ pending) and 3 (22+ pending)",
        paceBrake16.learnSize === 4 && paceBrake22.learnSize === 3,
        JSON.stringify({ b16: paceBrake16.learnSize, b22: paceBrake22.learnSize }));

      // Low accuracy (<65%) drops learnSize to floor 3 and charSize to 4
      const pSlow = core.defaultProg(apPack);
      pSlow.ap = Array(20).fill(0).map((_, i) => (i < 11 ? 1 : 0)); // 55%
      const paceSlow = core.adaptivePace(pSlow, apPack, baseData.words, baseData.characters, false);
      check("adaptivePace: <65% acc drops learnSize to 3 and scales charSize down",
        paceSlow.learnSize === 3 && paceSlow.charSize === 4,
        JSON.stringify(paceSlow));

      // Demand-sized drills expand with due pool when cruising at learnSize=12
      const pDue = JSON.parse(JSON.stringify(pFast));
      baseData.words.slice(0, 20).forEach(w => { pDue.w[w.id] = { r: 1, w: 0, s: 1, p: { wm: [1, 1], sm: [1, 1] } }; });
      const paceDue = core.adaptivePace(pDue, apPack, baseData.words, baseData.characters, false);
      check("adaptivePace: expands drills proportionally when 20 words are due at learnSize=12",
        paceDue.review === 14 && paceDue.listen === 10 && paceDue.recall === 12 && paceDue.sentences === 6,
        JSON.stringify(paceDue));

      // notePair adaptive mode: fast-track clean production (1 -> 3), choice still capped at 2, soft miss decay, same-session retry ignored
      const recA = { r: 0, w: 0, s: 0 };
      core.notePair(recA, "wm", true, true, 1, 0, undefined, core.FT_CORE, true); // s: 0 -> 1
      const s1 = recA.p.wm[0];
      core.notePair(recA, "wm", true, true, 2, 1, undefined, core.FT_CORE, true); // s: 1 -> 3 (fast-track)
      const s2 = recA.p.wm[0];
      core.notePair(recA, "wm", true, true, 3, 3, undefined, core.FT_CORE, true); // s: 3 -> 4 (refresh)
      core.notePair(recA, "wm", false, true, 4, 4, undefined, core.FT_CORE, true); // miss from 4 -> 2 (below PAIR_KNOWN)
      const sMissKnown = recA.p.wm[0];
      core.notePair(recA, "wm", false, true, 4, 2, undefined, core.FT_CORE, true); // same-session retry miss -> stays 2
      const sRetryMiss = recA.p.wm[0];
      core.notePair(recA, "wm", true, true, 4, 2, undefined, core.FT_CORE, true); // same-session retry right -> stays 2
      const sRetryRight = recA.p.wm[0];
      core.notePair(recA, "wm", false, false, 5, 2, undefined, core.FT_CORE, true); // miss from 2 -> 1
      const sMiss2 = recA.p.wm[0];
      core.notePair(recA, "wm", true, false, 6, 1, undefined, core.FT_CORE, true); // choice from 1 -> 2 (no fast-track on choice!)
      const sChoice = recA.p.wm[0];
      const recLegacy = { r: 1, w: 0, s: 1, p: { wm: [1, 1] } };
      core.notePair(recLegacy, "wm", true, true, 2, 1, undefined, core.FT_CORE, false);
      check("notePair adaptive: 0->1, prod 1->3, choice 1->2, miss 4->2->1, retry no-op, legacy unchanged",
        s1 === 1 && s2 === 3 && sMissKnown === 2 && sRetryMiss === 2 && sRetryRight === 2
        && sMiss2 === 1 && sChoice === 2 && recLegacy.p.wm[0] === 2,
        JSON.stringify({ s1, s2, sMissKnown, sRetryMiss, sRetryRight, sMiss2, sChoice, legacy: recLegacy.p.wm[0] }));

      // storyLearnPlan uses adaptive learnSize (12 for fast learner, 3 for slow learner)
      const planFast = core.storyLearnPlan(baseData.passages, baseData.words, apPack, pFast, baseData.characters);
      const planSlow = core.storyLearnPlan(baseData.passages, baseData.words, apPack, pSlow, baseData.characters);
      check("storyLearnPlan: picks 12 words for fast learner and 3 words for struggling learner",
        planFast && planFast.words.length === 12 && planSlow && planSlow.words.length === 3,
        JSON.stringify({ fast: planFast && planFast.words.length, slow: planSlow && planSlow.words.length }));
    }
  }

  console.log(`\n${passes} passed, ${fails} failed`);
  process.exit(fails ? 1 : 0);
})();
