# -*- coding: utf-8 -*-
"""
팀 포트폴리오 도구

  python team_tool.py build                     # 팀원 제안 통합 + 가상 수익률 계산 → data/team.json
  python team_tool.py new-meeting 2026-12-04    # 회의 폴더와 제안 양식(_template.csv) 만들기
  python team_tool.py parse-issue --body-file body.md --author github아이디   # 이슈 양식 → 제안 CSV

폴더 구조
  team/settings.json            통합 규칙 (최소 득표, 최소 비중, 최대 비중, 체결 기준)
  team/members.json             팀원 목록 [{id, name, github, color}]
  team/meetings/YYYY-MM-DD/     회의일 폴더
      <팀원id>.csv              팀원 제안 (symbol,name,asset_class,currency,weight,opinion)
      meeting.json              (선택) {"title", "note", "overrides": {"NVDA": 5}}
"""
import argparse
import csv
import datetime as dt
import io
import json
import re
import sys
from pathlib import Path

import team_engine as E

if sys.stdout and hasattr(sys.stdout, "reconfigure"):
    try:
        sys.stdout.reconfigure(encoding="utf-8")
    except Exception:
        pass

ROOT = Path(__file__).resolve().parent
TEAM_DIR = ROOT / "team"
DATA = ROOT / "data"
CSV_HEADER = ["symbol", "name", "asset_class", "currency", "weight", "opinion"]
KST = dt.timezone(dt.timedelta(hours=9))
MAX_DAYS_AHEAD = 35
ISSUE_INDEX = TEAM_DIR / "issues.json"
BENCHMARKS = [("kospi", "^KS11", "KRW", "코스피"), ("spx", "^GSPC", "USD", "S&P 500(원화)")]


def load_json(path, default):
    try:
        return json.loads(Path(path).read_text(encoding="utf-8"))
    except FileNotFoundError:
        return default


def save_json(path, obj):
    path = Path(path)
    path.parent.mkdir(parents=True, exist_ok=True)
    tmp = path.with_suffix(".tmp")
    tmp.write_text(json.dumps(obj, ensure_ascii=False, indent=1), encoding="utf-8")
    tmp.replace(path)


# ---------------------------------------------------------------- 입력 읽기

def model_versions(holdings):
    """모델(기준) 포트폴리오: 편입·편출 날짜마다 그 시점 보유 종목의 목표 비중으로 맞춘다."""
    events = sorted({h["entry_date"] for h in holdings} | {h["exit_date"] for h in holdings if h.get("exit_date")})
    out = []
    for d in events:
        held = [h for h in holdings if h["entry_date"] <= d and not (h.get("exit_date") and h["exit_date"] <= d)]
        weights = {h["symbol"]: float(h.get("target_weight") or 0) for h in held if h.get("target_weight")}
        out.append({"date": d, "weights": weights, "cash": max(0.0, 100 - sum(weights.values())),
                    "currency": {h["symbol"]: h.get("currency", "KRW") for h in held}})
    return out


def build_catalog(holdings):
    return {h["symbol"]: {"name": h["name"], "asset_class": h.get("asset_class") or "",
                          "currency": h.get("currency") or E.infer_currency(h["symbol"])} for h in holdings}


def remember(catalog, pick):
    info = catalog.setdefault(pick["symbol"], {"name": pick["name"], "asset_class": "", "currency": pick["currency"]})
    if info["name"] == pick["symbol"] and pick["name"] != pick["symbol"]:
        info["name"] = pick["name"]
    if not info["asset_class"] and pick["asset_class"]:
        info["asset_class"] = pick["asset_class"]


