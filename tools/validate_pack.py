#!/usr/bin/env python3
"""Validate a vocab-engine pack directory against docs/PACK_SCHEMA.md.

Checks schema (required fields, types), referential integrity (sentence.words ids
exist, every lv is a pack level, functionWords exist, placement levels exist,
typing.strictFromLevel exists), placement feasibility, lesson shape, optional
passages.json (ids, levels, word ids, question shape and sentence indices), optional
script.json (script primer units and notes, with pack.script), optional patterns.json
(grammar patterns, with pack.patterns), and that
the generated .js consts are in sync with the .json sources.

Usage: python3 tools/validate_pack.py packs/zh [--dump-strata]
  --dump-strata  print the placement buckets as JSON (parity test with core.js)
Exit 0 = valid (warnings allowed), 1 = errors.
"""
import json
import os
import re
import subprocess
import sys

from pack_collapsed import stale_collapsed  # noqa: E402  (tools/, beside this file)

HERE = os.path.dirname(os.path.abspath(__file__))


class Report:
    def __init__(self):
        self.errors, self.warnings = [], []

    def err(self, msg):
        self.errors.append(msg)

    def warn(self, msg):
        self.warnings.append(msg)


def is_str(x):
    return isinstance(x, str) and x.strip() != ""


def is_bool(x):
    return isinstance(x, bool)


def is_num(x):
    return isinstance(x, (int, float)) and not isinstance(x, bool)


def load(packdir, stem, rep, required=True):
    path = os.path.join(packdir, stem + ".json")
    if not os.path.exists(path):
        if required:
            rep.err(f"{stem}.json missing")
        return None
    try:
        with open(path, encoding="utf-8") as f:
            return json.load(f)
    except ValueError as e:
        rep.err(f"{stem}.json is not valid JSON: {e}")
        return None


# engine/core.js LEVEL_GATE: the share of a level that must be known before the next one opens (pack.levelGate until the flag collapse)
LEVEL_GATE = 0.7


def check_collapsed(pack, rep):
    """A collapsed flag (tools/pack_collapsed.py) left in a pack: the engine ignores it, so the pack is an error. Every
    live pack was rebuilt without them (round d2876d8); packbuilder enrich drops them from a pack being generated."""
    stale = stale_collapsed(pack)
    if stale:
        rep.err("pack.json keys the engine no longer reads (default behaviour since the flag collapse; enrich drops them): " + ", ".join(stale))


def check_pack(pack, rep):
    if not isinstance(pack, dict):
        rep.err("pack.json must be an object")
        return set(), None
    if not (is_str(pack.get("key")) and re.fullmatch(r"[a-z0-9_-]+", pack["key"])):
        rep.err("pack.key must be a lowercase slug [a-z0-9_-]+")
    for f in ("name", "tts"):
        if not is_str(pack.get(f)):
            rep.err(f"pack.{f} must be a non-empty string")
    if "ttsRate" in pack and not (is_num(pack["ttsRate"]) and 0.1 <= pack["ttsRate"] <= 3):
        rep.err("pack.ttsRate must be a number in 0.1..3")
    levels = pack.get("levels")
    ids = []
    if not isinstance(levels, list) or not levels:
        rep.err("pack.levels must be a non-empty list")
    else:
        for i, lv in enumerate(levels):
            if not isinstance(lv, dict) or not isinstance(lv.get("id"), str) or not lv["id"] or not is_str(lv.get("label")):
                rep.err(f"pack.levels[{i}] must be {{id: non-empty string, label: string}}")
                continue
            ids.append(lv["id"])
        if len(set(ids)) != len(ids):
            rep.err("pack.levels ids must be unique")
    idset = set(ids)
    if "setSize" in pack and not (isinstance(pack["setSize"], int) and not is_bool(pack["setSize"]) and pack["setSize"] > 0):
        rep.err("pack.setSize must be a positive integer (default 10)")
    pl = pack.get("placement")
    if not isinstance(pl, list) or not pl:
        rep.err("pack.placement must be a non-empty list of [levelId, bucketCount]")
    else:
        seen = []
        for i, b in enumerate(pl):
            if not (isinstance(b, list) and len(b) == 2 and b[0] in idset and isinstance(b[1], int) and b[1] > 0):
                rep.err(f"pack.placement[{i}] must be [existing level id, positive int], got {b!r}")
            else:
                seen.append(ids.index(b[0]))
        if seen != sorted(seen) or len(set(seen)) != len(seen):
            rep.err("pack.placement levels must be distinct and in pack.levels order")
    if not isinstance(pack.get("functionWords", []), list):
        rep.err("pack.functionWords must be a list of word ids")
    if "clitics" in pack:
        cl = pack["clitics"]
        if not (isinstance(cl, list) and all(isinstance(c, str) and c for c in cl)):
            rep.err("pack.clitics must be a list of non-empty strings (default: none)")
    if "typing" not in pack:
        rep.warn("pack.typing absent: typed items are off (same as typing: null)")
    ty = pack.get("typing", None)
    if ty is not None and ty != "pron":
        if not isinstance(ty, dict):
            rep.err('pack.typing must be an object, "pron" or null')
        else:
            if not is_bool(ty.get("caseSensitive", False)):
                rep.err("pack.typing.caseSensitive must be a boolean")
            if ty.get("accents", "lenient") not in ("lenient", "strict"):
                rep.err('pack.typing.accents must be "lenient" or "strict"')
            sfl = ty.get("strictFromLevel", None)
            if sfl is not None and sfl not in idset:
                rep.err(f"pack.typing.strictFromLevel {sfl!r} is not a pack level id")
    for f in ("showPron", "hasLessons"):
        if not is_bool(pack.get(f)):
            rep.err(f"pack.{f} must be a boolean")
    if "soundsHint" in pack and not (isinstance(pack["soundsHint"], str) and pack["soundsHint"]):
        rep.err("pack.soundsHint must be a non-empty string")
    if "placementItems" in pack:
        pi = pack["placementItems"]
        if not (isinstance(pi, int) and not is_bool(pi) and pi > 0):
            rep.err("pack.placementItems must be a positive integer, the items per placement probe (default 4)")
    if "spaced" in pack and not is_bool(pack["spaced"]):
        rep.err("pack.spaced must be a boolean")
    if "compounds" in pack and not (isinstance(pack["compounds"], list) and all(is_str(c) for c in pack["compounds"])):
        rep.err("pack.compounds must be a list of non-empty strings")
    check_script_display(pack, rep)
    check_ui_pack(pack, rep)
    if "legacy" in pack:
        lg = pack["legacy"]
        if not (isinstance(lg, dict) and is_str(lg.get("key")) and is_str(lg.get("format"))):
            rep.err("pack.legacy must be {key: non-empty string, format: non-empty string}")
    char_levels = check_characters_pack(pack, ids, rep)
    check_pron_aids_pack(pack, rep)
    check_audio_pack(pack, rep)
    check_collapsed(pack, rep)
    pm = pack.get("progressMap")
    if "progressMap" in pack:
        if isinstance(pm, dict):
            lv_ids = [str(l.get("id")) for l in pack.get("levels", []) if isinstance(l, dict)]
            gs = pm.get("goals")
            if set(pm) - {"goals"}:
                rep.err("pack.progressMap object has only a goals list")
            if not isinstance(gs, list) or not gs:
                rep.err("pack.progressMap.goals must be a non-empty list")
            else:
                for i, g in enumerate(gs):
                    if not isinstance(g, dict) or set(g) != {"upTo", "label"}:
                        rep.err(f"pack.progressMap.goals[{i}] must be {{upTo, label}}")
                    elif str(g["upTo"]) not in lv_ids:
                        rep.err(f"pack.progressMap.goals[{i}].upTo is not a level id")
                    elif not isinstance(g["label"], str) or not g["label"].strip():
                        rep.err(f"pack.progressMap.goals[{i}].label must be a non-empty string")
        elif pm is True:
            rep.err("pack.progressMap: true is ignored since the flag collapse (no goals, no progress map); give {goals: [...]}")
        elif pm is not False:
            rep.err("pack.progressMap must be false or {goals: [...]}")
    # levelExam (docs/PACK_SCHEMA.md "levelExam"): level id -> "pinyin" | "characters".
    if "levelExam" in pack:
        le = pack["levelExam"]; ids = {str(l.get("id")) for l in pack.get("levels", []) if isinstance(l, dict)}
        if not isinstance(le, dict) or not all(isinstance(k, str) and k in ids and v in ("pinyin", "characters") for k, v in le.items()):
            rep.err("pack.levelExam must map level ids to \"pinyin\" or \"characters\"")
        elif "characters" not in pack:
            rep.err("pack.levelExam needs pack.characters (the unit's meaning pair)")
    # eta (docs/PACK_SCHEMA.md "eta"): calibrated ETA curves (legacy: constant slopes); null = no estimate for that goal / the gate.
    # Required since the flag collapse (the engine's zh-constant fallback for a pack without it is gone).
    if "eta" not in pack:
        rep.err("pack.eta is required (docs/PACK_SCHEMA.md \"eta\"; tests/eta_checks.js --calibrate writes the curves); {} gives no estimates")
    else:
        et = pack["eta"]
        pos = lambda v: is_num(v) and not isinstance(v, bool) and v > 0
        nonneg = lambda v: is_num(v) and not isinstance(v, bool) and v >= 0
        goals_n = len(pm["goals"]) if isinstance(pm, dict) and isinstance(pm.get("goals"), list) else None

        gate = LEVEL_GATE

        def curve_err(c, last_min=None, last_max=None):
            if not (isinstance(c, list) and len(c) >= 2 and all(isinstance(p, list) and len(p) == 2 and nonneg(p[0]) and nonneg(p[1]) for p in c)):
                return "a list of at least 2 [x, sessions] pairs of non-negative numbers"
            if any(b[0] <= a[0] for a, b in zip(c, c[1:])):
                return "x strictly increasing"
            if any(b[1] > a[1] for a, b in zip(c, c[1:])):
                return "sessions non-increasing (monotone)"
            if c[-1][1] != 0:
                return "a last point with 0 sessions"
            if last_min is not None and c[-1][0] < last_min - 1e-9:
                return f"a last point at x >= {last_min}"
            if last_max is not None and c[-1][0] > last_max:
                return f"a last point at x <= {last_max}"
            return None
        if not isinstance(et, dict) or set(et) - {"gain", "known", "curve", "knownCurve", "placed"}:
            rep.err("pack.eta must be {curve: [...], knownCurve: {...}, placed?: {...}} (legacy {gain: [...], known: k})")
        else:
            if "curve" in et and "gain" in et:
                rep.err("pack.eta has curve and gain: one shape only")
            if "curve" in et and not ("knownCurve" in et or "known" in et):
                rep.err("pack.eta.curve needs knownCurve (or known) for the gate estimate")
            if "placed" in et and "curve" not in et:
                rep.err("pack.eta.placed needs pack.eta.curve")
            if "gain" in et and not (isinstance(et["gain"], list) and et["gain"] and all(v is None or pos(v) for v in et["gain"])):
                rep.err("pack.eta.gain must be a non-empty list of positive numbers or null")
            elif "gain" in et and goals_n is not None and len(et["gain"]) != goals_n:
                rep.err(f"pack.eta.gain has {len(et['gain'])} entries, pack.progressMap has {goals_n} goals")
            if "known" in et and not (et["known"] is None or pos(et["known"])):
                rep.err("pack.eta.known must be a positive number or null")
            ids = {str(l.get("id")) for l in pack.get("levels", []) if isinstance(l, dict)}

            def per_goal(lst, where, **kw):
                if not (isinstance(lst, list) and lst):
                    rep.err(f"{where} must be a non-empty list, one curve (or null) per goal")
                    return
                if goals_n is not None and len(lst) != goals_n:
                    rep.err(f"{where} has {len(lst)} curves, pack.progressMap has {goals_n} goals")
                for i, c in enumerate(lst):
                    e = c is not None and curve_err(c, **kw)
                    if e:
                        rep.err(f"{where}[{i}] must be null or {e}")

            def known_map(kc, where):
                if kc is None:
                    return
                if not isinstance(kc, dict):
                    rep.err(f"{where} must be null or an object {{level id: curve or null}}")
                    return
                for lv, c in kc.items():
                    if ids and lv not in ids:
                        rep.err(f"{where} key {lv!r} is not a level id")
                    e = c is not None and curve_err(c, last_min=gate, last_max=1)
                    if e:
                        rep.err(f"{where}[{lv!r}] must be null or {e}")

            def curves_err(et, where):
                if "curve" in et:
                    per_goal(et["curve"], f"{where}.curve", last_min=0.9, last_max=1)
                if "knownCurve" in et:
                    known_map(et["knownCurve"], f"{where}.knownCurve")
            curves_err(et, "pack.eta")
            if "placed" in et:
                pl = et["placed"]
                if not isinstance(pl, dict) or not pl:
                    rep.err("pack.eta.placed must be {level id: {bySessions: [...], knownCurve: {...}}}")
                else:
                    for lv, ps in pl.items():
                        if ids and lv not in ids:
                            rep.err(f"pack.eta.placed key {lv!r} is not a level id")
                        if not isinstance(ps, dict) or set(ps) - {"bySessions", "knownCurve"}:
                            rep.err(f"pack.eta.placed[{lv!r}] must be {{bySessions: [...], knownCurve: {{...}}}}")
                            continue
                        if "bySessions" in ps:
                            per_goal(ps["bySessions"], f"pack.eta.placed[{lv!r}].bySessions")
                        if "knownCurve" in ps:
                            known_map(ps["knownCurve"], f"pack.eta.placed[{lv!r}].knownCurve")
    if "gapGender" in pack and pack["gapGender"] is not True:
        rep.err("pack.gapGender must be true when present")
    if "patterns" in pack and not is_bool(pack["patterns"]):
        rep.err("pack.patterns must be a boolean")
    if "patternCue" in pack and pack["patternCue"] != "after":
        rep.err('pack.patternCue must be "after" when present')
    elif pack.get("patternCue") == "after" and pack.get("patterns") is not True:
        rep.warn("pack.patternCue without pack.patterns: it has no effect")
    if "pronFirst" in pack:
        if not is_bool(pack["pronFirst"]):
            rep.err("pack.pronFirst must be a boolean")
        elif pack["pronFirst"] and "characters" not in pack:
            rep.warn("pack.pronFirst is true but pack.characters is absent: it has no effect")
    if "storyFirst" in pack:
        sf = pack["storyFirst"]
        if sf is True:
            pass
        elif isinstance(sf, dict):
            extra = set(sf) - {"learnSize", "charSize", "readReady", "tapCap"}
            if extra:
                rep.err(f"pack.storyFirst has unknown keys {sorted(extra)} (only learnSize, charSize, readReady, tapCap are allowed)")
            for k in ("learnSize", "charSize"):
                if k in sf and not (isinstance(sf[k], int) and not is_bool(sf[k]) and sf[k] > 0):
                    rep.err(f"pack.storyFirst.{k} must be a positive integer")
            if "readReady" in sf and not (is_num(sf["readReady"]) and 0 < sf["readReady"] <= 1):
                rep.err("pack.storyFirst.readReady must be a number in (0, 1]")
            if "tapCap" in sf and not (isinstance(sf["tapCap"], int) and not is_bool(sf["tapCap"]) and sf["tapCap"] >= 0):
                rep.err("pack.storyFirst.tapCap must be a non-negative integer")
        else:
            rep.err("pack.storyFirst must be true or an object {learnSize?, charSize?, readReady?, tapCap?}")
    return idset, char_levels


