# -*- coding: utf-8 -*-
"""
팀 포트폴리오 엔진 (표준 라이브러리만 사용, 화면·파일과 분리된 계산)

  - 팀원 제안 읽기(CSV) → 팀원별 비중 정리
  - 제안 통합: 팀원 비중의 평균 → 최소 득표·최소 비중 필터 → 최대 비중 제한 → 회의 결정(overrides)
  - 주간 리밸런싱 가상 수익률: 회의마다 목표 비중으로 다시 맞추고, 그 사이에는 가격대로 비중이 흘러감(NAV 100 시작)
  - 체결가: 회의일 직전 거래일 종가(prev_close, 기본) 또는 회의일 종가(same_day)
"""
import bisect
import csv
import io
import re

CASH = "현금"
KR_SUFFIXES = (".KS", ".KQ")
ASSET_CLASSES = ("현금성 자산", "국내주식", "해외주식", "ETF")
DEFAULT_SETTINGS = {
    "team_name": "팀 포트폴리오",
    "min_votes": 2,            # 이 인원 이상이 고른 종목만 편입 (제안한 팀원이 더 적으면 그 인원으로 낮춤)
    "min_weight": 0.5,         # 평균 비중이 이보다 작으면 제외(%)
    "max_weight": None,        # 한 종목 최대 비중(%), None 이면 제한 없음
    "carry_over_missing": True,  # 이번 주 제안을 안 낸 팀원은 직전 제안을 그대로 반영
    "execution": "prev_close",   # prev_close: 회의일 직전 거래일 종가 / same_day: 회의일 종가(장중이면 직전)
}
HEADER_ALIASES = {
    "symbol": "symbol", "심볼": "symbol", "티커": "symbol", "종목코드": "symbol",
    "name": "name", "종목명": "name", "종목": "name",
    "asset_class": "asset_class", "자산군": "asset_class",
    "currency": "currency", "통화": "currency",
    "weight": "weight", "비중": "weight", "비중(%)": "weight", "목표비중": "weight",
    "opinion": "opinion", "의견": "opinion", "이유": "opinion", "선정이유": "opinion",
}
DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")


# ---------------------------------------------------------------- 종목 정보

def normalize_symbol(raw):
    s = str(raw or "").strip().upper()
    if re.fullmatch(r"\d{6}", s):
        s += ".KS"
    return s


def infer_currency(symbol):
    return "KRW" if symbol.upper().endswith(KR_SUFFIXES) else "USD"


def infer_asset_class(currency):
    return "국내주식" if currency == "KRW" else "해외주식"


def fx_symbol(currency):
    return f"{currency}KRW=X"


# ---------------------------------------------------------------- 제안 읽기

def decode_text(raw):
    """GitHub 편집기(UTF-8)와 엑셀(CP949) 저장 파일을 모두 읽는다."""
    for enc in ("utf-8-sig", "cp949"):
        try:
            return raw.decode(enc)
        except UnicodeDecodeError:
            continue
    raise ValueError("파일 인코딩을 읽을 수 없습니다 (UTF-8로 저장하세요)")


def parse_proposal_csv(text):
    """CSV 텍스트 → 종목 목록. 형식 오류는 ValueError."""
    reader = csv.reader(io.StringIO(text))
    rows = [r for r in reader if any(c.strip() for c in r)]
    if not rows:
        return []
    keys = [HEADER_ALIASES.get(h.strip().lower(), HEADER_ALIASES.get(h.strip())) for h in rows[0]]
    if "symbol" not in keys or "weight" not in keys:
        raise ValueError("첫 줄에 symbol, weight 열이 필요합니다")
    picks, seen = [], set()
    for line_no, row in enumerate(rows[1:], 2):
        rec = {k: (row[i].strip() if i < len(row) else "") for i, k in enumerate(keys) if k}
        sym = normalize_symbol(rec.get("symbol"))
        if not sym or sym.startswith("#"):
            continue
        if sym in seen:
            raise ValueError(f"{line_no}행: {sym} 이 두 번 나옵니다")
        seen.add(sym)
        try:
            weight = float(str(rec.get("weight", "")).replace("%", "").replace(",", "") or "nan")
        except ValueError:
            raise ValueError(f"{line_no}행: 비중이 숫자가 아닙니다 ({rec.get('weight')})")
        if not (0 <= weight <= 100):
            raise ValueError(f"{line_no}행: 비중은 0~100 사이여야 합니다")
        if weight == 0:
            continue
        cur = (rec.get("currency") or infer_currency(sym)).upper()[:3]
        picks.append({
            "symbol": sym, "name": rec.get("name") or sym, "currency": cur,
            "asset_class": rec.get("asset_class") or "", "weight": weight,
            "opinion": rec.get("opinion", ""),
        })
    return picks


