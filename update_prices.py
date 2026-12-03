# -*- coding: utf-8 -*-
"""
포트폴리오 시세 업데이트 (yfinance)

  - data/holdings.json 의 모든 종목 + 벤치마크(코스피, S&P 500) + 환율(USDKRW 등) 일별 종가 수집
  - 편입가를 비워 둔 종목은 "편입일 종가(장중이면 직전 종가)"를 한 번 계산해 고정 (data/prices.json 의 entry_auto)
  - 편출(매도) 종목의 편출가도 같은 방식으로 고정 (exit_auto)

사용법
  python update_prices.py            # 전체 업데이트
  python update_prices.py --symbol 005930.KS   # 한 종목만
"""
import sys, json, argparse, time
import datetime as dt
from pathlib import Path

if sys.stdout and hasattr(sys.stdout, "reconfigure"):
    try:
        sys.stdout.reconfigure(encoding="utf-8")
    except Exception:
        pass

ROOT = Path(__file__).resolve().parent
DATA = ROOT / "data"
F_HOLD = DATA / "holdings.json"
F_PRICES = DATA / "prices.json"
F_META = DATA / "meta.json"
F_CONFIG = ROOT / "config.json"

DEFAULT_BENCHMARKS = {"^KS11": "코스피", "^GSPC": "S&P 500"}
HISTORY_PAD_DAYS = 120   # 편입일 이전 구간도 상세 차트에 보이도록 여유분
MIN_HISTORY_DAYS = 400   # 최소 1년치는 확보


def load_json(path, default):
    if not path.exists():
        return default
    try:
        with open(path, "r", encoding="utf-8") as f:
            return json.load(f)
    except Exception:
        return default


def save_json(path, obj):
    path.parent.mkdir(exist_ok=True)
    tmp = path.with_suffix(".tmp")
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(obj, f, ensure_ascii=False, indent=1)
    tmp.replace(path)


def fx_symbol(currency):
    return f"{currency}KRW=X"


def parse_date(s):
    try:
        return dt.date.fromisoformat(str(s)[:10])
    except Exception:
        return None


def fetch_history(yf, symbol, start):
    h = yf.Ticker(symbol).history(start=start.isoformat(), auto_adjust=False)
    if h is None or len(h) == 0:
        return []
    h = h.dropna(subset=["Close"])
    return [[idx.strftime("%Y-%m-%d"), round(float(c), 4)] for idx, c in h["Close"].items()]


def close_on_or_before(history, date_str):
    """date_str 당일 또는 직전 거래일 종가. 그보다 이른 데이터가 없으면 이후 첫 종가."""
    best = None
    for d, c in history:
        if d <= date_str:
            best = (d, c)
        else:
            break
    if best is None and history:
        best = tuple(history[0])
    return best


def freeze_points(holdings, series, prev, kind):
    """entry_auto / exit_auto 계산. 날짜·심볼이 바뀌지 않았으면 이전 값을 유지."""
    out = {}
    old = prev.get(kind, {})
    for h in holdings:
        if kind == "entry_auto":
            if h.get("entry_price") not in (None, ""):
                continue
            date = h.get("entry_date")
        else:
            if h.get("status") != "편출" or h.get("exit_price") not in (None, ""):
                continue
            date = h.get("exit_date")
        sym = h.get("symbol")
        if not date or not sym:
            continue
        keep = old.get(h["id"])
        if keep and keep.get("date") == date and keep.get("symbol") == sym:
            out[h["id"]] = keep
            continue
        hist = series.get(sym, {}).get("history") or []
        point = close_on_or_before(hist, date)
        if not point:
            continue
        rec = {"date": date, "symbol": sym, "price": point[1], "price_date": point[0]}
        cur = (h.get("currency") or "KRW").upper()
        if cur != "KRW":
            fx_hist = series.get(fx_symbol(cur), {}).get("history") or []
            fx_point = close_on_or_before(fx_hist, date)
            if fx_point:
                rec["fx"] = fx_point[1]
        out[h["id"]] = rec
    return out


def load_team_symbols():
    """팀원 제안에 나온 심볼도 함께 수집 {symbol: currency}."""
    try:
        import team_tool
        return team_tool.team_symbols()
    except Exception as e:  # 팀 폴더가 없거나 형식 오류여도 기존 시세 수집은 계속
        print(f"  ! 팀 제안 심볼 읽기 실패: {e}")
        return {}