def check_audio_pack(pack, rep):
    """pack.audio (docs/AUDIO.md): {voice, version} declares shipped recordings."""
    if "audio" not in pack:
        return
    a = pack["audio"]
    if not isinstance(a, dict):
        rep.err("pack.audio must be an object {voice, version}")
        return
    if not is_str(a.get("voice")):
        rep.err("pack.audio.voice must be a non-empty string")
    v = a.get("version")
    if not (isinstance(v, int) and not isinstance(v, bool) and v >= 1):
        rep.err("pack.audio.version must be an integer >= 1")
    extra = set(a) - {"voice", "version"}
    if extra:
        rep.warn(f"pack.audio has unknown keys {sorted(extra)} (only voice, version are used)")


def check_audio_data(pack, words, sents, passages, script, rep, site_dir=None):
    """Cross-file audio notes: pack.audio with no clip anywhere, relative clips with no
    pack.audio (they play, but the no-voice notices still show), and relative clips whose file
    is missing. Relative URLs resolve against the built page, which sits beside pack/ in a
    language repo, so files are looked up under site_dir (packdir/..)."""
    urls = [x.get("audio") for x in (words or []) + (sents or []) if isinstance(x, dict)]
    for p in passages or []:
        if isinstance(p, dict) and isinstance(p.get("sentences"), list):
            urls += [s.get("audio") for s in p["sentences"] if isinstance(s, dict)]
    if isinstance(script, dict) and isinstance(script.get("units"), list):
        urls += [u.get("audio") for u in script["units"] if isinstance(u, dict)]
    urls = [u for u in urls if is_str(u)]
    declared = isinstance(pack, dict) and isinstance(pack.get("audio"), dict)
    if declared and not urls:
        rep.warn("pack.audio is set but no word, sentence or script unit has audio")
    rel = [u for u in urls if not re.match(r"^[a-z][a-z0-9+.-]*:", u, re.I) and not u.startswith("/")]
    if rel and not declared:
        rep.warn(f"{len(rel)} relative audio URLs but pack.audio is not set: the no-voice notices still show")
    if rel and site_dir is not None:
        gone = [u for u in rel if not os.path.isfile(os.path.join(site_dir, u.split("?")[0].split("#")[0]))]
        if gone:
            rep.warn(f"{len(gone)} relative audio URLs have no file beside the site page ({site_dir}), e.g. {gone[:3]}")


CHAR_KINDS = ("charRead", "charSound", "charPick", "charRecall")

# Pronunciation aids (docs/PACK_SCHEMA.md "Pronunciation aids"). pack.tones names the tone-
# mark system of the readings; the engine implements exactly one (Latin letters, tone marks
# on the vowel, its syllable inventory), so only that literal is accepted.
TONE_SYSTEMS = ("pinyin",)


def check_pron_aids_pack(pack, rep):
    """pack.tones, pack.soundsReference, pack.optsOneScript (pack.typing "pron" is checked with typing)."""
    if "tones" in pack and pack["tones"] not in TONE_SYSTEMS:
        rep.err(f"pack.tones must be one of {list(TONE_SYSTEMS)} (got {pack['tones']!r})")
    if "optsOneScript" in pack and pack["optsOneScript"] is not True:
        rep.err("pack.optsOneScript must be true when present")
    if "soundsReference" in pack:
        if pack["soundsReference"] is not True:
            rep.err("pack.soundsReference must be true when present")
        elif pack.get("hasLessons") is not True:
            rep.warn("pack.soundsReference is set but pack.hasLessons is not true: the Reference card has no lessons to build from")


def check_pron_aids_data(pack, words, lessons, rep):
    """Data the pronunciation aids need: typed readings need prons; the Reference card
    needs lesson rows with a one-character `say`."""
    if pack.get("typing") == "pron":
        nopron = [w.get("id") for w in words if isinstance(w, dict) and not (isinstance(w.get("pron"), str) and w["pron"].strip())]
        if len(nopron) == len(words):
            rep.err('pack.typing is "pron" but no word has a pron')
        elif nopron:
            rep.warn(f'pack.typing is "pron": {len(nopron)} words have no pron and get recall instead (e.g. {nopron[:3]})')
    if pack.get("soundsReference") is True and isinstance(lessons, list):
        cells = 0
        for l in lessons:
            for c in (l.get("cards") or []) if isinstance(l, dict) else []:
                rows, say = c.get("rows") or [], c.get("say") or []
                for i, r in enumerate(rows):
                    if isinstance(r, list) and r and isinstance(r[0], str) and r[0] and i < len(say) and isinstance(say[i], str) and len(say[i]) == 1:
                        cells += 1
        if cells == 0:
            rep.warn("pack.soundsReference is set but no lesson row has a one-character say: the Reference card is empty")