def proposal_weights(picks):
    """종목 비중 합이 100을 넘으면 100으로 줄이고, 모자라면 나머지는 현금."""
    total = sum(p["weight"] for p in picks)
    scale = 100.0 / total if total > 100 else 1.0
    weights = {p["symbol"]: p["weight"] * scale for p in picks}
    return weights, max(0.0, 100.0 - sum(weights.values()))


# ---------------------------------------------------------------- 통합

def _redistribute(weights, target_total):
    total = sum(weights.values())
    if total <= 0:
        return dict(weights)
    return {s: w * target_total / total for s, w in weights.items()}


def cap_weights(weights, cap):
    """한 종목이 cap 을 넘지 않게 자르고, 남는 비중은 나머지 종목에 비례 배분."""
    if not cap or not weights:
        return dict(weights)
    total = sum(weights.values())
    out, fixed = dict(weights), set()
    for _ in range(len(out)):
        over = [s for s, w in out.items() if w > cap + 1e-9 and s not in fixed]
        if not over:
            break
        fixed.update(over)
        free = {s: w for s, w in out.items() if s not in fixed}
        remain = total - cap * len(fixed)
        out = {**{s: cap for s in fixed}, **_redistribute(free, max(0.0, remain))}
    return out


def aggregate(member_props, settings):
    """
    member_props: {member_id: {"weights": {sym: w}, "cash": c, "picks": [...]}}
    반환: {"weights", "cash", "detail": {sym: {...}}, "dropped": [...]}
    """
    n = len(member_props)
    if not n:
        return {"weights": {}, "cash": 100.0, "detail": {}, "dropped": []}
    symbols = sorted({s for p in member_props.values() for s in p["weights"]})
    detail = {}
    for s in symbols:
        by_member = {m: p["weights"][s] for m, p in member_props.items() if s in p["weights"]}
        opinions = [{"member": m, "text": pk["opinion"]} for m, p in member_props.items()
                    for pk in p["picks"] if pk["symbol"] == s and pk.get("opinion")]
        detail[s] = {"votes": len(by_member), "member_weights": by_member,
                     "avg": sum(by_member.values()) / n, "opinions": opinions,
                     "min": min(by_member.values()), "max": max(by_member.values())}
    cash = sum(p["cash"] for p in member_props.values()) / n
    need = min(int(settings.get("min_votes") or 1), n)
    min_w = float(settings.get("min_weight") or 0)
    kept = {s: d["avg"] for s, d in detail.items() if d["votes"] >= need and d["avg"] >= min_w}
    dropped = [{"symbol": s, "votes": d["votes"], "avg": round(d["avg"], 2),
                "reason": "득표 부족" if d["votes"] < need else "비중 미달"}
               for s, d in detail.items() if s not in kept]
    weights = _redistribute(kept, 100.0 - cash) if kept else {}
    if not kept:
        cash = 100.0
    weights = cap_weights(weights, settings.get("max_weight"))
    return {"weights": weights, "cash": 100.0 - sum(weights.values()), "detail": detail,
            "dropped": sorted(dropped, key=lambda x: (-x["votes"], -x["avg"])), "min_votes": need}