def read_meetings(team_dir, members, catalog, warnings):
    root = Path(team_dir) / "meetings"
    ids = {m["id"] for m in members}
    meetings = []
    for folder in sorted(p for p in root.glob("*") if p.is_dir() and E.DATE_RE.match(p.name)):
        info = load_json(folder / "meeting.json", {})
        props = {}
        for f in sorted(folder.glob("*.csv")):
            mid = f.stem
            if mid.startswith("_"):
                continue
            if mid not in ids:
                warnings.append(f"{folder.name}/{f.name}: members.json 에 없는 팀원 id")
                continue
            try:
                picks = E.parse_proposal_csv(E.decode_text(f.read_bytes()))
            except ValueError as e:
                warnings.append(f"{folder.name}/{f.name}: {e} → 이번 제안 제외")
                continue
            if not picks:
                warnings.append(f"{folder.name}/{f.name}: 종목이 없어 이번 제안에서 제외")
                continue
            for p in picks:
                remember(catalog, p)
            w, cash = E.proposal_weights(picks)
            props[mid] = {"weights": w, "cash": cash, "picks": picks, "submitted": folder.name}
        for s in (info.get("overrides") or {}):
            sym = E.normalize_symbol(s)
            cur = E.infer_currency(sym)
            catalog.setdefault(sym, {"name": sym, "asset_class": E.infer_asset_class(cur), "currency": cur})
        meetings.append({"date": folder.name, "info": info, "proposals": props})
    return meetings


def classify(catalog, team_dir):
    """team/securities.json 의 산업·지역 분류를 붙인다. 없으면 통화로 지역, 산업은 '기타'."""
    table = load_json(Path(team_dir) / "securities.json", {})
    for sym, info in catalog.items():
        c = table.get(sym, {})
        info["sector"] = c.get("sector") or "기타"
        info["region"] = c.get("region") or ("국내" if info.get("currency") == "KRW" else "해외")
        info["etf"] = info.get("asset_class") == "ETF"
    return catalog


# ---------------------------------------------------------------- 통합·계산

def decide(meetings, model_vs, settings, warnings, catalog=None):
    """회의마다 팀 결정(비중)을 만든다. 제안이 하나도 없으면 직전 팀 포트, 그것도 없으면 모델 포트를 쓴다."""
    last_props, prev_weights, decisions = {}, None, []
    for m in meetings:
        effective = dict(last_props) if settings.get("carry_over_missing", True) else {}
        effective.update(m["proposals"])
        last_props = {**last_props, **m["proposals"]}
        agg = E.aggregate(effective, settings)
        source = "proposals"
        weights, cash = agg["weights"], agg["cash"]
        cut = None
        if effective and settings.get("max_holdings") and catalog is not None:
            try:
                cut = E.condense(weights, catalog, int(settings["max_holdings"]), settings.get("region_targets"),
                                 float(settings.get("round_step") or 0.5),
                                 held=set(prev_weights["weights"]) if prev_weights else None)
                weights, cash = cut["weights"], cut["cash"]
            except ValueError as e:
                warnings.append(f"{m['date']}: 압축 실패 → 평균 비중 그대로 사용 ({e})")
        if not effective:
            if prev_weights is not None:
                weights, cash, source = dict(prev_weights["weights"]), prev_weights["cash"], "carry"
            else:
                mv = [v for v in model_vs if v["date"] <= m["date"]] or model_vs[:1]
                weights, cash, source = (dict(mv[-1]["weights"]), mv[-1]["cash"], "model") if mv else ({}, 100.0, "empty")
        try:
            weights, cash = E.apply_overrides(weights, cash, m["info"].get("overrides"))
        except ValueError as e:
            warnings.append(f"{m['date']}/meeting.json: {e}")
        weights = E.round_weights(weights)
        cash = round(max(0.0, 100 - sum(weights.values())), 2)
        decisions.append({"meeting": m, "effective": effective, "agg": agg, "cut": cut, "weights": weights, "cash": cash,
                          "source": source, "changes": E.diff_versions(prev_weights and prev_weights["weights"], weights)})
        prev_weights = {"weights": weights, "cash": cash}
    return decisions


def holding_rows(dec, catalog, members, model_w):
    rows = []
    detail = dec["agg"]["detail"]
    for s, w in dec["weights"].items():
        info = catalog.get(s, {"name": s, "asset_class": "", "currency": E.infer_currency(s)})
        d = detail.get(s, {})
        rows.append({
            "symbol": s, "name": info["name"], "currency": info["currency"],
            "asset_class": info["asset_class"] or E.infer_asset_class(info["currency"]),
            "sector": info.get("sector", "기타"), "region": info.get("region", ""),
            "weight": w, "avg_weight": round(d.get("avg", 0.0), 2), "model_weight": model_w.get(s, 0.0),
            "votes": d.get("votes", 0), "member_weights": {k: round(v, 2) for k, v in d.get("member_weights", {}).items()},
            "opinions": d.get("opinions", []),
        })
    return rows


