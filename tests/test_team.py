# -*- coding: utf-8 -*-
import json
import sys
from pathlib import Path

import pytest

sys.path.insert(0, str(Path(__file__).resolve().parents[1]))
import team_engine as E  # noqa: E402
import team_tool as T  # noqa: E402

TODAY = "2026-12-31"
D = ["2026-12-01", "2026-12-02", "2026-12-03", "2026-12-04", "2026-12-07", "2026-12-08"]


def series(closes, dates=D):
    return {"history": [[d, c] for d, c in zip(dates, closes)]}


PRICES = {
    "AAA.KS": series([100, 110, 110, 121, 121, 121]),
    "BBB.KS": series([100, 100, 90, 90, 99, 99]),
    "USDX": series([10, 10, 10, 10, 10, 10]),
    "USDKRW=X": series([1000, 1000, 1000, 1100, 1100, 1100]),
    "^KS11": series([1000, 1010, 1020, 1030, 1040, 1050]),
    "^GSPC": series([5000] * 6),
}


# ---------------------------------------------------------------- 제안 읽기

def test_parse_csv_accepts_korean_headers_and_six_digit_codes():
    text = "심볼,종목명,비중,의견\n005930,삼성전자,10%,싸다\nNVDA,NVIDIA,5,\nTSLA,Tesla,0,빼기\n"
    picks = E.parse_proposal_csv(text)
    assert [p["symbol"] for p in picks] == ["005930.KS", "NVDA"]
    assert picks[0]["currency"] == "KRW" and picks[1]["currency"] == "USD"
    assert picks[0]["weight"] == 10 and picks[0]["opinion"] == "싸다"


@pytest.mark.parametrize("text,msg", [
    ("name,weight\nA,1\n", "symbol"),
    ("symbol,weight\nA,abc\n", "숫자"),
    ("symbol,weight\nA,120\n", "0~100"),
    ("symbol,weight\nA,1\nA,2\n", "두 번"),
])
def test_parse_csv_rejects_bad_rows(text, msg):
    with pytest.raises(ValueError, match=msg):
        E.parse_proposal_csv(text)


def test_decode_text_reads_excel_cp949():
    assert "삼성" in E.decode_text("symbol,name\n005930,삼성".encode("cp949"))


def test_proposal_weights_scale_over_100_and_fill_cash_under_100():
    w, cash = E.proposal_weights([{"symbol": "A", "weight": 150}, {"symbol": "B", "weight": 50}])
    assert w == {"A": 75, "B": 25} and cash == 0
    w, cash = E.proposal_weights([{"symbol": "A", "weight": 60}])
    assert w == {"A": 60} and cash == 40


# ---------------------------------------------------------------- 통합

def prop(weights, opinions=None):
    picks = [{"symbol": s, "weight": w, "opinion": (opinions or {}).get(s, "")} for s, w in weights.items()]
    w, cash = E.proposal_weights(picks)
    return {"weights": w, "cash": cash, "picks": picks}


def test_aggregate_averages_and_drops_single_vote_picks():
    props = {"a": prop({"X": 50, "Y": 50}), "b": prop({"X": 70, "Z": 30}), "c": prop({"X": 40, "Y": 60})}
    agg = E.aggregate(props, {"min_votes": 2, "min_weight": 0})
    # 평균: X 53.3, Y 36.7, Z 10(1표 → 제외) → X·Y 를 100으로 다시 맞춤
    assert set(agg["weights"]) == {"X", "Y"}
    assert agg["weights"]["X"] == pytest.approx(53.333 / 90 * 100, rel=1e-3)
    assert sum(agg["weights"].values()) == pytest.approx(100)
    assert agg["dropped"][0]["symbol"] == "Z" and agg["dropped"][0]["reason"] == "득표 부족"
    assert agg["detail"]["X"]["votes"] == 3 and agg["detail"]["X"]["min"] == 40