def team_meeting_dates():
    root = ROOT / "team" / "meetings"
    return [d for d in (parse_date(p.name) for p in root.glob("*") if p.is_dir()) if d] if root.exists() else []


def rebuild_team(log):
    """시세가 바뀌었으니 팀 포트폴리오 가상 수익률(data/team.json)도 다시 계산."""
    try:
        import team_tool
        out = team_tool.build()
        log(f"팀 포트폴리오 계산 완료 (회의 {len(out['meetings'])}회, 경고 {len(out['warnings'])}건)")
    except Exception as e:
        print(f"  ! 팀 포트폴리오 계산 실패: {e}")


def main():
    ap = argparse.ArgumentParser()
    ap.add_argument("--symbol", help="이 심볼만 업데이트")
    ap.add_argument("--quiet", action="store_true")
    args = ap.parse_args()

    def log(msg):
        if not args.quiet:
            print(msg)

    started = time.time()
    meta = load_json(F_META, {})
    meta.update({"status": "running", "started_at": dt.datetime.now().astimezone().isoformat(timespec="seconds")})
    save_json(F_META, meta)

    try:
        import yfinance as yf
    except ImportError:
        meta.update({"status": "error", "message": "yfinance 가 설치되어 있지 않습니다. pip install yfinance"})
        save_json(F_META, meta)
        log(meta["message"])
        return 1

    cfg = load_json(F_CONFIG, {})
    holdings = load_json(F_HOLD, [])
    prev = load_json(F_PRICES, {"series": {}, "entry_auto": {}, "exit_auto": {}})
    series = dict(prev.get("series", {}))

    benchmarks = cfg.get("benchmarks") or DEFAULT_BENCHMARKS
    team_syms = load_team_symbols()
    currencies = {(h.get("currency") or "KRW").upper() for h in holdings} | set(team_syms.values())
    symbols = {h["symbol"] for h in holdings if h.get("symbol")} | set(team_syms)
    symbols |= set(benchmarks.keys())
    symbols |= {fx_symbol(c) for c in currencies if c != "KRW"}
    if args.symbol:
        targets = {args.symbol}
        for h in holdings:
            if h.get("symbol") == args.symbol and (h.get("currency") or "KRW").upper() != "KRW":
                targets.add(fx_symbol(h["currency"].upper()))
    else:
        targets = symbols

    dates = [parse_date(h.get("entry_date")) for h in holdings] + team_meeting_dates()
    dates = [d for d in dates if d]
    today = dt.date.today()
    earliest = min(dates) if dates else today
    start = min(earliest - dt.timedelta(days=HISTORY_PAD_DAYS), today - dt.timedelta(days=MIN_HISTORY_DAYS))

    errors = []
    for sym in sorted(targets):
        try:
            hist = fetch_history(yf, sym, start)
            if not hist:
                raise ValueError("시세 없음 (심볼 확인 필요)")
            series[sym] = {
                "history": hist,
                "last": hist[-1][1], "last_date": hist[-1][0],
                "prev": hist[-2][1] if len(hist) >= 2 else None,
                "fetched_at": dt.datetime.now().astimezone().isoformat(timespec="seconds"),
            }
            log(f"  ✓ {sym}  {hist[-1][0]}  {hist[-1][1]:,}")
        except Exception as e:
            errors.append({"symbol": sym, "error": str(e)[:200]})
            log(f"  ✗ {sym}  {e}")

    # 더 이상 쓰지 않는 심볼은 정리
    series = {k: v for k, v in series.items() if k in symbols}

    prices = {
        "series": series,
        "entry_auto": freeze_points(holdings, series, prev, "entry_auto"),
        "exit_auto": freeze_points(holdings, series, prev, "exit_auto"),
        "benchmarks": benchmarks,
    }
    save_json(F_PRICES, prices)

    ok = len(targets) - len(errors)
    meta.update({
        "status": "done" if not errors else "partial",
        "last_update": dt.datetime.now().astimezone().isoformat(timespec="seconds"),
        "message": f"시세 {ok}/{len(targets)}개 업데이트" + (f" · 실패 {len(errors)}개" if errors else ""),
        "errors": errors,
        "duration_sec": round(time.time() - started, 1),
    })
    save_json(F_META, meta)
    log(meta["message"])
    rebuild_team(log)
    return 0


if __name__ == "__main__":
    sys.exit(main())