def entry_of(symbol, decisions, spans_by_meeting):
    """지금 보유 중인 종목이 연속으로 편입된 첫 회의와 체결 기준일."""
    first = None
    for dec in reversed(decisions):
        if symbol not in dec["weights"]:
            break
        first = dec
    span = spans_by_meeting.get(first["meeting"]["date"]) if first else None
    return (first["meeting"]["date"], span["base"]) if span else (None, None)


def enrich_current(rows, decisions, nav, book, last_date):
    spans = {s["meeting"]: s for s in nav["spans"]}
    cur_span = nav["spans"][-1] if nav["spans"] else None
    for r in rows:
        meeting, base = entry_of(r["symbol"], decisions, spans)
        r["entry_meeting"], r["entry_base"] = meeting, base
        e_loc, l_loc = (book.close_on(r["symbol"], base), book.close_on(r["symbol"], last_date)) if base else (None, None)
        e_krw = book.value_krw(r["symbol"], r["currency"], base) if base else None
        l_krw = book.value_krw(r["symbol"], r["currency"], last_date)
        r["entry_price"], r["last_price"] = e_loc, l_loc
        r["ret_local"] = l_loc / e_loc - 1 if e_loc and l_loc else None
        r["ret_krw"] = l_krw / e_krw - 1 if e_krw and l_krw else None
        p_krw = (cur_span["basis"].get(r["symbol"]) or book.value_krw(r["symbol"], r["currency"], cur_span["base"])) if cur_span else None
        r["period_ret"] = l_krw / p_krw - 1 if p_krw and l_krw else None
        r["contribution"] = r["weight"] / 100 * r["period_ret"] if r["period_ret"] is not None else None
        r["drift_weight"] = cur_span["drifted"].get(r["symbol"]) if cur_span else None
    return rows


def allocation(weights, cash, catalog, key="asset_class"):
    out = {}
    for s, w in weights.items():
        info = catalog.get(s, {})
        c = info.get(key) or (E.infer_asset_class(info.get("currency") or E.infer_currency(s)) if key == "asset_class" else "기타")
        out[c] = out.get(c, 0.0) + w
    if cash > 0.005:
        out["현금"] = out.get("현금", 0.0) + cash
    return {k: round(v, 2) for k, v in out.items()}


def member_navs(decisions, members, book, calendar, mode):
    out = {}
    for m in members:
        vs = []
        for dec in decisions:
            p = dec["effective"].get(m["id"])
            if p:
                vs.append({"date": dec["meeting"]["date"], "weights": p["weights"], "cash": p["cash"],
                           "currency": {pk["symbol"]: pk["currency"] for pk in p["picks"]}})
        out[m["id"]] = E.run_nav(vs, book, calendar, mode) if vs else None
    return out


LOOKBACK = (("1주", 7), ("1개월", 30), ("3개월", 91), ("6개월", 182))


def lookback_of(weights, catalog, book, last_date):
    """지금 비중을 과거 시점에 샀다면의 수익률(가정) — 기간별."""
    cur_map = {s: catalog.get(s, {}).get("currency") or E.infer_currency(s) for s in weights}
    out = {}
    for label, days in LOOKBACK:
        start = (dt.date.fromisoformat(last_date) - dt.timedelta(days=days)).isoformat()
        r = E.hold_return(weights, cur_map, book, start, last_date)
        out[label] = {"ret": r["ret"], "missing": r["missing"]}
    return out