def test_aggregate_keeps_cash_share_and_lowers_min_votes_for_single_member():
    agg = E.aggregate({"a": prop({"X": 60})}, {"min_votes": 2, "min_weight": 0})
    assert agg["weights"] == {"X": 60} and agg["cash"] == pytest.approx(40)
    assert agg["min_votes"] == 1


def test_cap_weights_redistributes_excess():
    out = E.cap_weights({"A": 70, "B": 20, "C": 10}, 40)
    assert out["A"] == pytest.approx(40)
    assert out["B"] == pytest.approx(40)  # 20 + 30*(2/3)=40 → 다시 잘림 없이 경계
    assert sum(out.values()) == pytest.approx(100)


def test_apply_overrides_fixes_weight_and_scales_rest():
    w, cash = E.apply_overrides({"A": 50, "B": 30}, 20, {"A": 0, "C": 10})
    assert "A" not in w and w["C"] == 10
    assert w["B"] == pytest.approx(30 / 50 * 90)
    assert cash == pytest.approx(20 / 50 * 90)
    with pytest.raises(ValueError):
        E.apply_overrides({}, 100, {"A": 80, "B": 30})


def test_diff_versions_classifies_changes():
    ch = E.diff_versions({"A": 10, "B": 5, "C": 5}, {"A": 12, "C": 5, "D": 3})
    assert [x["symbol"] for x in ch["added"]] == ["D"]
    assert [x["symbol"] for x in ch["removed"]] == ["B"]
    assert ch["increased"][0]["delta"] == 2 and not ch["decreased"]


# ---------------------------------------------------------------- 가상 수익률

def test_run_nav_chain_links_weekly_rebalances():
    book = E.PriceBook(PRICES)
    cal = book.calendar(PRICES)
    versions = [
        {"date": "2026-12-02", "weights": {"AAA.KS": 50, "BBB.KS": 50}, "cash": 0},  # 기준일 12-01
        {"date": "2026-12-04", "weights": {"BBB.KS": 100}, "cash": 0},             # 기준일 12-03
    ]
    nav = E.run_nav(versions, book, cal)
    pts = dict(nav["points"])
    assert pts["2026-12-01"] == 100
    assert pts["2026-12-02"] == pytest.approx(105)          # A +10%, B 0%
    assert pts["2026-12-03"] == pytest.approx(100)          # A +10%, B −10%
    assert pts["2026-12-07"] == pytest.approx(110)          # 12-03 이후 B 100%: 90 → 99 (+10%)
    s0, s1 = nav["spans"]
    assert (s0["base"], s0["end"]) == ("2026-12-01", "2026-12-03")
    assert s0["ret"] == pytest.approx(0.0)
    assert s0["drifted"]["AAA.KS"] == pytest.approx(55)
    assert s1["turnover"] == pytest.approx(55)               # A 55% → 0, B 45% → 100
    assert s1["ret"] == pytest.approx(0.10)


def test_run_nav_converts_usd_to_krw_and_treats_missing_symbol_as_cash():
    book = E.PriceBook(PRICES)
    cal = book.calendar(PRICES)
    v = [{"date": "2026-12-02", "weights": {"USDX": 50, "NOPE": 50}, "cash": 0, "currency": {"USDX": "USD"}}]
    nav = E.run_nav(v, book, cal)
    assert dict(nav["points"])["2026-12-04"] == pytest.approx(100 * (0.5 * 1.1 + 0.5))  # 환율 +10%
    assert any("NOPE" in w for w in nav["warnings"])


def test_same_day_execution_uses_meeting_close():
    cal = E.PriceBook(PRICES).calendar(PRICES)
    assert E.base_date(cal, "2026-12-02", "prev_close") == "2026-12-01"
    assert E.base_date(cal, "2026-12-02", "same_day") == "2026-12-02"
    assert E.base_date(cal, "2026-12-05", "prev_close") == "2026-12-04"  # 토요일 회의
    assert E.base_date(cal, "2026-11-01") is None