def check_characters_pack(pack, level_ids, rep):
    """pack.characters (optional): docs/PACK_SCHEMA.md "characters". `level_ids` is
    pack.levels[].id in order. Returns the set of character-level ids covered by some
    stage, or None if pack.characters is absent."""
    ch = pack.get("characters")
    if ch is None:
        return None
    idset = set(level_ids)
    if not isinstance(ch, dict):
        rep.err("pack.characters must be an object")
        return set()
    if not is_str(ch.get("label")):
        rep.err("pack.characters.label must be a non-empty string")
    stages = ch.get("stages")
    covered = set()
    if not isinstance(stages, list) or not stages:
        rep.err("pack.characters.stages must be a non-empty list of {after, levels}")
    else:
        last_idx = -1
        for i, st in enumerate(stages):
            where = f"pack.characters.stages[{i}]"
            if not isinstance(st, dict):
                rep.err(f"{where} must be an object")
                continue
            after = st.get("after")
            if after not in idset:
                rep.err(f"{where}.after {after!r} is not a pack level id")
            elif level_ids.index(after) < last_idx:
                rep.err(f"{where}.after {after!r} is out of pack.levels order (stages must be non-decreasing)")
            else:
                last_idx = level_ids.index(after)
            if "label" in st and not is_str(st["label"]):
                rep.err(f"{where}.label must be a non-empty string")
            levels = st.get("levels")
            if not isinstance(levels, list) or not levels:
                rep.err(f"{where}.levels must be a non-empty list of pack level ids")
                continue
            for lv in levels:
                if lv not in idset:
                    rep.err(f"{where}.levels has {lv!r}, not a pack level id")
                elif after in idset and level_ids.index(lv) > level_ids.index(after):
                    rep.err(f"{where}.levels has {lv!r}, after the stage's own position ({after!r}) in pack.levels order: a stage covers only levels taught by then")
                elif lv in covered:
                    rep.err(f"{where}.levels: level {lv!r} is covered by more than one stage")
                else:
                    covered.add(lv)
    if not (isinstance(ch.get("mastered", 3), int) and not is_bool(ch.get("mastered", 3)) and ch.get("mastered", 3) > 0):
        rep.err("pack.characters.mastered must be a positive integer")
    if not (isinstance(ch.get("bare", 6), int) and not is_bool(ch.get("bare", 6)) and ch.get("bare", 6) > 0):
        rep.err("pack.characters.bare must be a positive integer")
    mastered, bare = ch.get("mastered", 3), ch.get("bare", 6)
    if is_num(mastered) and is_num(bare) and bare <= mastered:
        rep.err(f"pack.characters.bare ({bare}) must be greater than pack.characters.mastered ({mastered})")
    if "setSize" in ch and not (isinstance(ch["setSize"], int) and not is_bool(ch["setSize"]) and ch["setSize"] > 0):
        rep.err("pack.characters.setSize must be a positive integer")
    for f in ("learnKinds", "reviewKinds"):
        v = ch.get(f)
        if not (isinstance(v, list) and v and all(k in CHAR_KINDS for k in v)):
            rep.err(f"pack.characters.{f} must be a non-empty list drawn from {CHAR_KINDS}")
    if "testKinds" in ch:
        tk = ch["testKinds"]
        if not (isinstance(tk, dict) and tk and all(k in CHAR_KINDS and is_num(v) and 0 < v < float("inf") for k, v in tk.items())):
            rep.err(f"pack.characters.testKinds must be a non-empty object {{kind: positive weight}} with kinds from {CHAR_KINDS}")
    if "compose" in ch and not is_bool(ch["compose"]):
        rep.err("pack.characters.compose must be a boolean")
    if "bareBy" in ch and ch["bareBy"] != "typed":
        rep.err('pack.characters.bareBy must be "typed"')
    if "bareWords" in ch and not is_bool(ch["bareWords"]):
        rep.err("pack.characters.bareWords must be a boolean")
    if "bareByPair" in ch and not is_bool(ch["bareByPair"]):
        rep.err("pack.characters.bareByPair must be a boolean")
    if "withWords" in ch and not is_bool(ch["withWords"]):
        rep.err("pack.characters.withWords must be a boolean")
    if "learn" in ch and ch["learn"] != "lag":
        rep.err('pack.characters.learn must be "lag"')
    for f in ("start", "ramp"):
        if f in ch and ch.get("learn") != "lag":
            rep.err(f'pack.characters.{f} needs learn "lag"')
    if "start" in ch and not (isinstance(ch["start"], int) and not is_bool(ch["start"]) and ch["start"] >= 0):
        rep.err("pack.characters.start must be an integer >= 0")
    if "ramp" in ch:
        r, sz = ch["ramp"], ch.get("setSize", 10)
        if not (isinstance(r, list) and r and all(isinstance(x, int) and not is_bool(x) and 1 <= x <= sz for x in r) and r == sorted(r)):
            rep.err("pack.characters.ramp must be a non-empty ascending list of integers 1..setSize")
    return covered


# Script-display fields (docs/PACK_SCHEMA.md "Script display"). Patterns mirror
# engine/core.js targetLang / fontFamilyOf / FONT_NAME_RE / lineHeightOf, which ignore
# invalid values at runtime; here they are errors so a pack author sees them.
LANG_TAG_RE = re.compile(r"^[A-Za-z]{2,8}(-[A-Za-z0-9]{1,8})*$")
FONT_NAME_RE = re.compile(r"^[A-Za-z0-9][A-Za-z0-9 ]{0,60}(:[a-z,]+@[0-9.,;]+)?$")
UNSAFE_FONT_FAMILY_RE = re.compile(r"[;{}<>\\]|url\s*\(|/\*", re.I)


def check_script_display(pack, rep):
    if "rtl" in pack and not is_bool(pack["rtl"]):
        rep.err("pack.rtl must be a boolean")
    if "langTag" in pack and not (isinstance(pack["langTag"], str) and LANG_TAG_RE.match(pack["langTag"])):
        rep.err(f"pack.langTag must be a BCP-47 tag like \"fa\" or \"ur-Arab\", got {pack['langTag']!r}")
    if "fontFamily" in pack:
        ff = pack["fontFamily"]
        if not is_str(ff):
            rep.err("pack.fontFamily must be a non-empty string")
        elif UNSAFE_FONT_FAMILY_RE.search(ff):
            rep.err("pack.fontFamily must not contain ; { } < > \\ /* or url(")
    if "fonts" in pack:
        fonts = pack["fonts"]
        if not isinstance(fonts, list):
            rep.err("pack.fonts must be a list of Google Fonts family names")
        else:
            for i, f in enumerate(fonts):
                if not (isinstance(f, str) and FONT_NAME_RE.match(f.strip())):
                    rep.err(f"pack.fonts[{i}] {f!r} is not a Google Fonts family name (letters, digits, spaces, optional ':wght@400;700')")
    if "lineHeight" in pack:
        lh = pack["lineHeight"]
        if not (is_num(lh) and 1 <= lh <= 4):
            rep.err("pack.lineHeight must be a number in 1..4")
    if pack.get("rtl") is True and not pack.get("fontFamily") and not pack.get("fonts"):
        rep.warn("pack.rtl is true but neither fontFamily nor fonts is set: RTL text falls back to system fonts")


def check_ui_pack(pack, rep):
    """pack.ui (optional): UI localization and RTL UI config {lang?, rtl?, fontFamily?, fonts?, strings?}."""
    if "ui" not in pack:
        return
    ui = pack["ui"]
    if not isinstance(ui, dict):
        rep.err("pack.ui must be an object")
        return
    extra = set(ui) - {"lang", "rtl", "fontFamily", "fonts", "strings"}
    if extra:
        rep.err(f"pack.ui has unknown keys {sorted(extra)} (only lang, rtl, fontFamily, fonts, strings are allowed)")
    if "lang" in ui and not (isinstance(ui["lang"], str) and LANG_TAG_RE.match(ui["lang"])):
        rep.err(f"pack.ui.lang must be a BCP-47 tag like \"ar\" or \"es\", got {ui['lang']!r}")
    if "rtl" in ui and not is_bool(ui["rtl"]):
        rep.err("pack.ui.rtl must be a boolean")
    if "fontFamily" in ui:
        ff = ui["fontFamily"]
        if not is_str(ff):
            rep.err("pack.ui.fontFamily must be a non-empty string")
        elif UNSAFE_FONT_FAMILY_RE.search(ff):
            rep.err("pack.ui.fontFamily must not contain ; { } < > \\ /* or url(")
    if "fonts" in ui:
        fonts = ui["fonts"]
        if not isinstance(fonts, list):
            rep.err("pack.ui.fonts must be a list of Google Fonts family names")
        else:
            for i, f in enumerate(fonts):
                if not (isinstance(f, str) and FONT_NAME_RE.match(f.strip())):
                    rep.err(f"pack.ui.fonts[{i}] {f!r} is not a Google Fonts family name (letters, digits, spaces, optional ':wght@400;700')")
    if "strings" in ui:
        st = ui["strings"]
        if not isinstance(st, dict):
            rep.err("pack.ui.strings must be an object mapping string keys to string values")
        else:
            for k, v in st.items():
                if not isinstance(k, str) or not k:
                    rep.err(f"pack.ui.strings key {k!r} must be a non-empty string")
                elif not isinstance(v, str):
                    rep.err(f"pack.ui.strings[{k!r}] must be a string, got {type(v).__name__}")


def check_words(words, levels, rep):
    if not isinstance(words, list) or not words:
        rep.err("words.json must be a non-empty list")
        return {}
    by_id = {}
    for i, w in enumerate(words):
        where = f"words[{i}]"
        if not isinstance(w, dict):
            rep.err(f"{where} must be an object")
            continue
        if not is_str(w.get("id")):
            rep.err(f"{where}.id must be a non-empty string")
            continue
        if w["id"] in by_id:
            rep.err(f"{where}.id {w['id']} duplicated")
        by_id[w["id"]] = w
        where = f"word {w['id']}"
        for f in ("w", "en"):
            if not is_str(w.get(f)):
                rep.err(f"{where}.{f} must be a non-empty string")
        if w.get("lv") not in levels:
            rep.err(f"{where}.lv {w.get('lv')!r} not in pack.levels")
        for f in ("pos", "pron", "audio"):
            if f in w and not is_str(w[f]):
                rep.err(f"{where}.{f} must be a non-empty string when present")
        # say: TTS carrier spoken in place of w, never displayed (zh 还 -> 孩, docs/ZH_SAY.md).
        if "say" in w and not (is_str(w["say"]) and w["say"] != w.get("w")):
            rep.err(f"{where}.say must be a non-empty string other than w when present")
        if "rank" in w and not is_num(w["rank"]):
            rep.err(f"{where}.rank must be a number")
        # ft: frequency tier, 0 ambient / 1 core / 2 peripheral (docs/PACK_SCHEMA.md "freqTiers"); absent = core.
        if "ft" in w and not (isinstance(w["ft"], int) and not isinstance(w["ft"], bool) and w["ft"] in (0, 1, 2)):
            rep.err(f"{where}.ft must be 0, 1 or 2 when present")
        # g: noun gender, "m" / "f" / "n" or "p" (plural-only); read only under pack.gapGender.
        if "g" in w and w["g"] not in ("m", "f", "n", "p"):
            rep.err(f"{where}.g must be \"m\", \"f\", \"n\" or \"p\" when present")
        if "alt" in w and not (isinstance(w["alt"], list) and all(is_str(a) for a in w["alt"])):
            rep.err(f"{where}.alt must be a list of non-empty strings")
        # forms: inflected surfaces used only to locate the word in text (never typed
        # answers). One that repeats w or an alt is redundant: it is already both.
        if "forms" in w:
            if not (isinstance(w["forms"], list) and all(is_str(a) for a in w["forms"])):
                rep.err(f"{where}.forms must be a list of non-empty strings")
            else:
                typed = {str(x).strip() for x in [w.get("w")] + list(w.get("alt") or []) if is_str(x)}
                for f in w["forms"]:
                    if f.strip() in typed:
                        rep.warn(f"{where}.forms entry {f!r} equals its w or an alt (already accepted as typed)")
        # bare: the gap label for a w that carries an article or clitic ("lever" for
        # "se lever"), used by core.js bareForm only when it is a whole trailing token of w.
        if "bare" in w:
            if not is_str(w["bare"]):
                rep.err(f"{where}.bare must be a non-empty string when present")
            elif is_str(w.get("w")):
                b, ww = w["bare"].strip(), w["w"].strip()
                if b == ww:
                    rep.warn(f"{where}.bare equals its w (redundant: w is already the gap label)")
                elif not (ww.endswith(b) and len(ww) > len(b) and (ww[-len(b) - 1].isspace() or ww[-len(b) - 1] in "'\u2019\u02bc")):
                    rep.warn(f"{where}.bare {w['bare']!r} is not a trailing token of w (the engine ignores it)")
    check_synonyms(words, by_id, rep)
    # same surface form twice in one level makes recall options ambiguous
    seen = {}
    for w in words:
        if isinstance(w, dict) and is_str(w.get("w")):
            k = (w.get("lv"), w["w"].strip().lower())
            if k in seen:
                rep.warn(f"words {seen[k]} and {w.get('id')} share surface form {w['w']!r} at level {w.get('lv')}")
            seen[k] = w.get("id")
    return by_id