def personal_views(cur, members, catalog, book, team_nav, last_date, alloc, mem_navs=None):
    """팀원별 현재 개인 포트(직전 제안 포함): 종목·비중·의견·이번 주 수익률·산업/지역 구성."""
    base = team_nav["spans"][-1]["base"] if team_nav["spans"] else None
    out = {}
    for m in members:
        p = cur["effective"].get(m["id"])
        if not p:
            continue
        picks = []
        for pk in p["picks"]:
            s = pk["symbol"]
            info = catalog.get(s, {})
            a = book.value_krw(s, pk["currency"], base) if base else None
            b = book.value_krw(s, pk["currency"], last_date) if last_date else None
            ret = b / a - 1 if a and b else None
            weight = round(p["weights"][s], 2)
            picks.append({"symbol": s, "name": info.get("name", pk["name"]), "weight": weight,
                          "currency": pk["currency"], "opinion": pk.get("opinion", ""), "sector": info.get("sector", "기타"),
                          "region": info.get("region", ""), "asset_class": info.get("asset_class", ""),
                          "in_team": s in cur["weights"],
                          "base_price": book.close_on(s, base) if base else None,
                          "last_price": book.close_on(s, last_date) if last_date else None,
                          "period_ret": ret, "contribution": weight / 100 * ret if ret is not None else None})
        cur_map = {pk["symbol"]: pk["currency"] for pk in p["picks"]}
        lookback = {}
        for label, days in LOOKBACK:
            start = (dt.date.fromisoformat(last_date) - dt.timedelta(days=days)).isoformat()
            r = E.hold_return(p["weights"], cur_map, book, start, last_date)
            lookback[label] = {"ret": r["ret"], "missing": r["missing"]}
            for x in picks:
                x.setdefault("lookback", {})[label] = r["by"].get(x["symbol"])
        picks.sort(key=lambda x: -x["weight"])
        nav = (mem_navs or {}).get(m["id"]) or {"points": []}
        pts = nav["points"]
        out[m["id"]] = {"submitted": p.get("submitted"), "cash": round(p["cash"], 2), "picks": picks, "base": base,
                        "since": pts[0][0] if pts else None,
                        "cum_ret": pts[-1][1] / pts[0][1] - 1 if len(pts) > 1 and pts[0][1] else (0.0 if pts else None),
                        "period_ret": E.period_return(pts, base, last_date) if pts and base else None,
                        "lookback": lookback, "breakdown": alloc(p["weights"], p["cash"])}
    return out


def today_kst():
    return dt.datetime.now(KST).date().isoformat()


