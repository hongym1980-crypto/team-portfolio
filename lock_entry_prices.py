# -*- coding: utf-8 -*-
"""
편입가 고정: 편입가가 비어 있는 종목에 자동 계산된 편입가(편입일 종가, 장중이면 직전 종가)와
편입 환율을 holdings.json 에 직접 적어 넣는다. 이후 수익률은 이 가격 기준으로 추적된다.

  python lock_entry_prices.py
"""
import json, sys
from pathlib import Path

if sys.stdout and hasattr(sys.stdout, "reconfigure"):
    sys.stdout.reconfigure(encoding="utf-8")

ROOT = Path(__file__).resolve().parent
F_HOLD = ROOT / "data" / "holdings.json"
F_PRICES = ROOT / "data" / "prices.json"


def main():
    holdings = json.loads(F_HOLD.read_text(encoding="utf-8"))
    prices = json.loads(F_PRICES.read_text(encoding="utf-8"))
    auto = prices.get("entry_auto", {})
    locked, missing = 0, []
    updated = []
    for h in holdings:
        a = auto.get(h["id"])
        if h.get("entry_price") is None and a:
            h = {**h, "entry_price": a["price"]}
            if h.get("currency", "KRW") != "KRW" and a.get("fx"):
                h["entry_fx"] = a["fx"]
            locked += 1
            print(f"  {h['name']:<28} {a['price']:>14,.2f} {h.get('currency')}  (종가일 {a['price_date']})")
        elif h.get("entry_price") is None:
            missing.append(h["name"])
        updated.append(h)
    tmp = F_HOLD.with_suffix(".tmp")
    tmp.write_text(json.dumps(updated, ensure_ascii=False, indent=1), encoding="utf-8")
    tmp.replace(F_HOLD)
    print(f"편입가 고정 {locked}개" + (f" · 시세 없어 못한 종목: {', '.join(missing)}" if missing else ""))


if __name__ == "__main__":
    main()