def apply_overrides(weights, cash, overrides):
    """회의에서 정한 비중으로 고정(0 이면 제외). 나머지 종목과 현금은 남은 비중 안에서 비례 조정."""
    if not overrides:
        return dict(weights), cash
    fixed = {}
    for s, w in overrides.items():
        try:
            fixed[normalize_symbol(s)] = float(w)
        except (TypeError, ValueError):
            raise ValueError(f"overrides 의 {s} 비중이 숫자가 아닙니다")
        if not 0 <= fixed[normalize_symbol(s)] <= 100:
            raise ValueError(f"overrides 의 {s} 비중은 0~100 사이여야 합니다")
    if sum(fixed.values()) > 100 + 1e-9:
        raise ValueError("overrides 비중 합이 100%를 넘습니다")
    rest = {s: w for s, w in weights.items() if s not in fixed}
    rest[CASH] = cash
    rest = _redistribute(rest, 100.0 - sum(fixed.values()))
    new_cash = rest.pop(CASH, 0.0)
    out = {**rest, **{s: w for s, w in fixed.items() if w > 0}}
    return out, max(0.0, 100.0 - sum(out.values())) if out else 100.0


def round_weights(weights, digits=2):
    return {s: round(w, digits) for s, w in sorted(weights.items(), key=lambda x: -x[1]) if round(w, digits) > 0}


def diff_versions(prev, cur):
    """직전 팀 비중 → 이번 팀 비중 변화 (편입/편출/확대/축소)."""
    prev, cur = prev or {}, cur or {}
    out = {"added": [], "removed": [], "increased": [], "decreased": []}
    for s in sorted(set(prev) | set(cur)):
        a, b = prev.get(s, 0.0), cur.get(s, 0.0)
        if a == 0 and b > 0:
            out["added"].append({"symbol": s, "weight": b})
        elif a > 0 and b == 0:
            out["removed"].append({"symbol": s, "weight": a})
        elif abs(b - a) >= 0.05:
            out["increased" if b > a else "decreased"].append({"symbol": s, "from": a, "to": b, "delta": round(b - a, 2)})
    for k in out:
        out[k].sort(key=lambda x: -abs(x.get("delta", x.get("weight", 0))))
    return out


# ---------------------------------------------------------------- 압축 (종목 수·지역 비중)

def _largest_remainder(shares, total, step):
    """shares 비율로 total 을 step 단위로 나눈다 (합이 정확히 total)."""
    s = sum(shares.values())
    if s <= 0 or total <= 0:
        return {k: 0.0 for k in shares}
    units = round(total / step)
    raw = {k: v / s * units for k, v in shares.items()}
    out = {k: int(v) for k, v in raw.items()}
    for k in sorted(raw, key=lambda k: (-(raw[k] - out[k]), -shares[k], k))[: units - sum(out.values())]:
        out[k] += 1
    return {k: round(v * step, 6) for k, v in out.items()}


def _pick_by_sector(cands, meta, seats, held=frozenset()):
    """동트(D'Hondt) 방식: 산업별 합산 비중에 비례해 자리를 나누고, 산업 안에서는 비중 큰 종목부터."""
    support, members = {}, {}
    for s, w in cands.items():
        sec = meta[s]["sector"]
        support[sec] = support.get(sec, 0.0) + w
        members.setdefault(sec, []).append(s)
    for sec in members:  # 비중 → 지금 보유 중(불필요한 교체 방지) → ETF 우선(빠진 종목을 함께 담음) → 심볼
        members[sec].sort(key=lambda s: (-round(cands[s], 6), s not in held, not meta[s].get("etf"), s))
    given = {sec: 0 for sec in support}
    for _ in range(min(seats, len(cands))):
        open_ = [sec for sec in support if given[sec] < len(members[sec])]
        best = max(open_, key=lambda sec: (support[sec] / (given[sec] + 1), support[sec], sec))
        given[best] += 1
    return [s for sec in support for s in members[sec][: given[sec]]]