def test_period_return_requires_series_to_cover_start():
    pts = [["2026-12-02", 100], ["2026-12-03", 110]]
    assert E.period_return(pts, "2026-12-02", "2026-12-03") == pytest.approx(0.1)
    assert E.period_return(pts, "2026-12-01", "2026-12-03") is None


# ---------------------------------------------------------------- 전체 빌드

def write(path, text):
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(text, encoding="utf-8")


@pytest.fixture
def workspace(tmp_path):
    team, data = tmp_path / "team", tmp_path / "data"
    write(team / "members.json", json.dumps([{"id": "a", "name": "A"}, {"id": "b", "name": "B"}]))
    write(team / "settings.json", json.dumps({"min_votes": 2, "min_weight": 0, "max_weight": None}))
    write(data / "holdings.json", json.dumps([
        {"id": "1", "name": "에이", "symbol": "AAA.KS", "currency": "KRW", "asset_class": "국내주식",
         "target_weight": 60, "entry_date": "2026-12-02", "status": "보유"},
        {"id": "2", "name": "달러", "symbol": "USDX", "currency": "USD", "asset_class": "해외주식",
         "target_weight": 40, "entry_date": "2026-12-02", "status": "보유"},
    ]))
    write(data / "prices.json", json.dumps({"series": PRICES}))
    write(team / "meetings" / "2026-12-02" / "meeting.json", json.dumps({"title": "킥오프"}))
    m2 = team / "meetings" / "2026-12-04"
    write(m2 / "a.csv", "symbol,name,weight,opinion\nAAA.KS,에이,50,계속\nBBB.KS,비,50,반등\n")
    write(m2 / "b.csv", "symbol,weight\nBBB.KS,100\n")
    write(m2 / "_template.csv", "symbol,weight\nAAA.KS,100\n")
    write(m2 / "zzz.csv", "symbol,weight\nAAA.KS,100\n")
    return team, data


def test_build_seeds_from_model_then_integrates_proposals(workspace):
    team, data = workspace
    out = T.build(team, data, today=TODAY)
    m1, m2 = out["meetings"]
    assert m1["source"] == "model" and m1["weights"] == {"AAA.KS": 60, "USDX": 40}
    assert m2["source"] == "proposals" and m2["submitted"] == ["a", "b"]
    assert m2["weights"] == {"BBB.KS": 100}                 # AAA 는 1표라 제외
    assert [x["symbol"] for x in m2["changes"]["added"]] == ["BBB.KS"]
    assert {x["symbol"] for x in m2["changes"]["removed"]} == {"AAA.KS", "USDX"}
    assert m2["dropped"][0]["symbol"] == "AAA.KS"
    assert any("zzz.csv" in w for w in out["warnings"])
    assert out["current"]["holdings"][0]["opinions"] == [{"member": "a", "text": "반등"}]
    assert out["current"]["holdings"][0]["entry_base"] == "2026-12-03"
    assert out["series"]["model"][0] == ["2026-12-01", 100.0]
    assert set(out["series"]["members"]) == {"a", "b"}
    assert out["weekly"][1]["team"] == pytest.approx(0.10)
    assert out["allocation"]["team"] == {"국내주식": 100}
    assert (data / "team.json").exists()


def test_build_carries_over_missing_member_proposal(workspace):
    team, data = workspace
    write(team / "meetings" / "2026-12-08" / "a.csv", "symbol,weight\nBBB.KS,40\nAAA.KS,60\n")
    out = T.build(team, data, today=TODAY)
    m3 = out["meetings"][-1]
    assert m3["submitted"] == ["a"] and m3["carried"] == ["b"]
    # b 는 직전 제안(BBB 100) 유지. 평균 BBB 70 · AAA 30(1표 → 제외), 현금 0 → BBB 를 100으로
    assert m3["weights"] == {"BBB.KS": 100} and m3["cash"] == 0