def build(team_dir=TEAM_DIR, data_dir=DATA, out_path=None, today=None):
    """today 이후 날짜의 회의는 '예정'으로만 보여 주고 체결하지 않는다 (미리 만든 회의 폴더·제안 접수용)."""
    team_dir, data_dir = Path(team_dir), Path(data_dir)
    warnings = []
    settings = {**E.DEFAULT_SETTINGS, **load_json(team_dir / "settings.json", {})}
    members = load_json(team_dir / "members.json", [])
    holdings = load_json(data_dir / "holdings.json", [])
    prices = load_json(data_dir / "prices.json", {"series": {}})
    book = E.PriceBook(prices.get("series"))
    catalog = build_catalog(holdings)
    model_vs = model_versions(holdings)
    all_meetings = read_meetings(team_dir, members, catalog, warnings)
    classify(catalog, team_dir)
    today = today or today_kst()
    meetings = [m for m in all_meetings if m["date"] <= today]
    upcoming = [{"date": m["date"], "title": m["info"].get("title", ""), "submitted": sorted(m["proposals"])}
                for m in all_meetings if m["date"] > today]
    decisions = decide(meetings, model_vs, settings, warnings, catalog)
    mode = settings.get("execution", "prev_close")

    syms = set(catalog) | {b[1] for b in BENCHMARKS} | {E.fx_symbol(i["currency"]) for i in catalog.values() if i["currency"] != "KRW"}
    calendar = book.calendar(syms)
    last_date = calendar[-1] if calendar else None
    team_vs = [{"date": d["meeting"]["date"], "weights": d["weights"], "cash": d["cash"],
                "currency": {s: catalog.get(s, {}).get("currency", E.infer_currency(s)) for s in d["weights"]}}
               for d in decisions]
    team_nav = E.run_nav(team_vs, book, calendar, mode) if team_vs else {"points": [], "spans": [], "warnings": []}
    model_nav = E.run_nav(model_vs, book, calendar, mode) if model_vs else {"points": [], "spans": [], "warnings": []}
    mem_navs = member_navs(decisions, members, book, calendar, mode)
    warnings += team_nav["warnings"] + model_nav["warnings"]

    start = team_nav["points"][0][0] if team_nav["points"] else (model_nav["points"][0][0] if model_nav["points"] else None)
    bench = {k: E.benchmark_points(book, sym, cur, calendar, start) for k, sym, cur, _ in BENCHMARKS} if start else {}
    series = {"team": team_nav["points"], "model": model_nav["points"], **bench,
              "members": {k: v["points"] for k, v in mem_navs.items() if v}}

    model_now = model_vs[-1] if model_vs else {"weights": {}, "cash": 100.0}
    cur = decisions[-1] if decisions else None
    current = None
    if cur:
        rows = holding_rows(cur, catalog, members, model_now["weights"])
        current = {"meeting": cur["meeting"]["date"], "cash": cur["cash"], "source": cur["source"],
                   "holdings": enrich_current(rows, decisions, team_nav, book, last_date)}

    meetings_out = []
    spans = {s["meeting"]: s for s in team_nav["spans"]}
    for dec in decisions:
        m, sp = dec["meeting"], spans.get(dec["meeting"]["date"], {})
        name = lambda s: catalog.get(s, {}).get("name", s)
        changes = {k: [{**x, "name": name(x["symbol"])} for x in v] for k, v in dec["changes"].items()}
        meetings_out.append({
            "date": m["date"], "title": m["info"].get("title", ""), "note": m["info"].get("note", ""),
            "overrides": m["info"].get("overrides") or {}, "source": dec["source"],
            "submitted": sorted(m["proposals"]), "carried": sorted(set(dec["effective"]) - set(m["proposals"])),
            "base": sp.get("base"), "end": sp.get("end"), "turnover": sp.get("turnover"),
            "changes": changes,
            "dropped": [{**x, "name": name(x["symbol"])} for x in dec["agg"]["dropped"] if x["symbol"] not in dec["weights"]],
            "cut": [{**x, "name": name(x["symbol"]), "votes": dec["agg"]["detail"].get(x["symbol"], {}).get("votes", 0),
                     "to": [name(t) for t in x["to"]]} for x in (dec["cut"] or {}).get("dropped", []) if x["symbol"] not in dec["weights"]],
            "average": {"weights": E.round_weights(dec["agg"]["weights"]), "cash": round(dec["agg"]["cash"], 2)} if dec["cut"] else None,
            "min_votes": dec["agg"].get("min_votes"), "weights": dec["weights"], "cash": dec["cash"],
            "proposals": {mid: [{k: pk[k] for k in ("symbol", "name", "weight", "opinion")} for pk in p["picks"]]
                          for mid, p in m["proposals"].items()},
        })

    weekly = []
    for sp in team_nav["spans"]:
        row = {"meeting": sp["meeting"], "from": sp["base"], "to": sp["end"], "team": sp["ret"],
               "model": E.period_return(model_nav["points"], sp["base"], sp["end"]), "members": {}}
        for k in bench:
            row[k] = E.period_return(bench[k], sp["base"], sp["end"])
        for mid, pts in series["members"].items():
            row["members"][mid] = E.period_return(pts, sp["base"], sp["end"])
        weekly.append(row)

    alloc = lambda w, c: {k: allocation(w, c, catalog, k) for k in ("asset_class", "sector", "region")}
    out = {
        "generated_at": dt.datetime.now().astimezone().isoformat(timespec="seconds"),
        "team_name": settings.get("team_name"), "settings": settings, "members": members,
        "start": start, "last_date": last_date, "model_start": model_nav["points"][0][0] if model_nav["points"] else None,
        "benchmarks": {k: label for k, _, _, label in BENCHMARKS},
        "series": series, "current": current, "meetings": meetings_out, "upcoming": upcoming, "weekly": weekly,
        "model": {"weights": E.round_weights(model_now["weights"]), "cash": round(model_now["cash"], 2)},
        "allocation": {"team": allocation(cur["weights"], cur["cash"], catalog) if cur else {},
                       "model": allocation(model_now["weights"], model_now["cash"], catalog)},
        "breakdown": {"team": alloc(cur["weights"], cur["cash"]) if cur else {},
                      "model": alloc(model_now["weights"], model_now["cash"])},
        "personal": personal_views(cur, members, catalog, book, team_nav, last_date, alloc, mem_navs) if cur else {},
        "lookback": {name: lookback_of(w, catalog, book, last_date) for name, w in
                     (("team", cur["weights"] if cur else {}), ("model", model_now["weights"]))} if last_date else {},
        "catalog": catalog, "warnings": sorted(set(warnings)),
    }
    save_json(out_path or data_dir / "team.json", out)
    return out