def condense(weights, meta, max_holdings, region_targets=None, step=0.5, held=None):
    """
    팀 평균 비중을 max_holdings 종목으로 압축.
      - region_targets {"해외": 70, "국내": 30}: 지역별 자리 수·비중을 이 비율로 (합이 100이면 현금 0)
      - 지역 안에서 자리는 산업별 합산 비중에 비례(동트), 산업 안에서는 비중 큰 종목부터
      - 빠진 종목 비중은 같은 지역·같은 산업의 남은 종목으로, 그 산업이 통째로 빠지면 지역 전체로 비례 배분
      - 같은 산업 안에서 비중이 같으면 held(직전 팀 보유 종목)를 남겨 불필요한 교체를 막는다
    meta: {sym: {"sector", "region", "etf"}}
    반환: {"weights", "cash", "dropped": [{symbol, weight, sector, region, to}], "regions": {...}}
    """
    stock_total = sum(weights.values())
    targets = dict(region_targets) if region_targets else {"전체": stock_total}
    region_of = (lambda s: meta[s]["region"]) if region_targets else (lambda s: "전체")
    cands = {r: {s: w for s, w in weights.items() if region_of(s) == r} for r in targets}
    stray = [s for s in weights if region_of(s) not in targets]
    if stray:
        raise ValueError(f"지역 비중에 없는 지역의 종목: {', '.join(stray)}")
    live = {r: t for r, t in targets.items() if cands[r] and t > 0}
    for r in set(targets) - set(live):
        if targets[r] > 0:
            live_total = sum(live.values()) or 1
            live = {k: v + targets[r] * v / live_total for k, v in live.items()}
    seats = {r: int(v) for r, v in _largest_remainder(live, max_holdings, 1).items()}
    spare = 0
    for r in sorted(seats, key=lambda r: -live[r]):  # 후보가 모자란 지역의 남는 자리는 다른 지역으로
        seats[r] += spare
        spare = max(0, seats[r] - len(cands[r]))
        seats[r] -= spare

    out, dropped = {}, []
    for r, target in live.items():
        pool = cands[r]
        keep = _pick_by_sector(pool, meta, seats[r], frozenset(held or ()))
        pre = {s: pool[s] for s in keep}
        orphan = 0.0
        for s in pool:
            if s in pre:
                continue
            sec = meta[s]["sector"]
            mates = [k for k in keep if meta[k]["sector"] == sec]
            if mates:
                base = sum(pool[k] for k in mates)
                for k in mates:
                    pre[k] += pool[s] * pool[k] / base
            else:
                orphan += pool[s]
            dropped.append({"symbol": s, "weight": round(pool[s], 2), "sector": sec, "region": r,
                            "to": mates or [f"{r} 전체"]})
        if orphan:
            pre = _redistribute(pre, sum(pre.values()) + orphan)
        out.update(_largest_remainder(pre, target, step))
    weights_out = {s: w for s, w in out.items() if w > 0}
    cash = max(0.0, 100.0 - sum(weights_out.values()))
    regions = {r: round(sum(w for s, w in weights_out.items() if region_of(s) == r), 2) for r in live}
    return {"weights": weights_out, "cash": cash, "dropped": sorted(dropped, key=lambda d: -d["weight"]),
            "regions": regions}


# ---------------------------------------------------------------- 시세

class PriceBook:
    """prices.json 의 series 를 날짜 검색이 빠른 형태로 보관."""

    def __init__(self, series):
        self.dates, self.closes = {}, {}
        for sym, s in (series or {}).items():
            hist = s.get("history") or []
            self.dates[sym] = [d for d, _ in hist]
            self.closes[sym] = [c for _, c in hist]

    def close_on(self, sym, date):
        ds = self.dates.get(sym)
        if not ds:
            return None
        i = bisect.bisect_right(ds, date)
        return self.closes[sym][i - 1] if i else None

    def value_krw(self, sym, currency, date):
        c = self.close_on(sym, date)
        if c is None:
            return None
        if currency == "KRW":
            return c
        fx = self.close_on(fx_symbol(currency), date)
        return c * fx if fx else None

    def calendar(self, symbols):
        out = set()
        for s in symbols:
            out.update(self.dates.get(s, []))
        return sorted(out)


def hold_return(weights, currencies, book, start, end):
    """지금 비중을 start 종가에 사서 end 까지 그대로 들고 있었다면의 원화 수익률(가정).

    start 에 시세가 없는 종목(상장 전 등)은 현금(0%)으로 보고 missing 에 담는다.
    반환: {"ret": 포트 수익률, "by": {종목: 수익률}, "missing": [종목]}
    """
    total, by, missing = 0.0, {}, []
    for sym, w in weights.items():
        cur = currencies.get(sym) or infer_currency(sym)
        a, b = book.value_krw(sym, cur, start), book.value_krw(sym, cur, end)
        if not a or not b or (book.dates.get(sym) or [""])[0] > start:
            missing.append(sym)
            continue
        by[sym] = b / a - 1
        total += w / 100 * by[sym]
    return {"ret": total, "by": by, "missing": sorted(missing)}