def test_parse_issue_body():
    body = ("### 팀원 ID\n\n_No response_\n\n### 회의일\n\n2026-12-04\n\n### 종목 제안\n\n"
            "```\n심볼 | 비중 | 종목명 | 의견\n005930 | 10 | 삼성전자 | HBM 회복\nNVDA | 5\n```\n")
    member, date, picks = T.parse_issue(body, "Kim-Dev", [{"id": "kim", "github": "kim-dev"}])
    assert (member, date) == ("kim", "2026-12-04")
    assert picks[0]["symbol"] == "005930.KS" and picks[0]["opinion"] == "HBM 회복"
    with pytest.raises(ValueError, match="팀원"):
        T.parse_issue(body, "nobody", [])
    impersonate = body.replace("_No response_", "kim")
    with pytest.raises(ValueError, match="GitHub 계정"):
        T.parse_issue(impersonate, "someone-else", [{"id": "kim", "github": "kim-dev"}])


def test_new_meeting_creates_template_from_current_team(workspace, monkeypatch):
    team, data = workspace
    T.build(team, data, today=TODAY)
    T.new_meeting("2026-12-11", team, data)
    folder = team / "meetings" / "2026-12-11"
    picks = E.parse_proposal_csv((folder / "_template.csv").read_text(encoding="utf-8"))
    assert [p["symbol"] for p in picks] == ["BBB.KS"]
    assert json.loads((folder / "meeting.json").read_text(encoding="utf-8"))["overrides"] == {}
    out = T.build(team, data, today=TODAY)                               # 양식 파일은 제안으로 세지 않음
    assert out["meetings"][-1]["submitted"] == []


def test_team_symbols_collects_proposals_and_overrides(workspace):
    team, _ = workspace
    write(team / "meetings" / "2026-12-04" / "meeting.json", json.dumps({"overrides": {"005930": 3}}))
    syms = T.team_symbols(team)
    assert syms["BBB.KS"] == "KRW" and syms["005930.KS"] == "KRW" and "AAA.KS" in syms


def test_future_meeting_is_listed_as_upcoming_not_executed(workspace):
    team, data = workspace
    write(team / "meetings" / "2026-12-11" / "a.csv", "symbol,weight\nAAA.KS,100\n")
    out = T.build(team, data, today="2026-12-10")
    assert [m["date"] for m in out["meetings"]] == ["2026-12-02", "2026-12-04"]
    assert out["upcoming"] == [{"date": "2026-12-11", "title": "", "submitted": ["a"]}]
    assert out["current"]["meeting"] == "2026-12-04"


def test_empty_proposal_is_skipped_with_warning(workspace):
    team, data = workspace
    write(team / "meetings" / "2026-12-08" / "a.csv", "symbol,weight\n")
    out = T.build(team, data, today=TODAY)
    assert out["meetings"][-1]["submitted"] == []
    assert any("종목이 없어" in w for w in out["warnings"])


@pytest.mark.parametrize("bad", [{"A": -10}, {"A": 120}, {"A": None}, {"A": "x"}])
def test_apply_overrides_rejects_invalid_values(bad):
    with pytest.raises(ValueError):
        E.apply_overrides({"B": 100}, 0, bad)


def test_override_only_symbol_gets_catalog_entry(workspace):
    team, data = workspace
    write(team / "meetings" / "2026-12-04" / "meeting.json", json.dumps({"overrides": {"USDX": 10}}))
    out = T.build(team, data, today=TODAY)
    assert out["meetings"][-1]["weights"]["USDX"] == 10
    assert out["catalog"]["USDX"]["currency"] == "USD"
    assert not any("USDX" in w for w in out["warnings"])


def test_parse_issue_requires_registered_github_account():
    body = "### 팀원 ID\n\nlee\n\n### 회의일\n\n2026-12-04\n\n### 종목 제안\n\nVOO | 10\n"
    with pytest.raises(ValueError, match="GitHub 계정이 members.json 에 없습니다"):
        T.parse_issue(body, "anyone", [{"id": "lee", "github": ""}])