# ---------------------------------------------------------------- 보조 명령

def team_symbols(team_dir=TEAM_DIR):
    """시세 수집 대상: 팀원 제안에 나온 모든 심볼 {symbol: currency}."""
    out = {}
    for f in (Path(team_dir) / "meetings").glob("*/*.csv"):
        if f.stem.startswith("_"):
            continue
        try:
            for p in E.parse_proposal_csv(E.decode_text(f.read_bytes())):
                out[p["symbol"]] = p["currency"]
        except ValueError:
            continue
    for f in (Path(team_dir) / "meetings").glob("*/meeting.json"):
        for s in (load_json(f, {}).get("overrides") or {}):
            sym = E.normalize_symbol(s)
            out.setdefault(sym, E.infer_currency(sym))
    return out


def write_csv(path, picks):
    buf = io.StringIO()
    w = csv.writer(buf, lineterminator="\n")
    w.writerow(CSV_HEADER)
    for p in picks:
        w.writerow([p.get(k, "") for k in CSV_HEADER])
    Path(path).parent.mkdir(parents=True, exist_ok=True)
    Path(path).write_text(buf.getvalue(), encoding="utf-8")


def new_meeting(date, team_dir=TEAM_DIR, data_dir=DATA):
    if not E.DATE_RE.match(date):
        raise SystemExit("날짜는 YYYY-MM-DD 형식입니다")
    folder = Path(team_dir) / "meetings" / date
    folder.mkdir(parents=True, exist_ok=True)
    team = load_json(Path(data_dir) / "team.json", {})
    cur = (team.get("current") or {}).get("holdings")
    if cur:
        picks = [{**r, "opinion": ""} for r in cur]
    else:
        picks = [{"symbol": h["symbol"], "name": h["name"], "asset_class": h.get("asset_class", ""),
                  "currency": h.get("currency", ""), "weight": h.get("target_weight"), "opinion": ""}
                 for h in load_json(Path(data_dir) / "holdings.json", []) if h.get("status") != "편출"]
    write_csv(folder / "_template.csv", picks)
    if not (folder / "meeting.json").exists():
        save_json(folder / "meeting.json", {"title": f"{date} 포트폴리오 회의", "note": "", "overrides": {}})
    print(f"만들었습니다: {folder}\n  _template.csv 를 '<팀원id>.csv' 로 복사해 비중·의견을 고치세요.")


ISSUE_FIELDS = {"팀원 ID": "member", "회의일": "date", "종목 제안": "picks"}


def parse_issue(body, author, members):
    """GitHub 이슈 양식 본문 → (member_id, date, picks). 줄 형식: 심볼 | 비중 | 종목명 | 의견"""
    sections, key = {}, None
    for line in body.splitlines():
        h = re.match(r"^###\s+(.+?)\s*$", line)
        if h:
            key = ISSUE_FIELDS.get(h.group(1).strip())
            sections[key] = []
        elif key:
            sections[key].append(line)
    get = lambda k: "\n".join(sections.get(k, [])).strip()
    member = get("member").strip()
    if not member or member == "_No response_":
        member = next((m["id"] for m in members if m.get("github", "").lower() == (author or "").lower()), "")
    info = next((m for m in members if m["id"] == member), None)
    if not info:
        raise ValueError(f"members.json 에 없는 팀원 id 입니다: '{member}'")
    if not info.get("github"):
        raise ValueError(f"'{member}' 의 GitHub 계정이 members.json 에 없습니다. 팀장이 github 칸을 채워야 이슈로 제안할 수 있습니다")
    if info["github"].lower() != (author or "").lower():
        raise ValueError(f"'{member}' 는 GitHub 계정 {info['github']} 만 제안할 수 있습니다")
    date = get("date")
    if not E.DATE_RE.match(date):
        raise ValueError(f"회의일은 YYYY-MM-DD 형식이어야 합니다: '{date}'")
    rows = [["symbol", "weight", "name", "opinion"]]
    for line in get("picks").splitlines():
        line = line.strip()
        if not line or line.startswith(("#", "```", "_No response")) or line.lower().startswith(("symbol", "심볼")):
            continue
        parts = [p.strip() for p in re.split(r"\s*[|\t]\s*", line, maxsplit=3)]
        rows.append(parts + [""] * (4 - len(parts)))
    buf = io.StringIO()
    csv.writer(buf, lineterminator="\n").writerows(rows)
    picks = E.parse_proposal_csv(buf.getvalue())
    if not picks:
        raise ValueError("종목이 하나도 없습니다")
    return member, date, picks


