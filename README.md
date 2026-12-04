# 팀 포트폴리오

매주 포트폴리오 회의에서 팀원 제안을 통합해 **팀 포트폴리오**를 정하고, 편입·편출을 가상 체결해 수익률을 추적합니다.
**모델 포트폴리오**(시장 기준으로 만든 25종목, 2026-11-26 편입)는 벤치마크로 함께 추적해 팀 결정이 시장 기준보다 나았는지 비교합니다.

| 화면 | 파일 | 내용 |
|---|---|---|
| 팀 포트폴리오 (첫 화면) | `index.html` | 팀 vs 모델 vs 코스피 vs S&P 500(원화) 누적 수익률, 회의별 편입·편출, 자산군 비교, 종목별 득표·팀원 비중·의견, 팀원별 제안 성과, 주간 성과 기록 |
| 모델 포트폴리오 (벤치마크) | `dashboard.html` | 기존 대시보드. 종목별 편입가·수익률·알림 |

## 매주 회의 흐름

1. **회의 준비** – `python team_tool.py new-meeting 2026-12-04`
   `team/meetings/2026-12-04/` 폴더와 `_template.csv`(현재 팀 포트), `meeting.json`이 생깁니다.
2. **팀원 제안** – 둘 중 편한 방법으로 냅니다.
   - GitHub **Issues → New issue → 주간 종목 제안** 양식에 `심볼 | 비중 | 종목명 | 의견`을 한 줄씩 적어 제출 → Action이 `<팀원id>.csv`로 저장하고 다시 계산한 뒤 이슈를 닫습니다.
   - `_template.csv`를 `<팀원id>.csv`로 복사해 고쳐서 커밋(GitHub 웹 편집기로도 가능).