def check_synonyms(words, by_id, rep):
    """syn / typedSyn / noTypedMeaning / pronInGloss (docs/PACK_SCHEMA.md "Synonyms"; zh: tools/zh_gloss.js).
    syn is symmetric (the engine reads either side, a one-sided list means a stale build);
    typedSyn is directed (this word's gloss fits the other) and always within syn."""
    for w in words:
        if not (isinstance(w, dict) and is_str(w.get("id"))):
            continue
        where = f"word {w['id']}"
        for f in ("syn", "typedSyn", "gapSyn"):
            if f not in w:
                continue
            v = w[f]
            if not (isinstance(v, list) and v and all(is_str(x) for x in v)):
                rep.err(f"{where}.{f} must be a non-empty list of word ids")
                continue
            bad = sorted({x for x in v if x not in by_id or x == w["id"]})
            if bad:
                rep.err(f"{where}.{f} has unknown or self ids {bad}")
            if len(set(v)) != len(v):
                rep.err(f"{where}.{f} repeats an id")
        syn = set(w.get("syn") or []) if isinstance(w.get("syn"), list) else set()
        for x in sorted(syn):
            o = by_id.get(x)
            if isinstance(o, dict) and w["id"] not in (o.get("syn") or []):
                rep.err(f"{where}.syn lists {x} but {x}.syn does not list {w['id']} (syn is symmetric)")
        for f in ("typedSyn", "gapSyn"):
            if isinstance(w.get(f), list):
                extra = sorted(set(w[f]) - syn)
                if extra:
                    rep.err(f"{where}.{f} {extra} not in its syn")
        for f in ("noTypedMeaning", "pronInGloss"):
            if f in w and w[f] is not True:
                rep.err(f"{where}.{f} must be true when present")


DEFAULT_PLACEMENT_ITEMS = 4  # core.js PLACEMENT_PROBE_ITEMS


def min_bucket_words(pack):
    """A bucket must hold one probe's items (core.js placementProbeItems); a sweep item needs one word."""
    pi = pack.get("placementItems")
    if isinstance(pi, int) and not is_bool(pi) and pi > 0:
        return pi
    return DEFAULT_PLACEMENT_ITEMS