def forget_previous_issue_file(issue, path, today, index_path=None):
    """같은 이슈를 고쳐 회의일·팀원이 바뀌면, 아직 지나지 않은 회의의 이전 제안 파일을 지운다."""
    if not issue:
        return
    index_path = Path(index_path or ISSUE_INDEX)
    index = load_json(index_path, {})
    old = index.get(str(issue))
    if old and old != path.relative_to(ROOT).as_posix():
        old_path = ROOT / old
        if old_path.exists() and old_path.parent.name >= today:
            old_path.unlink()
            print(f"이전 제안 파일 삭제: {old}")
    index[str(issue)] = path.relative_to(ROOT).as_posix()
    save_json(index_path, index)


def main(argv=None):
    ap = argparse.ArgumentParser(description="팀 포트폴리오 도구")
    sub = ap.add_subparsers(dest="cmd", required=True)
    b = sub.add_parser("build")
    b.add_argument("--team-dir", default=str(TEAM_DIR))
    b.add_argument("--data-dir", default=str(DATA))
    b.add_argument("--out")
    n = sub.add_parser("new-meeting")
    n.add_argument("date")
    pi = sub.add_parser("parse-issue")
    pi.add_argument("--body-file", required=True)
    pi.add_argument("--author", default="")
    pi.add_argument("--issue", default="", help="이슈 번호 (이슈를 고쳐 회의일이 바뀌면 이전 파일을 지움)")
    args = ap.parse_args(argv)

    if args.cmd == "build":
        out = build(args.team_dir, args.data_dir, args.out)
        cur = out["current"]
        print(f"팀 포트폴리오: 회의 {len(out['meetings'])}회 · 보유 {len(cur['holdings']) if cur else 0}종목 · 시세 기준 {out['last_date']}")
        for w in out["warnings"]:
            print(f"  ! {w}")
        return 0
    if args.cmd == "new-meeting":
        new_meeting(args.date)
        return 0
    members = load_json(TEAM_DIR / "members.json", [])
    try:
        member, date, picks = parse_issue(Path(args.body_file).read_text(encoding="utf-8"), args.author, members)
    except ValueError as e:
        print(f"ERROR: {e}")
        return 1
    today = today_kst()
    if date < today:
        print(f"ERROR: 지난 회의({date})에는 제안할 수 없습니다. 지난 수익률이 바뀌기 때문입니다. 다음 회의일로 다시 내 주세요.")
        return 1
    if date > (dt.date.fromisoformat(today) + dt.timedelta(days=MAX_DAYS_AHEAD)).isoformat():
        print(f"ERROR: 회의일({date})이 너무 먼 미래입니다. {MAX_DAYS_AHEAD}일 안의 회의일을 적어 주세요.")
        return 1
    path = TEAM_DIR / "meetings" / date / f"{member}.csv"
    forget_previous_issue_file(args.issue, path, today)
    write_csv(path, picks)
    print(f"OK: {path.relative_to(ROOT).as_posix()} ({len(picks)}종목, 비중 합 {sum(p['weight'] for p in picks):g}%)")
    return 0


if __name__ == "__main__":
    sys.exit(main())
