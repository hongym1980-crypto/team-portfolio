@echo off
chcp 65001 >nul
cd /d "%~dp0"
echo [1/3] 시세 받기 + 팀 포트폴리오 다시 계산...
python update_prices.py
if errorlevel 1 goto fail
echo.
echo [2/3] 바뀐 파일 저장(commit)...
git add -A
git commit -m "data: %date% 주간 업데이트"
echo.
echo [3/3] GitHub에 올리기(push)...
git push
if errorlevel 1 goto fail
echo.
echo 완료: 1~2분 뒤 https://hongym1980-crypto.github.io/team-portfolio/ 에 반영됩니다.
pause
exit /b 0
:fail
echo.
echo 실패했습니다. 위 메시지를 Claude에게 보여 주세요.
pause
exit /b 1