def strata(words, spec, set_size):
    """Exact port of core.js strata(): buckets cut on set boundaries.
    tests/engine_checks.js asserts parity via --dump-strata."""
    out = []
    for lv, nb in spec:
        lst = [w for w in words if isinstance(w, dict) and w.get("lv") == lv]
        nsets = -(-len(lst) // set_size)
        per = nsets / nb
        for b in range(nb):
            s0 = int(b * per // 1)
            s1 = max(s0 + 1, int((b + 1) * per // 1))
            out.append({"lv": lv, "s0": s0, "s1": s1, "n": len(lst[s0 * set_size:s1 * set_size])})
    return out


def check_levels_populated(pack, words, rep):
    size = pack.get("setSize") or 10
    for lv in pack.get("levels") or []:
        if not isinstance(lv, dict):
            continue
        n = sum(1 for w in words if isinstance(w, dict) and w.get("lv") == lv.get("id"))
        if n == 0:
            rep.err(f"level {lv.get('id')!r} has no words")
        elif n < size:
            rep.warn(f"level {lv.get('id')!r} has {n} words, fewer than one set ({size})")


def check_placement(pack, words, rep):
    size = pack.get("setSize") or 10
    spec = [b for b in (pack.get("placement") or []) if isinstance(b, list) and len(b) == 2 and isinstance(b[1], int) and b[1] > 0]
    for lv, nb in spec:
        n = sum(1 for w in words if isinstance(w, dict) and w.get("lv") == lv)
        nsets = -(-n // size)
        if nb > nsets:
            rep.err(f"placement level {lv}: {nb} buckets but only {nsets} sets")
    need = min_bucket_words(pack)
    for i, b in enumerate(strata(words, spec, size)):
        if b["n"] < need:
            rep.err(f"placement bucket {i} (level {b['lv']}, sets {b['s0'] + 1}-{b['s1']}) has {b['n']} words; needs >= {need}")


def check_ruby(ruby, t, ws, char_word0, where, rep, null_ok=False):
    """sentences[].ruby (optional): [[start, end, reading, wordId], ...] in UTF-16 code
    units of t, sorted, non-overlapping, wordId in the sentence's words and some
    characters.json unit's words[0] (docs/PACK_SCHEMA.md sentences.json "ruby").
    null_ok (sentences.json and passages.json): wordId may be null (a token of no
    unit word: a name, a word with no characters.json unit); ws None:
    no words list to be in (titleRuby, questions[].ruby, optionsRuby)."""
    if not isinstance(ruby, list):
        rep.err(f"{where}.ruby must be a list of [start, end, reading, wordId]")
        return
    u = t.encode("utf-16-le") if isinstance(t, str) else b""
    n = len(u) // 2
    free = ws is None
    ws = set(ws) if isinstance(ws, list) else set()
    prev = 0
    for k, x in enumerate(ruby):
        rw = f"{where}.ruby[{k}]"
        if not (isinstance(x, list) and len(x) == 4 and all(isinstance(v, int) and not is_bool(v) for v in x[:2])
                and is_str(x[2]) and ((isinstance(x[3], str) and x[3]) or (null_ok and x[3] is None))):
            rep.err(f"{rw} must be [start, end, reading, wordId] with integer offsets and non-empty strings"
                    + (" (wordId may be null)" if null_ok else ""))
            continue
        a, b, reading, wid = x
        if not 0 <= a < b <= n:
            rep.err(f"{rw} [{a}, {b}] out of bounds for a {n}-unit sentence (need 0 <= start < end <= length)")
            continue
        if a < prev:
            rep.err(f"{rw} starts at {a}, before the previous ruby's end {prev} (ruby must be sorted and not overlap)")
        prev = max(prev, b)
        if wid is None:
            pass
        elif not free and wid not in ws:
            rep.err(f"{rw} word {wid!r} is not in the sentence's words")
        elif char_word0 is not None and wid not in char_word0:
            rep.err(f"{rw} word {wid!r} is not words[0] of any characters.json unit")
        try:
            piece = u[2 * a:2 * b].decode("utf-16-le")
        except UnicodeDecodeError:
            rep.err(f"{rw} [{a}, {b}] splits a surrogate pair")
            continue
        if not piece.strip():
            rep.err(f"{rw} [{a}, {b}] covers only whitespace")


def check_sentences(sents, levels, by_id, rep, char_word0=None):
    """Returns the number of sentences carrying spans (0 when none do)."""
    if not isinstance(sents, list):
        rep.err("sentences.json must be a list")
        return 0
    spanned, unspanned, linked = 0, 0, 0
    if not sents:
        rep.warn("sentences.json is empty: the Sentences step will always be skipped")
    ids = set()
    for i, s in enumerate(sents):
        where = f"sentences[{i}]"
        if not isinstance(s, dict) or not is_str(s.get("id")):
            rep.err(f"{where} must be an object with a non-empty id")
            continue
        if s["id"] in ids:
            rep.err(f"{where}.id {s['id']} duplicated")
        ids.add(s["id"])
        where = f"sentence {s['id']}"
        for f in ("t", "en"):
            if not is_str(s.get(f)):
                rep.err(f"{where}.{f} must be a non-empty string")
        if s.get("lv") not in levels:
            rep.err(f"{where}.lv {s.get('lv')!r} not in pack.levels")
        ws = s.get("words")
        if not isinstance(ws, list) or not ws:
            rep.err(f"{where}.words must be a non-empty list of word ids")
        else:
            missing = [w for w in ws if w not in by_id]
            if missing:
                rep.err(f"{where}.words has unknown ids {missing}")
        for f in ("pron", "audio"):
            if f in s and not is_str(s[f]):
                rep.err(f"{where}.{f} must be a non-empty string when present")
        if "ruby" in s:
            if char_word0 is None:
                rep.warn(f"{where}.ruby present but pack.characters is absent: ruby is never rendered")
            check_ruby(s["ruby"], s.get("t"), ws, char_word0, where, rep, null_ok=True)
        if "spans" in s:
            have = check_spans(s["spans"], s.get("t"), ws, where, rep, gloss_ok=False)
            if isinstance(s["spans"], list) and isinstance(ws, list):
                spanned += 1
                linked_ids = set(ws)
                linked += len(linked_ids)
                unspanned += len(linked_ids - have)
    # One pack-level line, not one per sentence: this is the builder's coverage metric.
    if unspanned:
        rep.warn(f"sentence spans: {unspanned} of {linked} linked words in {spanned} sentences with spans have no span "
                 f"(located by w/alt/forms instead); {len(sents) - spanned} sentences have no spans")
    return spanned


PATTERN_NOTE_MAX = 60


def pattern_mark_text(t, m):
    u = t.encode("utf-16-le")
    return u[2 * m[0]:2 * m[1]].decode("utf-16-le", "ignore")


def pattern_mark_word(t, m, spaced=True):
    """The mark text lowercased when it is a whole word of space-delimited text (neighbours not
    letters or digits), else None. spaced is pack.spaced: a pack written without spaces (False) has
    no word boundary to count, whatever the neighbours are (zh 所以， at a sentence edge is not a word)."""
    if spaced is False:
        return None
    w = pattern_mark_text(t, m)
    u = t.encode("utf-16-le")
    before = u[2 * m[0] - 2:2 * m[0]].decode("utf-16-le", "ignore") if m[0] else ""
    after = u[2 * m[1]:2 * m[1] + 2].decode("utf-16-le", "ignore")
    if w != w.strip() or not w or before.isalnum() or after.isalnum() or not all(ch.isalnum() for ch in w.replace("'", "").replace("-", "").replace(" ", "")):
        return None
    return w.lower()


def pattern_word_spans(t, word):
    """Offsets of the whole-word occurrences of word in t, case folded."""
    low = t.lower()
    out, at = [], low.find(word)
    while at >= 0:
        e = at + len(word)
        if not (at and low[at - 1].isalnum()) and not (e < len(low) and low[e].isalnum()):
            out.append(at)
        at = low.find(word, at + 1)
    return out


def check_patterns(pack, patterns, levels, by_id, rep, char_word0=None):
    """patterns.json (optional, with pack.patterns): docs/PACK_SCHEMA.md "patterns". Returns the
    number of pattern sentences."""
    on = isinstance(pack, dict) and pack.get("patterns") is True
    if patterns is None:
        if on:
            rep.err("pack.patterns is true but patterns.json is missing")
        return 0
    if not on:
        rep.warn("patterns.json present but pack.patterns is not true: patterns will not be shown")
    if not isinstance(patterns, list) or not patterns:
        rep.err("patterns.json must be a non-empty list")
        return 0
    # levels is a set: the order comes from pack.levels.
    order = {x.get("id"): i for i, x in enumerate(pack.get("levels") or []) if isinstance(x, dict) and x.get("id") in levels}
    ids, prev, n, all_sids = set(), -1, 0, set()
    all_ids = {p.get("id") for p in patterns if isinstance(p, dict)}
    pat_marks = {}
    for i, p in enumerate(patterns):
        where = f"patterns[{i}]"
        if not isinstance(p, dict) or not is_str(p.get("id")):
            rep.err(f"{where} must be an object with a non-empty id")
            continue
        if p["id"] in ids:
            rep.err(f"{where}.id {p['id']} duplicated")
        ids.add(p["id"])
        where = f"pattern {p['id']}"
        lv = p.get("lv")
        if lv not in order:
            rep.err(f"{where}.lv {lv!r} not in pack.levels")
        elif order[lv] < prev:
            rep.err(f"{where}.lv {lv} comes after a higher-level pattern (patterns.json is in level order)")
        else:
            prev = order[lv]
        for f in ("label", "en"):
            if not is_str(p.get(f)):
                rep.err(f"{where}.{f} must be a non-empty string")
        note = p.get("note")
        if not (isinstance(note, list) and 1 <= len(note) <= 2 and all(is_str(x) for x in note)):
            rep.err(f"{where}.note must be a list of one or two non-empty lines")
        else:
            for x in note:
                if len(x) > PATTERN_NOTE_MAX:
                    rep.err(f"{where}.note line over {PATTERN_NOTE_MAX} characters: {x!r}")
        near = p.get("near", [])
        if not isinstance(near, list) or any(q not in all_ids or q == p["id"] for q in near):
            rep.err(f"{where}.near must list other pattern ids")
        sents = p.get("sentences")
        if not isinstance(sents, list) or not sents:
            rep.err(f"{where}.sentences must be a non-empty list")
            continue
        keys = p.get("keys", [])
        sent_words = {w for s in sents if isinstance(s, dict) and isinstance(s.get("words"), list) for w in s["words"] if isinstance(w, (str, int))}
        if not isinstance(keys, list) or any(k not in sent_words for k in keys):
            rep.err(f"{where}.keys must list word ids that occur in the pattern's sentence words")
        elif lv in order and any(k in by_id and by_id[k].get("lv") in order and order[by_id[k]["lv"]] > order[lv] for k in keys):
            rep.err(f"{where}.keys must not list a word above the pattern's level {lv} (the pattern teaches it)")
        for k, s in enumerate(sents):
            sw = f"{where}.sentences[{k}]"
            if not isinstance(s, dict):
                rep.err(f"{sw} must be an object")
                continue
            n += 1
            if not is_str(s.get("id")) or s["id"] in all_sids:
                rep.err(f"{sw}.id must be a non-empty id, unique across patterns.json")
            all_sids.add(s.get("id"))
            for f in ("t", "en"):
                if not is_str(s.get(f)):
                    rep.err(f"{sw}.{f} must be a non-empty string")
            if "pron" in s and not is_str(s["pron"]):
                rep.err(f"{sw}.pron must be a non-empty string when present")
            if s.get("lv") != lv:
                rep.err(f"{sw}.lv {s.get('lv')!r} must be the pattern's lv {lv!r}")
            sn = s.get("near", [])
            if not isinstance(sn, list) or any(not isinstance(q, str) or q not in all_ids or q == p["id"] for q in sn):
                rep.err(f"{sw}.near must list other pattern ids")
            ws = s.get("words")
            if not isinstance(ws, list) or not ws:
                rep.err(f"{sw}.words must be a non-empty list of word ids")
            else:
                missing = [w for w in ws if w not in by_id]
                if missing:
                    rep.err(f"{sw}.words has unknown ids {missing}")
                elif lv in order:
                    # a mark word above the level is the pattern's own word, taught by it (hsk check_patterns.py)
                    ts = s.get("t") if isinstance(s.get("t"), str) else ""
                    u16 = ts.encode("utf-16-le")
                    mk = {u16[2 * m[0]:2 * m[1]].decode("utf-16-le", "ignore") for m in (s.get("marks") or []) if isinstance(m, list) and len(m) == 2 and all(isinstance(x, int) for x in m)}
                    high = [w for w in ws if by_id[w].get("lv") in order and order[by_id[w]["lv"]] > order[lv] and by_id[w].get("w") not in mk]
                    if high:
                        rep.err(f"{sw}.words {high} are above the pattern's level {lv}")
            t = s.get("t") if isinstance(s.get("t"), str) else ""
            u = len(t.encode("utf-16-le")) // 2
            marks = s.get("marks")
            if not isinstance(marks, list) or not marks:
                rep.err(f"{sw}.marks must be a non-empty list of [start, end] ranges")
            else:
                end = 0
                for m in marks:
                    if not (isinstance(m, list) and len(m) == 2 and all(isinstance(v, int) and not is_bool(v) for v in m)
                            and end <= m[0] < m[1] <= u):
                        rep.err(f"{sw}.marks {m!r} must be [start, end] UTF-16 offsets inside t, sorted, not overlapping")
                        continue
                    end = m[1]
                    piece = t.encode("utf-16-le")[2 * m[0]:2 * m[1]]
                    try:
                        if not piece.decode("utf-16-le").strip():
                            rep.err(f"{sw}.marks {m!r} covers only whitespace")
                    except UnicodeDecodeError:
                        rep.err(f"{sw}.marks {m!r} splits a surrogate pair")
            for m in marks if isinstance(marks, list) else ():
                if not (isinstance(m, list) and len(m) == 2 and all(isinstance(v, int) and not is_bool(v) for v in m) and 0 <= m[0] < m[1] <= u):
                    continue
                word = pattern_mark_word(t, m, pack.get("spaced"))
                if word is not None and len(pattern_word_spans(t, word)) > 1:
                    rep.warn(f"{sw}: mark word {word!r} occurs more than once in t (the blank is ambiguous)")
                if word is not None:
                    sent_near = set(sn) if isinstance(sn, list) and all(isinstance(q, str) for q in sn) else set()
                    pat_marks.setdefault(p["id"], {}).setdefault(word, []).append(sent_near)
            if "ruby" in s:
                check_ruby(s["ruby"], s.get("t"), ws, char_word0, sw, rep, null_ok=True)
                if isinstance(s["ruby"], list) and isinstance(marks, list):
                    cuts = {0, u} | {x[0] for x in s["ruby"] if isinstance(x, list) and x} | {x[1] for x in s["ruby"] if isinstance(x, list) and len(x) > 1}
                    for m in marks:
                        if isinstance(m, list) and len(m) == 2 and (m[0] not in cuts or m[1] not in cuts):
                            rep.err(f"{sw}.marks {m!r} splits a ruby token (the blank would widen to it)")
    # Space-delimited marks only: a character of an unspaced script plays different words (zh 就 in p12, p15, p23).
    # A mark word two patterns share would be offered as a wrong choice for the other's blank.
    near_of = {p["id"]: set(p["near"]) for p in patterns if isinstance(p, dict) and isinstance(p.get("id"), str) and isinstance(p.get("near"), list) and all(isinstance(q, str) for q in p["near"])}
    pids = [p["id"] for p in patterns if isinstance(p, dict) and isinstance(p.get("id"), str) and p["id"] in pat_marks]
    for i, a_id in enumerate(pids):
        for b_id in pids[i + 1:]:
            for word in sorted(set(pat_marks[a_id]) & set(pat_marks[b_id])):
                # the exclusion is the pattern's near plus the sentence's near (core.js patternOpts): a side is
                # resolved when the pattern lists the other, or every sentence carrying the word does
                def lists(x, y):
                    return y in near_of.get(x, ()) or all(y in sn for sn in pat_marks[x][word])
                if not (lists(a_id, b_id) and lists(b_id, a_id)):
                    rep.err(f"patterns {a_id} and {b_id} share the mark word {word!r}: each must list the other in near "
                            f"(pattern near, or near on every sentence carrying the word)")
                    break
    return n


def check_lessons(pack, lessons, rep):
    if lessons is None:
        if pack.get("hasLessons"):
            rep.err("pack.hasLessons is true but lessons.json is missing")
        return
    if not pack.get("hasLessons"):
        rep.warn("lessons.json present but pack.hasLessons is false: lessons will not be shown")
    if not isinstance(lessons, list) or (pack.get("hasLessons") and not lessons):
        rep.err("lessons.json must be a non-empty list when hasLessons")
        return
    ids = set()
    for i, l in enumerate(lessons):
        where = f"lessons[{i}]"
        if not isinstance(l, dict):
            rep.err(f"{where} must be an object")
            continue
        for f in ("id", "title", "blurb"):
            if not is_str(l.get(f)):
                rep.err(f"{where}.{f} must be a non-empty string")
        if l.get("id") in ids:
            rep.err(f"{where}.id duplicated")
        ids.add(l.get("id"))
        for j, c in enumerate(l.get("cards") or []):
            if not (isinstance(c, dict) and is_str(c.get("h")) and isinstance(c.get("body"), str)):
                rep.err(f"{where}.cards[{j}] needs h and body")
        items = l.get("items")
        if not isinstance(items, list) or not items:
            rep.err(f"{where}.items must be a non-empty list")
            continue
        for j, it in enumerate(items):
            ok = (isinstance(it, dict) and it.get("t") == "mc" and is_str(it.get("q"))
                  and isinstance(it.get("opts"), list) and len(it["opts"]) >= 2
                  and it.get("a") in it["opts"] and len(set(it["opts"])) == len(it["opts"]))
            if not ok:
                rep.err(f"{where}.items[{j}] must be {{t:'mc', q, opts (distinct, >=2), a in opts}}")


PASSAGE_Q_TYPES = ("mc", "tf")


def check_spans(spans, t, words, where, rep, gloss_ok=True):
    """sentences[].spans (optional): [[start, end, wordId], ...] in UTF-16 code
    units of t, sorted, non-overlapping, wordId in the sentence's words, and each
    slice non-blank text that does not split a surrogate pair. A passage span may carry a
    4th element, a non-empty display-only gloss string ([start, end, wordId, gloss]);
    sentences.json spans may not (gloss_ok=False). Returns the word ids of the valid spans."""
    valid = set()
    if not isinstance(spans, list):
        rep.err(f"{where}.spans must be a list of [start, end, wordId]")
        return valid
    u = t.encode("utf-16-le") if isinstance(t, str) else b""
    n = len(u) // 2
    ws = set(words) if isinstance(words, list) else set()
    prev = 0
    for k, x in enumerate(spans):
        sw = f"{where}.spans[{k}]"
        if not (isinstance(x, list) and len(x) in (3, 4) and all(isinstance(v, int) and not is_bool(v) for v in x[:2])
                and isinstance(x[2], str)):
            rep.err(f"{sw} must be [start, end, wordId] or [start, end, wordId, gloss] with integer offsets")
            continue
        if len(x) == 4 and not gloss_ok:
            rep.err(f"{sw} must be [start, end, wordId]: sentences.json spans take no gloss")
            continue
        if len(x) == 4 and not (isinstance(x[3], str) and x[3].strip()):
            rep.err(f"{sw} gloss (4th element) must be a non-empty string")
            continue
        a, b, wid = x[:3]
        if not 0 <= a < b <= n:
            rep.err(f"{sw} [{a}, {b}] out of bounds for a {n}-unit sentence (need 0 <= start < end <= length)")
            continue
        ok = True
        if a < prev:
            rep.err(f"{sw} starts at {a}, before the previous span's end {prev} (spans must be sorted and not overlap)")
            ok = False
        prev = max(prev, b)
        if wid not in ws:
            rep.err(f"{sw} word {wid!r} is not in the sentence's words")
            ok = False
        try:
            piece = u[2 * a:2 * b].decode("utf-16-le")
        except UnicodeDecodeError:
            rep.err(f"{sw} [{a}, {b}] splits a surrogate pair")
            continue
        if not piece.strip():
            rep.err(f"{sw} [{a}, {b}] covers only whitespace")
            ok = False
        if ok:
            valid.add(wid)
    return valid


def check_passages(passages, levels, by_id, rep, char_word0=None):
    """passages.json (optional): docs/PACK_SCHEMA.md "passages.json"."""
    if passages is None:
        return
    if not isinstance(passages, list):
        rep.err("passages.json must be a list")
        return
    if not passages:
        rep.warn("passages.json is empty: the Read tab will be hidden")
    ids = set()
    for i, p in enumerate(passages):
        where = f"passages[{i}]"
        if not isinstance(p, dict) or not is_str(p.get("id")):
            rep.err(f"{where} must be an object with a non-empty id")
            continue
        if p["id"] in ids:
            rep.err(f"{where}.id {p['id']} duplicated")
        ids.add(p["id"])
        where = f"passage {p['id']}"
        if p.get("lv") not in levels:
            rep.err(f"{where}.lv {p.get('lv')!r} not in pack.levels")
        for f in ("title", "text"):
            if not is_str(p.get(f)):
                rep.err(f"{where}.{f} must be a non-empty string")
        if "titleEn" in p and not is_str(p["titleEn"]):
            rep.err(f"{where}.titleEn must be a non-empty string when present")
        if "src" in p and not is_str(p["src"]):
            rep.err(f"{where}.src must be a non-empty string when present")
        sents = p.get("sentences")
        nsent = 0
        if not isinstance(sents, list) or not sents:
            rep.err(f"{where}.sentences must be a non-empty list")
        else:
            nsent = len(sents)
            text = p.get("text") if isinstance(p.get("text"), str) else ""
            for j, s in enumerate(sents):
                sw = f"{where}.sentences[{j}]"
                if not isinstance(s, dict):
                    rep.err(f"{sw} must be an object")
                    continue
                for f in ("t", "en"):
                    if not is_str(s.get(f)):
                        rep.err(f"{sw}.{f} must be a non-empty string")
                ws = s.get("words")
                if not isinstance(ws, list):
                    rep.err(f"{sw}.words must be a list of word ids")
                else:
                    missing = [w for w in ws if w not in by_id]
                    if missing:
                        rep.err(f"{sw}.words has unknown ids {missing}")
                if "audio" in s and not is_str(s["audio"]):
                    rep.err(f"{sw}.audio must be a non-empty string when present")
                if "spans" in s:
                    check_spans(s["spans"], s.get("t"), ws, sw, rep)
                if "ruby" in s:
                    # Same rules as sentences.json ruby; the Read tab renders it by tier.
                    if char_word0 is None:
                        rep.warn(f"{sw}.ruby present but pack.characters is absent: ruby is never rendered")
                    check_ruby(s["ruby"], s.get("t"), ws, char_word0, sw, rep, null_ok=True)
                if is_str(s.get("t")) and text and s["t"].strip() not in text:
                    rep.warn(f"{sw}.t does not appear in the passage text")
        if "titleRuby" in p:
            passage_ruby_field(p["titleRuby"], p.get("title"), char_word0, f"{where}.title", rep)
        qs = p.get("questions")
        if not isinstance(qs, list) or not qs:
            rep.err(f"{where}.questions must be a non-empty list")
            continue
        for j, q in enumerate(qs):
            qw = f"{where}.questions[{j}]"
            if not isinstance(q, dict):
                rep.err(f"{qw} must be an object")
                continue
            if not is_str(q.get("q")):
                rep.err(f"{qw}.q must be a non-empty string")
            if "en" in q and not is_str(q["en"]):
                rep.err(f"{qw}.en must be a non-empty string when present")
            ty = q.get("type")
            if ty not in PASSAGE_Q_TYPES:
                rep.err(f"{qw}.type must be \"mc\" or \"tf\", got {ty!r}")
            elif ty == "mc":
                opts = q.get("options")
                if not (isinstance(opts, list) and len(opts) == 4 and all(is_str(o) for o in opts)
                        and len(set(o.strip() for o in opts)) == 4):
                    rep.err(f"{qw}.options must be 4 distinct non-empty strings")
                a = q.get("answer")
                if not (isinstance(a, int) and not is_bool(a) and 0 <= a < 4):
                    rep.err(f"{qw}.answer must be an option index 0..3")
            else:
                if q.get("options") is not None:
                    rep.err(f"{qw}.options must be null or absent for a tf question")
                if not is_bool(q.get("answer")):
                    rep.err(f"{qw}.answer must be true or false for a tf question")
            ws = q.get("words")
            if not isinstance(ws, list):
                rep.err(f"{qw}.words must be a list of word ids")
            else:
                missing = [w for w in ws if w not in by_id]
                if missing:
                    rep.err(f"{qw}.words has unknown ids {missing}")
                elif not ws:
                    rep.warn(f"{qw}.words is empty: a wrong answer charges no word")
            si = q.get("sentence")
            if not (isinstance(si, int) and not is_bool(si) and 0 <= si < nsent):
                rep.err(f"{qw}.sentence must be an index into {where}.sentences (0..{nsent - 1})")
            if "ruby" in q:
                passage_ruby_field(q["ruby"], q.get("q"), char_word0, f"{qw}.q", rep)
            if "optionsRuby" in q:
                opts, orb = q.get("options"), q["optionsRuby"]
                if not (isinstance(opts, list) and isinstance(orb, list) and len(orb) == len(opts)):
                    rep.err(f"{qw}.optionsRuby must be a list with one ruby list per option")
                else:
                    for k, (o, r) in enumerate(zip(opts, orb)):
                        passage_ruby_field(r, o, char_word0, f"{qw}.options[{k}]", rep)


def passage_ruby_field(ruby, t, char_word0, where, rep):
    """passages.json titleRuby, questions[].ruby, questions[].optionsRuby[k]: the
    sentences[].ruby format for that text, wordId null or a characters.json unit's
    words[0] (no words list to be in)."""
    if char_word0 is None:
        rep.warn(f"{where} ruby present but pack.characters is absent: ruby is never rendered")
    check_ruby(ruby, t, None, char_word0, where, rep, null_ok=True)


def check_kanji_aids(words, chars, attribution, rep):
    """docs/PACK_SCHEMA.md "hint" and words.json "ruby" (packbuilder kanji-aids). A pack whose
    attribution.json names the kanji dictionary (ja) must give every kanji of every unit a hint
    and every kanji word its ruby. A word's ruby ranges are UTF-16 units of w, each over kanji
    (or the counters ヵ ヶ, read as their kana in 〜ヶ月), sorted and not overlapping, with a
    hiragana reading."""
    full = isinstance(attribution, dict) and "kanji_dictionary" in attribution
    kanji = re.compile("[㐀-䶿一-鿿豈-﫿々]")
    hira = re.compile("^[ぁ-ゖー]+$")
    for i, w in enumerate(words or []):
        t = w.get("w") if isinstance(w, dict) else None
        if not isinstance(t, str):
            continue
        has_kanji = bool(kanji.search(t))
        where = f"words[{i}]"
        if "ruby" not in w:
            if full and has_kanji:
                rep.err(f"{where} {t!r} is a kanji word with no ruby")
            continue
        if not has_kanji:
            rep.err(f"{where} {t!r} has ruby but no kanji")
            continue
        u16 = t.encode("utf-16-le")
        prev = 0
        if not isinstance(w["ruby"], list):
            rep.err(f"{where}.ruby must be a list of [start, end, reading]")
            continue
        for k, r in enumerate(w["ruby"]):
            rw = f"{where}.ruby[{k}]"
            if not (isinstance(r, list) and len(r) == 3 and all(isinstance(x, int) and not isinstance(x, bool) for x in r[:2])
                    and is_str(r[2])):
                rep.err(f"{rw} must be [start, end, reading] with integer offsets")
                continue
            a, b, rd = r
            if not (0 <= a < b <= len(u16) // 2):
                rep.err(f"{rw} [{a}, {b}] is outside {t!r} ({len(u16) // 2} UTF-16 units)")
                continue
            if a < prev:
                rep.err(f"{rw} starts at {a}, before the previous ruby's end {prev} (ruby must be sorted and not overlap)")
            prev = b
            seg = u16[2 * a:2 * b].decode("utf-16-le", "replace")
            if not all(kanji.match(c) or c in "ヵヶ" for c in seg):
                rep.err(f"{rw} covers {seg!r}, which is not kanji only (ヵヶ counters allowed)")
            if not hira.match(rd):
                rep.err(f"{rw} reading {rd!r} is not hiragana")
    if not full:
        return
    for i, c in enumerate(chars or []):
        t = c.get("t") if isinstance(c, dict) else None
        if not isinstance(t, str):
            continue
        h = c.get("hint")
        for j, ch in enumerate(t):
            if kanji.match(ch) and not (isinstance(h, list) and j < len(h) and is_str(h[j])):
                rep.err(f"characters[{i}] {t!r}: kanji {ch} has no hint (kanji dictionary pack)")


def check_characters_data(chars, char_levels, by_id, rep):
    """pack/characters.json (required exactly when pack.characters is present):
    docs/PACK_SCHEMA.md "pack/characters.json". `char_levels` is the set of level ids
    covered by pack.characters.stages, or None if pack.characters is absent.
    Returns (unit ids, {words[0] ids}) for cross-checks (legacy.json, sentences[].ruby)."""
    if chars is None:
        return set(), set()
    if not isinstance(chars, list) or not chars:
        rep.err("characters.json must be a non-empty list")
        return set(), set()
    ids, word0 = set(), set()
    for i, c in enumerate(chars):
        where = f"characters[{i}]"
        if not isinstance(c, dict) or not is_str(c.get("id")):
            rep.err(f"{where} must be an object with a non-empty id")
            continue
        if c["id"] in ids:
            rep.err(f"{where}.id {c['id']} duplicated")
        ids.add(c["id"])
        where = f"character unit {c['id']}"
        if not is_str(c.get("t")):
            rep.err(f"{where}.t must be a non-empty string")
        ws = c.get("words")
        if not isinstance(ws, list) or not ws:
            rep.err(f"{where}.words must be a non-empty list of word ids")
        else:
            missing = [w for w in ws if w not in by_id]
            if missing:
                rep.err(f"{where}.words has unknown ids {missing}")
            elif is_str(ws[0]):
                word0.add(ws[0])
                w0lv = by_id[ws[0]].get("lv") if isinstance(by_id[ws[0]], dict) else None
                if c.get("lv") != w0lv:
                    rep.err(f"{where}.lv {c.get('lv')!r} differs from the level of its words[0] {ws[0]} ({w0lv!r})")
        if char_levels is not None:
            if c.get("lv") not in char_levels:
                rep.err(f"{where}.lv {c.get('lv')!r} is not covered by any pack.characters.stages[].levels")
        if "reading" in c and not is_str(c["reading"]):
            rep.err(f"{where}.reading must be a non-empty string when present")
        # ft: the unit's tier, the lowest (highest-demand) ft of its words (docs/PACK_SCHEMA.md "freqTiers").
        if "ft" in c:
            wft = [by_id[x].get("ft", 1) for x in (ws if isinstance(ws, list) else []) if is_str(x) and isinstance(by_id.get(x), dict)]
            if not (isinstance(c["ft"], int) and not isinstance(c["ft"], bool) and c["ft"] in (0, 1, 2)):
                rep.err(f"{where}.ft must be 0, 1 or 2 when present")
            elif wft and c["ft"] != min(wft):
                rep.err(f"{where}.ft {c['ft']} is not the lowest ft of its words ({min(wft)})")
        if "hint" in c:
            h, t = c["hint"], c.get("t")
            if not isinstance(h, list) or not all(x is None or is_str(x) for x in h):
                rep.err(f"{where}.hint must be a list of non-empty strings or null")
            elif is_str(t) and len(h) != len(t):
                rep.err(f"{where}.hint has {len(h)} entries for {len(t)} characters of t")
            elif not any(h):
                rep.err(f"{where}.hint has no hint; leave the field out instead")
        if "hook" in c:
            if not is_str(c["hook"]):
                rep.err(f"{where}.hook must be a non-empty string when present")
            elif is_str(c.get("t")) and len(c["t"]) < 2:
                rep.err(f"{where}.hook is for a unit of two or more characters; a one-character unit's hint is its hook")
        if "say" in c:
            if not (is_str(c["say"]) and c["say"] != c.get("t")):
                rep.err(f"{where}.say must be a non-empty string other than t when present")
            else:
                # The app speaks a unit through its words[0] when that word exists, so a
                # different carrier on the unit would never be heard.
                w0 = by_id.get((ws or [None])[0]) if isinstance(ws, list) and ws and is_str(ws[0]) else None
                if isinstance(w0, dict) and w0.get("w") == c.get("t") and w0.get("say") != c["say"]:
                    rep.warn(f"{where}.say {c['say']!r} differs from its word {w0.get('id')}'s say {w0.get('say')!r} (the word's is spoken)")
    return ids, word0


# Script primer (docs/PACK_SCHEMA.md "Script primer", docs/SCRIPT_PRIMER.md §3).
SCRIPT_KINDS = ("symSound", "soundSym", "symType", "compose", "formFind", "formMatch", "wordRead", "wordHear")
SCRIPT_UNIT_ID_RE = re.compile(r"^[a-z]{2,3}-[a-z0-9-]+$")
SCRIPT_JOINS = ("dual", "right")
POSITIONAL_LETTER_RE = re.compile(r"^HANGUL (?:CHOSEONG|JUNGSEONG|JONGSEONG|LETTER) (.+)$")


def is_pos_int(x):
    return isinstance(x, int) and not is_bool(x) and x >= 1


def glyph_keys(s):
    """Folds text for "does this symbol occur in that word": compatibility decomposition
    (presentation forms and composed syllables split into their letters, dakuten split
    off), lower case, and positional letter variants (a syllable-initial and a
    syllable-final form of one letter) mapped to one key. Returns a list of keys."""
    import unicodedata
    out = []
    for ch in unicodedata.normalize("NFKD", str(s).lower()):
        m = POSITIONAL_LETTER_RE.match(unicodedata.name(ch, ""))
        out.append("L:" + m.group(1) if m else ch)
    return out


def kana_fold(s):
    """Katakana -> hiragana, for a later script stage's syllables (ja カタカナ re-teaches
    sounds the first level writes in hiragana)."""
    return "".join(chr(ord(c) - 0x60) if "ァ" <= c <= "ヶ" else c for c in str(s))


def glyph_in(glyph, text):
    g, t = glyph_keys(glyph), glyph_keys(text)
    if not g:
        return False
    return any(t[i:i + len(g)] == g for i in range(len(t) - len(g) + 1))


def check_script_pack(pack, rep):
    """pack.script (optional). Returns {stage key: label} or None if absent."""
    if "script" not in pack:
        return None
    sc = pack["script"]
    if not isinstance(sc, dict):
        rep.err("pack.script must be an object")
        return {}
    keys = {}
    stages = sc.get("stages")
    if not (isinstance(stages, list) and stages):
        rep.err("pack.script.stages must be a non-empty list of {key, label}")
    else:
        for i, st in enumerate(stages):
            if not (isinstance(st, dict) and is_str(st.get("key")) and is_str(st.get("label"))):
                rep.err(f"pack.script.stages[{i}] must be {{key: non-empty string, label: non-empty string}}")
                continue
            if st["key"] in keys:
                rep.err(f"pack.script.stages key {st['key']!r} duplicated")
            keys[st["key"]] = st["label"]
    for f in ("setsPerSession", "mastered"):
        if f in sc and not is_pos_int(sc[f]):
            rep.err(f"pack.script.{f} must be a positive integer")
    if "tts" in sc and not is_bool(sc["tts"]):
        rep.err("pack.script.tts must be a boolean")
    for f in ("learnKinds", "reviewKinds"):
        if f in sc:
            v = sc[f]
            if not (isinstance(v, list) and v and all(k in SCRIPT_KINDS for k in v)):
                rep.err(f"pack.script.{f} must be a non-empty list drawn from {SCRIPT_KINDS}")
    if "testKinds" in sc:
        tk = sc["testKinds"]
        if not (isinstance(tk, dict) and tk and all(k in SCRIPT_KINDS and is_num(v) and 0 < v < float("inf") for k, v in tk.items())):
            rep.err(f"pack.script.testKinds must be a non-empty object {{kind: positive weight}} with kinds from {SCRIPT_KINDS}")
    return keys


def check_script_data(pack, script, stage_keys, words, rep):
    """pack/script.json (required exactly when pack.script is present). `stage_keys` is
    check_script_pack's result."""
    if script is None or stage_keys is None:
        return
    if not isinstance(script, dict) or not isinstance(script.get("units"), list) or not script["units"]:
        rep.err("script.json must be an object with a non-empty units list")
        return
    level_ids = [lv.get("id") for lv in pack.get("levels") or [] if isinstance(lv, dict)]
    first_lv = level_ids[0] if level_ids else None
    second_lv = level_ids[1] if len(level_ids) > 1 else None
    third_lv = level_ids[2] if len(level_ids) > 2 else None
    # A later stage (ja katakana) teaches a script the first two levels barely use
    # (62 katakana words in ja A1+A2), so its examples may come from the third
    # level as a last resort: a warning there, an error for the first stage.
    first_stage = next(iter(stage_keys), None)
    by_id = {w["id"]: w for w in words if isinstance(w, dict) and is_str(w.get("id"))}
    first_texts = [t for w in words if isinstance(w, dict) and w.get("lv") == first_lv
                   for t in (w.get("w"), w.get("pron")) if is_str(t)]
    units, ids = [], set()
    for i, u in enumerate(script["units"]):
        if not isinstance(u, dict) or not isinstance(u.get("id"), str):
            rep.err(f"script units[{i}] must be an object with a string id")
            continue
        if not SCRIPT_UNIT_ID_RE.match(u["id"]):
            rep.err(f"script unit id {u['id']!r} must match {SCRIPT_UNIT_ID_RE.pattern}")
        if u["id"] in ids:
            rep.err(f"script unit id {u['id']!r} duplicated")
        ids.add(u["id"])
        units.append(u)
    by_uid = {u["id"]: u for u in units}
    sets_of = {}
    for u in units:
        where = f"script unit {u['id']}"
        if u.get("st") not in stage_keys:
            rep.err(f"{where}.st {u.get('st')!r} is not a pack.script.stages key")
        if not is_pos_int(u.get("set")):
            rep.err(f"{where}.set must be an integer >= 1")
        else:
            sets_of.setdefault(u.get("st"), set()).add(u["set"])
        for f in ("t", "roman"):
            if not is_str(u.get(f)):
                rep.err(f"{where}.{f} must be a non-empty string")
        for f in ("name", "say", "audio", "note", "group", "italic"):
            if f in u and not is_str(u[f]):
                rep.err(f"{where}.{f} must be a non-empty string when present")
        if "sound" in u and not is_bool(u["sound"]):
            rep.err(f"{where}.sound must be a boolean")
        if "alt" in u and not (isinstance(u["alt"], list) and all(is_str(a) for a in u["alt"])):
            rep.err(f"{where}.alt must be a list of non-empty strings")
        cf = u.get("confuse", [])
        if not (isinstance(cf, list) and all(isinstance(c, str) for c in cf)):
            rep.err(f"{where}.confuse must be a list of unit ids")
        else:
            bad = [c for c in cf if c not in by_uid or c == u["id"]]
            if bad:
                rep.err(f"{where}.confuse has unknown or self ids {bad}")
        if "base" in u and u["base"] not in by_uid:
            rep.err(f"{where}.base {u['base']!r} is not a known unit id")
        if "joins" in u:
            if u["joins"] not in SCRIPT_JOINS:
                rep.err(f"{where}.joins must be one of {SCRIPT_JOINS}")
            elif pack.get("rtl") is not True:
                rep.err(f"{where}.joins is set but pack.rtl is not true (joining forms are right-to-left letters only)")
        glyphs = str(u.get("t") or "").split()
        ex = u.get("ex")
        if ex is None or ex == []:
            rep.warn(f"{where} has no ex example words")
        elif not (isinstance(ex, list) and 1 <= len(ex) <= 3):
            rep.err(f"{where}.ex must be a list of 1-3 [wordId, roman]")
        else:
            for j, e in enumerate(ex):
                if not (isinstance(e, list) and len(e) == 2 and isinstance(e[0], str) and is_str(e[1])):
                    rep.err(f"{where}.ex[{j}] must be [wordId, non-empty roman]")
                    continue
                w = by_id.get(e[0])
                if w is None:
                    rep.err(f"{where}.ex[{j}] word {e[0]!r} is not a word id")
                    continue
                if w.get("lv") == third_lv and third_lv is not None and u.get("st") != first_stage:
                    rep.warn(f"{where}.ex[{j}] word {e[0]} is from level {w.get('lv')!r}, the third level "
                             f"(allowed as a last resort for a later stage)")
                elif w.get("lv") not in (first_lv, second_lv):
                    rep.err(f"{where}.ex[{j}] word {e[0]} is level {w.get('lv')!r}, after the second level")
                elif w.get("lv") != first_lv:
                    rep.warn(f"{where}.ex[{j}] word {e[0]} is from level {w.get('lv')!r}, not the first level")
                texts = [t for t in (w.get("w"), w.get("pron")) if is_str(t)]
                if glyphs and not any(glyph_in(g, t) for g in glyphs for t in texts):
                    rep.err(f"{where}.ex[{j}]: the unit's glyph {u.get('t')!r} does not occur in word {e[0]} ({w.get('w')!r})")
        if "syll" in u:
            sy = u["syll"]
            if not isinstance(sy, list):
                rep.err(f"{where}.syll must be a list of {{t, parts, roman}}")
                sy = []
            for j, s in enumerate(sy):
                sw = f"{where}.syll[{j}]"
                if not (isinstance(s, dict) and is_str(s.get("t")) and is_str(s.get("roman"))
                        and isinstance(s.get("parts"), list) and s["parts"] and all(is_str(p) for p in s["parts"])):
                    rep.err(f"{sw} must be {{t, parts: non-empty list of glyphs, roman}}")
                    continue
                known = {g for v in units if v.get("st") == u.get("st") and is_pos_int(v.get("set")) and is_pos_int(u.get("set"))
                         and v["set"] <= u["set"] for g in str(v.get("t") or "").split()}
                late = [p for p in s["parts"] if p not in known]
                if late:
                    rep.err(f"{sw}.parts {late} are not glyphs of units at or before set {u.get('set')} of stage {u.get('st')!r}")
                # a later stage's syllable may be attested in the other kana (キャ by きゃ)
                attested = any(glyph_in(s["t"], t) for t in first_texts) or (
                    u.get("st") != first_stage and any(glyph_in(kana_fold(s["t"]), kana_fold(t)) for t in first_texts))
                if not attested:
                    rep.err(f"{sw}.t {s['t']!r} does not occur in any first-level word")
        if u.get("sound", True) is not False and "say" not in u and (pack.get("script") or {}).get("tts") is not False:
            rep.warn(f"{where} has sound but no say (TTS has nothing to speak)")
    for st, sets in sets_of.items():
        if st in stage_keys and sorted(sets) != list(range(1, len(sets) + 1)):
            rep.err(f"script stage {st!r} sets {sorted(sets)} are not contiguous from 1")
    for key in stage_keys:
        if not any(u.get("st") == key for u in units):
            rep.err(f"pack.script stage {key!r} has no units in script.json")
    groups = {}
    for u in units:
        if is_str(u.get("group")) and is_str(u.get("roman")):
            groups.setdefault((u.get("st"), u["group"], u["roman"].strip().lower()), []).append(u)
    for (st, g, r), us in groups.items():
        for a in range(len(us)):
            for b in range(a + 1, len(us)):
                x, y = us[a], us[b]
                if y["id"] not in (x.get("confuse") or []) and x["id"] not in (y.get("confuse") or []):
                    rep.warn(f"script units {x['id']} and {y['id']} share group {g!r} and roman {r!r} with no confuse link")
    # An alt equal to a same-stage sibling's roman makes typed answers (symType) accept the
    # unit as that sibling (ru й alt "y" = ы). Mutual alts are homophones (fa غ gh/q, ق q/gh)
    # and a sibling with the same glyph is the same letter (ko initial/final ㄱ): both skipped.
    def romans(x):
        return [str(r).strip().lower() for r in [x.get("roman")] + list(x.get("alt") or []) if is_str(r)]
    for u in units:
        if not (isinstance(u.get("alt"), list) and is_str(u.get("roman"))):
            continue
        ug = set(str(u.get("t") or "").lower().split())
        for a in u["alt"]:
            ak = str(a).strip().lower() if is_str(a) else ""
            for v in units:
                if (v is u or v.get("st") != u.get("st") or not is_str(v.get("roman"))
                        or v["roman"].strip().lower() != ak or ug & set(str(v.get("t") or "").lower().split())
                        or u["roman"].strip().lower() in romans(v)):
                    continue
                rep.warn(f"script unit {u['id']} alt {a!r} is the roman of {v['id']} ({v.get('t')!r}): "
                         f"typed answers accept {u['id']} as that letter's sound")
    notes = script.get("notes", [])
    if not isinstance(notes, list):
        rep.err("script.json notes must be a list")
        notes = []
    for i, n in enumerate(notes):
        if not (isinstance(n, dict) and is_str(n.get("h")) and is_str(n.get("body"))):
            rep.err(f"script notes[{i}] must be {{st, set, h, body}} with non-empty h and body")
            continue
        if n.get("st") not in stage_keys or n.get("set") not in sets_of.get(n.get("st"), set()):
            rep.err(f"script notes[{i}] ({n.get('st')!r}, set {n.get('set')!r}) is not a known stage set")
    extra = set(script) - {"units", "notes"}
    if extra:
        rep.err(f"script.json has unknown keys {sorted(extra)} (only units, notes are used)")


def check_legacy(pack, legacy, by_id, sent_ids, char_ids, rep):
    """legacy.json (optional, requires pack.legacy and vice versa): docs/PACK_SCHEMA.md
    "legacy.json". `by_id`/`sent_ids`/`char_ids` are this pack's known ids."""
    has_pack, has_file = "legacy" in pack, legacy is not None
    if has_pack and not has_file:
        rep.err("pack.legacy is set but legacy.json is missing")
    if has_file and not has_pack:
        rep.err("legacy.json is present but pack.legacy is not set")
    if legacy is None:
        return
    if not isinstance(legacy, dict):
        rep.err("legacy.json must be an object with optional keys w, s, c")
        return
    targets = {"w": by_id, "s": sent_ids, "c": char_ids}
    for key, target in targets.items():
        if key not in legacy:
            continue
        m = legacy[key]
        if not isinstance(m, dict) or not all(is_str(k) for k in m):
            rep.err(f"legacy.json.{key} must be an object of string -> id")
            continue
        missing = [v for v in m.values() if v not in target]
        if missing:
            rep.err(f"legacy.json.{key} has values with no matching id: {missing[:10]}")
        vals = list(m.values())
        if len(set(vals)) != len(vals):
            rep.warn(f"legacy.json.{key} maps more than one key to the same id")
    extra = set(legacy) - {"w", "s", "c"}
    if extra:
        rep.err(f"legacy.json has unknown keys {sorted(extra)} (only w, s, c are used)")


def validate(packdir):
    rep = Report()
    pack = load(packdir, "pack", rep)
    words = load(packdir, "words", rep)
    sents = load(packdir, "sentences", rep)
    lessons = load(packdir, "lessons", rep, required=False)
    passages = load(packdir, "passages", rep, required=False)
    chars = load(packdir, "characters", rep, required=False)
    legacy = load(packdir, "legacy", rep, required=False)
    script = load(packdir, "script", rep, required=False)
    patterns = load(packdir, "patterns", rep, required=False)
    if pack is None or words is None or sents is None:
        return rep, {}
    levels, char_levels = check_pack(pack, rep)
    by_id = check_words(words, levels, rep)
    for fw in pack.get("functionWords") or []:
        if fw not in by_id:
            rep.err(f"pack.functionWords id {fw!r} is not a word id")
    check_levels_populated(pack, words, rep)
    check_placement(pack, words, rep)
    has_pack_chars, has_chars_file = "characters" in pack, chars is not None
    if has_pack_chars and not has_chars_file:
        rep.err("pack.characters is set but characters.json is missing")
    if has_chars_file and not has_pack_chars:
        rep.err("characters.json is present but pack.characters is not set")
    char_ids, char_word0 = check_characters_data(chars, char_levels, by_id, rep)
    check_kanji_aids(words, chars, load(packdir, "attribution", rep, required=False), rep)
    if "credits" in pack:
        cr = pack["credits"]
        if not (isinstance(cr, list) and cr and all(isinstance(c, dict) and is_str(c.get("name"))
                and (c.get("licence") is None or is_str(c.get("licence")))
                and (c.get("url") is None or (is_str(c.get("url")) and c["url"].startswith("https://"))) for c in cr)):
            rep.err("pack.credits must be a non-empty list of {name, licence?, url?} (url https)")
    sent_spans = check_sentences(sents, levels, by_id, rep, char_word0=char_word0 if has_pack_chars else None)
    n_patterns = check_patterns(pack, patterns, levels, by_id, rep, char_word0=char_word0 if has_pack_chars else None)
    check_lessons(pack, lessons, rep)
    check_pron_aids_data(pack, words, lessons, rep)
    check_passages(passages, levels, by_id, rep, char_word0=char_word0 if has_pack_chars else None)
    if isinstance(pack, dict) and (pack.get("storyFirst") is True or isinstance(pack.get("storyFirst"), dict)) and not passages:
        rep.warn("pack.storyFirst is set but passages.json is absent or empty")
    check_audio_data(pack, words if isinstance(words, list) else [], sents if isinstance(sents, list) else [],
                     passages if isinstance(passages, list) else [], script, rep,
                     site_dir=os.path.dirname(os.path.abspath(packdir.rstrip("/\\"))))
    has_pack_script, has_script_file = isinstance(pack, dict) and "script" in pack, script is not None
    if has_pack_script and not has_script_file:
        rep.err("pack.script is set but script.json is missing")
    if has_script_file and not has_pack_script:
        rep.err("script.json is present but pack.script is not set")
    check_script_data(pack, script, check_script_pack(pack, rep) if isinstance(pack, dict) else None, words, rep)
    check_legacy(pack, legacy, by_id, {s.get("id") for s in sents if isinstance(s, dict)}, char_ids, rep)
    r = subprocess.run([sys.executable, os.path.join(HERE, "jsonify_pack.py"), packdir, "--check"],
                       capture_output=True, text=True)
    if r.returncode != 0:
        rep.err("generated .js out of sync with .json: " + r.stdout.strip().replace("\n", "; "))
    counts = {"words": len(words), "sentences": len(sents) if isinstance(sents, list) else 0,
              "lessons": len(lessons) if isinstance(lessons, list) else 0,
              "passages": len(passages) if isinstance(passages, list) else 0,
              "sentence_spans": sent_spans,
              "characters": len(chars) if isinstance(chars, list) else 0,
              "script": len(script["units"]) if isinstance(script, dict) and isinstance(script.get("units"), list) else 0,
              "patterns": len(patterns) if isinstance(patterns, list) else 0, "pattern_sentences": n_patterns}
    return rep, counts


def patterns_note(counts):
    # Only packs with patterns mention them, so other packs' output is unchanged.
    n = counts.get("patterns", 0)
    return f", {n} patterns ({counts.get('pattern_sentences', 0)} sentences)" if n else ""


def passages_note(counts):
    # Only packs with passages mention them, so existing packs' output is unchanged.
    n = counts.get("passages", 0)
    return f", {n} passages" if n else ""


def sentence_spans_note(counts):
    # Only packs whose sentences carry spans mention them, so existing packs' output is unchanged.
    n = counts.get("sentence_spans", 0)
    return f", {n} sentences with spans" if n else ""


def characters_note(counts):
    # Only packs with a characters stage mention it, so existing packs' output is unchanged.
    n = counts.get("characters", 0)
    return f", {n} character units" if n else ""


def script_note(counts):
    # Only packs with a script primer mention it, so existing packs' output is unchanged.
    n = counts.get("script", 0)
    return f", {n} script units" if n else ""


def main(argv):
    if len(argv) == 2 and argv[1] == "--dump-strata":
        pack = json.load(open(os.path.join(argv[0], "pack.json"), encoding="utf-8"))
        words = json.load(open(os.path.join(argv[0], "words.json"), encoding="utf-8"))
        print(json.dumps(strata(words, pack.get("placement") or [], pack.get("setSize") or 10)))
        return 0
    if len(argv) != 1:
        print(__doc__, file=sys.stderr)
        return 2
    packdir = argv[0].rstrip("/")
    rep, counts = validate(packdir)
    for w in rep.warnings:
        print(f"WARN  {w}")
    for e in rep.errors[:50]:
        print(f"ERROR {e}")
    if len(rep.errors) > 50:
        print(f"ERROR ... and {len(rep.errors) - 50} more")
    status = "FAIL" if rep.errors else "OK"
    print(f"{status} {packdir}: {counts.get('words', 0)} words, {counts.get('sentences', 0)} sentences, "
          f"{counts.get('lessons', 0)} lessons{sentence_spans_note(counts)}{passages_note(counts)}{characters_note(counts)}{script_note(counts)}{patterns_note(counts)}; "
          f"{len(rep.errors)} errors, {len(rep.warnings)} warnings")
    return 1 if rep.errors else 0


if __name__ == "__main__":
    sys.exit(main(sys.argv[1:]))
