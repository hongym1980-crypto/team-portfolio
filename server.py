# -*- coding: utf-8 -*-
"""
포트폴리오 대시보드 로컬 서버 (표준 라이브러리만 사용)
  - dashboard.html / assets 정적 서빙
  - GET  /api/data      : 보유 종목, 시세, 메타, 설정
  - GET  /api/status    : 시세 업데이트 상태
  - POST /api/holdings  : 보유 종목 전체 저장 (저장할 때마다 '포트폴리오 기록'에 날짜별 백업)
  - POST /api/update    : update_prices.py 백그라운드 실행 ({"symbol": "005930.KS"} 로 한 종목만)
  - POST /api/config    : 설정 일부 저장
  - POST /api/team/build: 팀 포트폴리오 다시 계산 (team/ 폴더의 제안 → data/team.json)
"""
import sys, os, json, re, socket, subprocess, threading, webbrowser, time
import datetime as dt
from pathlib import Path
from http.server import ThreadingHTTPServer, SimpleHTTPRequestHandler
from urllib.parse import urlparse

if sys.stdout and hasattr(sys.stdout, "reconfigure"):
    try:
        sys.stdout.reconfigure(encoding="utf-8")
    except Exception:
        pass

ROOT = Path(__file__).resolve().parent
DATA = ROOT / "data"
BACKUP = ROOT / "포트폴리오 기록"
LOGS = ROOT / "logs"
for d in (DATA, BACKUP, LOGS):
    d.mkdir(exist_ok=True)

LOCK = threading.Lock()
UPDATE_PROC = {"p": None}
DEFAULT_PORT = 8770

FILES = {
    "holdings": DATA / "holdings.json",
    "prices": DATA / "prices.json",
    "meta": DATA / "meta.json",
    "config": ROOT / "config.json",
}
DEFAULTS = {"holdings": [], "prices": {"series": {}, "entry_auto": {}, "exit_auto": {}}, "meta": {}, "config": {}}
CONFIG_KEYS = ("base_amount", "price_color", "loss_alert_pct", "gain_alert_pct",
               "drift_alert_pp", "class_drift_alert_pp", "move_alert_pct")
DATE_RE = re.compile(r"^\d{4}-\d{2}-\d{2}$")


def load(name):
    p = FILES[name]
    if not p.exists():
        return DEFAULTS[name]
    try:
        with open(p, "r", encoding="utf-8") as f:
            return json.load(f)
    except Exception:
        return DEFAULTS[name]


def save(name, obj, path=None):
    p = path or FILES[name]
    tmp = p.with_suffix(".tmp")
    with open(tmp, "w", encoding="utf-8") as f:
        json.dump(obj, f, ensure_ascii=False, indent=1)
    tmp.replace(p)


def num_or_none(v):
    if v in (None, ""):
        return None
    return float(v)


def validate_holdings(items):
    """저장 전에 형식을 확인하고 정리한 새 목록을 돌려준다. 문제가 있으면 ValueError."""
    if not isinstance(items, list):
        raise ValueError("목록 형식이어야 합니다")
    out, ids = [], set()
    for i, h in enumerate(items, 1):
        if not isinstance(h, dict):
            raise ValueError(f"{i}번째 항목 형식이 잘못되었습니다")
        name = str(h.get("name", "")).strip()
        symbol = str(h.get("symbol", "")).strip()
        hid = str(h.get("id", "")).strip()
        if not name or not symbol or not hid:
            raise ValueError(f"{i}번째 항목: 종목명·심볼은 필수입니다")
        if hid in ids:
            raise ValueError(f"중복된 id: {hid}")
        ids.add(hid)
        entry_date = str(h.get("entry_date", ""))
        if not DATE_RE.match(entry_date):
            raise ValueError(f"{name}: 편입일은 YYYY-MM-DD 형식이어야 합니다")
        status = h.get("status") or "보유"
        if status not in ("보유", "편출"):
            raise ValueError(f"{name}: 상태는 보유 또는 편출이어야 합니다")
        exit_date = h.get("exit_date") or None
        if status == "편출" and (not exit_date or not DATE_RE.match(str(exit_date))):
            raise ValueError(f"{name}: 편출일을 입력하세요")
        try:
            weight = float(h.get("target_weight") or 0)
            entry_price = num_or_none(h.get("entry_price"))
            quantity = num_or_none(h.get("quantity"))
            exit_price = num_or_none(h.get("exit_price"))
            entry_fx = num_or_none(h.get("entry_fx"))
        except (TypeError, ValueError):
            raise ValueError(f"{name}: 숫자 입력값을 확인하세요")
        if weight < 0 or weight > 100:
            raise ValueError(f"{name}: 목표 비중은 0~100 사이여야 합니다")
        clean = {k: (str(h.get(k) or "").strip()) for k in
                 ("asset_class", "theme", "reason", "outlook", "risk", "memo")}
        clean.update({
            "id": hid, "name": name, "symbol": symbol,
            "market": "KR" if h.get("market") == "KR" else "US",
            "currency": str(h.get("currency") or "KRW").upper()[:3],
            "target_weight": weight, "entry_date": entry_date,
            "entry_price": entry_price, "entry_fx": entry_fx, "quantity": quantity,
            "status": status, "exit_date": exit_date if status == "편출" else None,
            "exit_price": exit_price if status == "편출" else None,
        })
        out.append(clean)
    return out