3. **자동 통합** (`team/settings.json`)
   - 팀원마다 100%를 나눠 제안하고, 팀 포트는 팀원 포트의 **단순 평균**입니다(팀원 2명이면 각자 포트 50%씩). 제안을 안 낸 팀원은 직전 제안을 그대로 씁니다(`carry_over_missing`).
   - 평균을 낸 뒤 `settings.json`의 `max_holdings`(10종목)·`region_targets`(해외 70 / 국내 30)로 압축합니다. 지역별 자리를 나누고, 같은 지역 안에서는 비중이 큰 산업에 자리를 더 주며(D'Hondt), 탈락 종목 비중은 같은 산업·지역의 남은 종목으로(없으면 같은 지역 전체로) 넘깁니다. 비중은 `round_step`(0.5%) 단위로 맞춥니다. 지역을 맞추면서 현금은 0%가 됩니다.
   - 종목별 산업·지역은 `team/securities.json`에 적습니다. 없는 종목은 원화=국내, 달러=해외, 산업=기타로 봅니다. 국내 상장 미국 ETF는 해외로 분류합니다.
   - 팀 화면에는 팀원 이름을 보여 주지 않습니다(득표 수만). 이름별 제안은 **개인 포트폴리오** 탭에서 봅니다.
   - 현금은 팀원이 남긴 비중에서만 생깁니다. 비중 합이 100% 미만이면 나머지가 그 팀원의 현금입니다.
   - 평균 `min_weight`(0.5%) 미만인 종목은 빼고 나머지에 비례 배분합니다.
   - 선택 규칙(기본 꺼짐): `min_votes`를 2 이상으로 하면 그 인원 이상이 고른 종목만 편입하고, `max_weight`를 정하면 한 종목 상한을 둡니다. 상한에 모두 걸리면 남는 비중은 현금이 됩니다.
4. **회의 결정** – 통합 결과와 다르게 정했다면 `meeting.json`의 `overrides`에 적습니다. `{"NVDA": 5, "TSLA": 0}` (0은 편출). 회의 메모는 `note`.
5. **가상 체결 (매주 금요일)** – 회의에서 정한 편입·편출은 **회의 전일 종가**로 체결합니다(금요일 회의면 국내·미국 모두 목요일 종가). 시세는 수정 전 종가(auto_adjust=False)라 한 번 정해진 편입가는 바뀌지 않습니다. 회의 후 `python update_prices.py`를 실행하면 수익률이 다시 계산됩니다. 수수료·세금은 반영하지 않습니다.

> 지난 회의 폴더의 CSV를 고치면 과거 수익률이 다시 계산되어 바뀝니다. 지난 회의는 고치지 마세요(이슈 양식은 지난 날짜를 거절합니다).

## 비교 기준

- **팀 포트폴리오**: 회의마다 결정한 비중으로 연결한 가상 수익률(NAV 100 시작, 원화).
- **모델 포트폴리오**: `data/holdings.json`의 목표 비중(편입일 직전 종가 기준, 이후 보유).
- **코스피**, **S&P 500(원화 환산)**.
- **팀원별 제안 포트**: 각자 제안대로만 운용했다면의 수익률. 누구의 판단이 좋았는지 회고용입니다.
- 비교 시작점은 팀 출범일(첫 회의 직전 거래일 종가). 첫 회의(2026-11-27)는 팀원 제안 전이라 모델 포트로 출발합니다.

## 처음 할 일

1. `team/members.json`의 `팀원1~3`을 실제 이름으로 바꾸고 인원을 맞춥니다. `id`는 CSV 파일 이름(영문·숫자), `github`에 GitHub 아이디를 적으면 이슈 제출 때 본인 확인을 합니다.
2. GitHub에 올리기 (아래).

## GitHub로 공유

- 저장소: https://github.com/hongym1980-crypto/team-portfolio (공개)
- 대시보드: https://hongym1980-crypto.github.io/team-portfolio/ (Settings → Pages: `main` / root)
- **매주 금요일 회의 후 `주간 업데이트.bat`** 을 실행합니다: 시세 받기 → 팀 포트폴리오 다시 계산 → commit → push. 1~2분 뒤 대시보드에 반영됩니다.
- 공개 저장소라 포트폴리오와 의견이 누구에게나 보입니다. 비공개로 바꾸면 무료 요금제에서는 Pages가 꺼집니다.
- GitHub Actions 자동화(`.github/` — 금요일 자동 시세 업데이트, 이슈로 종목 제안)는 아직 올리지 않았습니다(`.gitignore`). 쓰려면 `gh auth refresh -h github.com -s workflow`로 권한을 추가한 뒤 `.gitignore`에서 `.github/`를 빼고 올리고, Settings → Actions → General → Workflow permissions를 *Read and write*로 바꿉니다.

## 로컬 실행

- **포트폴리오 실행.bat** – 서버를 켜고 팀 대시보드를 엽니다(http://localhost:8770). 모델 포트폴리오 편입·편출·편집은 여기서 저장합니다. 팀 화면의 **제안 다시 통합** 버튼으로 CSV를 고친 뒤 바로 다시 계산할 수 있습니다.
- **주간 업데이트.bat** – 시세 수집·재계산 후 GitHub에 올립니다(금요일 회의 후).
- **시세 업데이트.bat** – 시세 수집 후 팀 수익률까지 다시 계산합니다(GitHub에는 올리지 않음). 작업 스케줄러 `PortfolioPriceUpdate`가 평일 07:30에 실행합니다(`logs/auto_update.log`).
- `python team_tool.py build` – 시세는 그대로 두고 팀 포트폴리오만 다시 계산.
- `python -m pytest tests -q` – 통합·수익률 계산 테스트.

## 파일

| 파일 | 역할 |
|---|---|
| `team/settings.json` | 통합 규칙 |
| `team/members.json` | 팀원 목록 |
| `team/meetings/YYYY-MM-DD/` | 회의별 팀원 제안 CSV(`symbol,name,asset_class,currency,weight,opinion`)와 `meeting.json` |
| `data/team.json` | 계산 결과(팀 화면이 읽음). 직접 고치지 않습니다 |
| `data/holdings.json` | 모델 포트폴리오 종목(편입가·편입 환율 고정) |
| `data/prices.json` | 일별 종가·환율·벤치마크(yfinance) |
| `team_engine.py` | 통합·리밸런싱·수익률 계산 |
| `team_tool.py` | `build` / `new-meeting` / `parse-issue` |
| `update_prices.py` | 시세 수집 + 팀 수익률 재계산 |
| `server.py` | 로컬 서버 |
| `config.json` | 모델 대시보드 설정(기준 투자금, 알림 기준) |
| `웹대시보드_원본/` | claude.ai에 게시했던 모델 포트폴리오 원본 |

시세: Yahoo Finance 일별 종가(지연될 수 있음). 가상 수익률이며 투자 판단의 책임은 각자에게 있습니다.