def test_edited_issue_removes_previous_upcoming_file(tmp_path, monkeypatch):
    monkeypatch.setattr(T, "ROOT", tmp_path)
    old = tmp_path / "team" / "meetings" / "2026-12-04" / "a.csv"
    write(old, "symbol,weight\nA,1\n")
    index = tmp_path / "team" / "issues.json"
    write(index, json.dumps({"7": "team/meetings/2026-12-04/a.csv"}))
    new = tmp_path / "team" / "meetings" / "2026-12-11" / "a.csv"
    T.forget_previous_issue_file("7", new, "2026-12-01", index)
    assert not old.exists()
    assert json.loads(index.read_text(encoding="utf-8"))["7"] == "team/meetings/2026-12-11/a.csv"


# ---------------------------------------------------------------- 압축

META = {
    "N": {"sector": "반도체", "region": "해외"}, "S": {"sector": "반도체", "region": "해외", "etf": True},
    "A": {"sector": "반도체", "region": "해외"}, "G": {"sector": "플랫폼", "region": "해외"},
    "T": {"sector": "모빌리티", "region": "해외"}, "K1": {"sector": "반도체", "region": "국내"},
    "K2": {"sector": "금융", "region": "국내"},
}


def test_condense_splits_regions_and_keeps_sector_tilt():
    w = {"N": 30, "S": 10, "A": 10, "G": 20, "T": 10, "K1": 12, "K2": 8}
    out = E.condense(w, META, 4, {"해외": 70, "국내": 30}, step=0.5)
    assert out["regions"] == {"해외": 70, "국내": 30}
    assert out["cash"] == 0
    # 해외 3자리: 반도체 50 → 2자리, 플랫폼 20 → 1자리. 동률 S·A 중 ETF(S) 우선
    assert set(out["weights"]) == {"N", "S", "G", "K1"}
    dropped = {d["symbol"]: d for d in out["dropped"]}
    assert dropped["A"]["to"] == ["N", "S"] and dropped["T"]["to"] == ["해외 전체"]
    assert dropped["K2"]["to"] == ["국내 전체"]
    assert out["weights"]["K1"] == 30
    assert sum(out["weights"].values()) == pytest.approx(100)
    assert all(v * 2 == int(v * 2) for v in out["weights"].values())   # 0.5% 단위


def test_condense_without_regions_keeps_cash_and_count():
    out = E.condense({"N": 40, "G": 30, "T": 20}, META, 2)
    assert set(out["weights"]) == {"N", "G"} and sum(out["weights"].values()) == pytest.approx(90)
    assert out["cash"] == pytest.approx(10)


def test_condense_moves_unused_seats_to_other_region():
    out = E.condense({"N": 50, "G": 30, "K1": 20}, META, 5, {"해외": 70, "국내": 30})
    assert set(out["weights"]) == {"N", "G", "K1"} and out["dropped"] == []


def test_hold_return_counts_unlisted_as_cash():
    book = E.PriceBook({
        "AAA": {"history": [["2026-01-01", 100.0], ["2026-01-10", 110.0]]},
        "NEW": {"history": [["2026-01-05", 50.0], ["2026-01-10", 60.0]]},
        "USDKRW=X": {"history": [["2026-01-01", 1000.0], ["2026-01-10", 1000.0]]},
    })
    out = E.hold_return({"AAA": 50, "NEW": 30}, {"AAA": "USD", "NEW": "USD"}, book, "2026-01-01", "2026-01-10")
    assert abs(out["ret"] - 0.05) < 1e-9
    assert out["missing"] == ["NEW"]
    assert abs(out["by"]["AAA"] - 0.10) < 1e-9



def test_condense_tie_keeps_currently_held_stock():
    # S·A 동률일 때 보통은 ETF(S)를 남기지만, A 를 이미 보유 중이면 교체하지 않고 A 를 남긴다
    w = {"N": 30, "S": 10, "A": 10, "G": 20, "T": 10, "K1": 12, "K2": 8}
    out = E.condense(w, META, 4, {"해외": 70, "국내": 30}, step=0.5, held={"A"})
    assert set(out["weights"]) == {"N", "A", "G", "K1"}