def run_update(symbol=None):
    with LOCK:
        p = UPDATE_PROC["p"]
        if p is not None and p.poll() is None:
            return False
        cmd = [sys.executable, str(ROOT / "update_prices.py"), "--quiet"]
        if symbol:
            cmd += ["--symbol", symbol]
        logf = open(LOGS / f"update_{dt.date.today():%Y%m%d}.log", "a", encoding="utf-8")
        UPDATE_PROC["p"] = subprocess.Popen(cmd, cwd=str(ROOT), stdout=logf, stderr=subprocess.STDOUT)
        return True


def is_running():
    p = UPDATE_PROC["p"]
    return bool(p is not None and p.poll() is None)


class Handler(SimpleHTTPRequestHandler):
    def __init__(self, *a, **kw):
        super().__init__(*a, directory=str(ROOT), **kw)

    def log_message(self, fmt, *args):
        first = str(args[0]) if args else ""
        if "/api/" in first or "favicon" in first:
            return
        super().log_message(fmt, *args)

    def _json(self, obj, status=200):
        body = json.dumps(obj, ensure_ascii=False).encode("utf-8")
        self.send_response(status)
        self.send_header("Content-Type", "application/json; charset=utf-8")
        self.send_header("Content-Length", str(len(body)))
        self.end_headers()
        self.wfile.write(body)

    def end_headers(self):
        self.send_header("Cache-Control", "no-store")
        super().end_headers()

    def do_GET(self):
        path = urlparse(self.path).path
        if path in ("/", ""):
            self.path = "/index.html"
            return super().do_GET()
        if path == "/api/data":
            meta = load("meta")
            meta["running"] = is_running()
            return self._json({"holdings": load("holdings"), "prices": load("prices"),
                               "meta": meta, "config": load("config"), "server": True})
        if path == "/api/status":
            meta = load("meta")
            meta["running"] = is_running()
            return self._json(meta)
        if re.fullmatch(r"/data/[a-z_]+\.json", path):  # 읽기 전용 (GitHub Pages 와 같은 파일)
            return super().do_GET()
        if path.startswith("/data/") or path.endswith(".py") or path.startswith("/logs/"):
            return self._json({"ok": False, "error": "not found"}, 404)
        return super().do_GET()

    def do_POST(self):
        path = urlparse(self.path).path
        n = int(self.headers.get("Content-Length") or 0)
        raw = self.rfile.read(n) if n else b""
        try:
            body = json.loads(raw.decode("utf-8")) if raw else {}
        except Exception:
            return self._json({"ok": False, "error": "잘못된 JSON"}, 400)

        if path == "/api/holdings":
            try:
                clean = validate_holdings(body)
            except ValueError as e:
                return self._json({"ok": False, "error": str(e)}, 400)
            save("holdings", clean)
            save("holdings", clean, BACKUP / f"holdings_{dt.date.today():%Y-%m-%d}.json")
            return self._json({"ok": True, "count": len(clean), "holdings": clean})
        if path == "/api/config":
            cfg = load("config")
            for k in CONFIG_KEYS:
                if k in body:
                    cfg[k] = body[k]
            save("config", cfg)
            return self._json({"ok": True, "config": cfg})
        if path == "/api/team/build":
            try:
                import team_tool
                out = team_tool.build()
            except Exception as e:
                return self._json({"ok": False, "error": f"팀 포트폴리오 계산 실패: {e}"}, 500)
            return self._json({"ok": True, "warnings": out["warnings"], "meetings": len(out["meetings"])})
        if path == "/api/update":
            started = run_update(body.get("symbol"))
            return self._json({"ok": True, "started": started,
                               "message": "시세 업데이트 시작" if started else "이미 실행 중"})
        return self._json({"ok": False, "error": "unknown"}, 404)


class QuietServer(ThreadingHTTPServer):
    daemon_threads = True

    def handle_error(self, request, client_address):
        et = sys.exc_info()[0]
        if et and issubclass(et, (ConnectionAbortedError, ConnectionResetError, BrokenPipeError)):
            return
        super().handle_error(request, client_address)


def port_in_use(port):
    with socket.socket(socket.AF_INET, socket.SOCK_STREAM) as s:
        return s.connect_ex(("127.0.0.1", port)) == 0


def is_our_server(port):
    try:
        import urllib.request
        with urllib.request.urlopen(f"http://127.0.0.1:{port}/api/status", timeout=2) as r:
            return r.headers.get("Content-Type", "").startswith("application/json")
    except Exception:
        return False


def pick_port(preferred):
    if not port_in_use(preferred):
        return preferred, False
    if is_our_server(preferred):
        return preferred, True
    for p in range(preferred + 1, preferred + 30):
        if not port_in_use(p):
            print(f"포트 {preferred} 는 다른 프로그램이 사용 중입니다. {p} 포트로 실행합니다.")
            return p, False
    raise SystemExit("사용 가능한 포트를 찾지 못했습니다. config.json 의 port 를 변경하세요.")


def main():
    port = int(os.environ.get("PORT") or load("config").get("port", DEFAULT_PORT))
    port, already = pick_port(port)
    url = f"http://localhost:{port}/"
    if already:
        print(f"포트폴리오 서버가 이미 실행 중입니다. 브라우저를 엽니다: {url}")
        webbrowser.open(url)
        time.sleep(2)
        return
    srv = QuietServer(("127.0.0.1", port), Handler)
    print(f"포트폴리오 대시보드: {url}   (종료: Ctrl+C)")
    if not os.environ.get("NO_BROWSER"):
        threading.Timer(0.8, lambda: webbrowser.open(url)).start()
    try:
        srv.serve_forever()
    except KeyboardInterrupt:
        pass


if __name__ == "__main__":
    main()