def base_date(calendar, meeting_date, mode="prev_close"):
    """체결 기준일: 회의일 직전 거래일(prev_close) 또는 회의일 당일 이전 마지막 거래일(same_day)."""
    i = bisect.bisect_left(calendar, meeting_date) if mode == "prev_close" else bisect.bisect_right(calendar, meeting_date)
    return calendar[i - 1] if i else None


# ---------------------------------------------------------------- 가상 수익률

def run_nav(versions, book, calendar, mode="prev_close", start_nav=100.0):
    """
    versions: [{"date": 회의일, "weights": {sym: %}, "cash": %, "currency": {sym: cur}}] (날짜순)
    반환: {"points": [[date, nav]], "spans": [...], "warnings": [...]}
      spans[k]: base(체결 기준일), end, nav_base, nav_end, ret, turnover, drifted(기간 끝 비중)
    """
    points, spans, warnings = [], [], []
    if not calendar:
        return {"points": points, "spans": spans, "warnings": ["시세 데이터가 없습니다"]}
    bases = [base_date(calendar, v["date"], mode) for v in versions]
    nav, prev_drift = start_nav, None
    for k, v in enumerate(versions):
        b = bases[k]
        if b is None:
            warnings.append(f"{v['date']}: 이전 시세가 없어 건너뜁니다")
            continue
        nxt = next((x for x in bases[k + 1:] if x is not None), None)
        end = nxt if nxt is not None else calendar[-1]
        cur = v.get("currency", {})
        basis, weights, cash = {}, {}, v.get("cash", 0.0)
        for s, w in v["weights"].items():
            val = book.value_krw(s, cur.get(s, infer_currency(s)), b)
            if val:
                basis[s], weights[s] = val, w
            else:
                hint = " (코스닥 종목이면 .KQ 를 붙이세요)" if s.endswith(".KS") else ""
                warnings.append(f"{v['date']}: {s} 시세 없음 → 현금으로 처리{hint}")
                cash += w
        turnover = None
        if prev_drift is not None:
            target = {**weights, CASH: cash}
            keys = set(target) | set(prev_drift)
            turnover = round(sum(abs(target.get(s, 0) - prev_drift.get(s, 0)) for s in keys) / 2, 2)
        if not points:
            points.append([b, round(nav, 6)])
        nav_base = nav
        drift = {**weights, CASH: cash}
        i0, i1 = bisect.bisect_right(calendar, b), bisect.bisect_right(calendar, end)
        for t in calendar[i0:i1]:
            parts = {CASH: cash / 100.0}
            for s, w in weights.items():
                now = book.value_krw(s, cur.get(s, infer_currency(s)), t)
                parts[s] = w / 100.0 * (now / basis[s] if now else 1.0)
            total = sum(parts.values())
            nav = nav_base * total
            points.append([t, round(nav, 6)])
            drift = {s: p / total * 100 for s, p in parts.items()} if total else drift
        prev_drift = drift
        spans.append({"meeting": v["date"], "base": b, "end": end, "basis": basis, "nav_base": round(nav_base, 6),
                      "nav_end": round(nav, 6), "ret": nav / nav_base - 1 if nav_base else None,
                      "turnover": turnover, "drifted": {s: round(w, 2) for s, w in drift.items()}})
    return {"points": points, "spans": spans, "warnings": warnings}


def benchmark_points(book, sym, currency, calendar, start):
    """벤치마크를 start 일 100 으로 맞춘 원화 기준 지수."""
    base = book.value_krw(sym, currency, start)
    if not base:
        return []
    return [[d, round(book.value_krw(sym, currency, d) / base * 100, 6)]
            for d in calendar if d >= start and book.value_krw(sym, currency, d)]


def value_on(points, date):
    """[[date, v]] 에서 date 당일 또는 직전 값."""
    ds = [p[0] for p in points]
    i = bisect.bisect_right(ds, date)
    return points[i - 1][1] if i else None


def period_return(points, start, end):
    a, b = value_on(points, start), value_on(points, end)
    if a is None or b is None or not points or points[0][0] > start:
        return None
    return b / a - 1
