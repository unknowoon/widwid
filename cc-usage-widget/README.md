# Claude Code Usage Widget

작은 항상-위(always-on-top) 데스크톱 위젯. Claude Code의 **5시간 세션 사용량**과 **오늘 누적 사용량**을 한눈에 보여주고, 클릭하면 **최근 60분 분당 토큰** 차트로 펼쳐집니다. 3초마다 자동 갱신.

Tauri 2 (Rust + WebView2) 기반 — 설치 용량 작고(<10MB) 메모리 가벼움.

## 동작 원리

- **데이터 소스:** `%USERPROFILE%\.claude\projects\**\*.jsonl` (Claude Code 트랜스크립트)를 직접 읽음. 외부 네트워크 호출 없음.
- **5시간 창:** ccusage 호환 방식 — 첫 메시지 타임스탬프를 UTC 정시로 내려 블록 시작, 5시간 경과 또는 5시간 이상 유휴 시 새 블록. "활성" 블록 = 최근 활동 + 블록 종료 전.
- **중복 제거:** 한 API 턴이 여러 JSONL 줄로 같은 usage를 반복 기록하므로 `message.id`로 dedup (안 하면 ~5.5배 과다 집계).
- **헤드라인 토큰** = `input + output + cache_creation` (싼 `cache_read`는 펼친 화면에서 별도 표시).
- **계정 전체 합산:** 5시간 한도는 모든 세션/프로젝트 공유이므로 `projects\` 아래 모든 세션 + 서브에이전트를 재귀 합산.
- 폴링 성능을 위해 **최근 26시간 내 수정된 파일만** 파싱.

### 실측 5h/7d 배지 (statusLine 훅 자동 설치)

JSONL에는 토큰 수만 있고 **서버가 주는 진짜 `used_percentage`/리셋 시각**은 없습니다. 그 값은 Claude Code가 **statusLine 명령**에 넘기는 stdin JSON(`rate_limits`)에만 들어오므로, 위젯이 **첫 실행 때 자기 자신을 statusLine 명령으로 등록**합니다. 별도 Node 스크립트는 필요 없습니다(위젯 바이너리가 `--statusline` 인자로 실행되면 sidecar만 쓰고 종료).

- 캡처 위치: `~/.cc-usage-widget/status.json` (위젯이 3초마다 읽음). 이를 읽는 코드는 `src-tauri/src/statusline.rs`.
- **이미 statusLine을 쓰고 있다면** 덮어쓰지 않고 **래핑**합니다 — 원래 명령을 그대로 실행해 출력하고, 그 뒤에 `5h · 7d · $`를 덧붙입니다. 원래 명령은 `~/.cc-usage-widget/hook-state.json`에 보관됩니다.
- **해제/복원:** 트레이 메뉴 → **"Restore original status line"** 이 원래 statusLine을 되돌립니다(원래 없었으면 항목 제거). 이후 실행에서 다시 등록되지 않게 표시됩니다. 다시 켜려면 `~/.cc-usage-widget/hook-state.json` 을 지우고 위젯을 재실행하세요.
- 안전장치: 첫 수정 전 `~/.claude/settings.json.cc-usage-widget-backup` 백업, 원자적 쓰기, 자기 자신/구버전(`capture.mjs`)은 재래핑 없이 교체.

### 주의 (정확성 한계)

- `rate_limits`는 **Pro/Max 구독 + 세션의 첫 API 응답 이후**에만 들어옵니다. 그 전(또는 미구독)에는 막대 게이지가 **"내 최고 5h 블록 대비"** 추정치로 폴백합니다 — 실제 한도가 아님.
- 추정 모드의 5시간 리셋 시각도 추정치(서버 실제 리셋 순간은 디스크에 없음). 실측이 들어오면 위젯이 서버 값으로 대체합니다.

## 개발 / 실행

사전 요구사항: Node.js, Rust(MSVC 툴체인), MSVC C++ Build Tools, WebView2 Runtime.

```powershell
cd cc-usage-widget
npm install
npm run tauri dev      # 개발 모드 (핫리로드)
npm run tauri build    # 릴리스 빌드 → src-tauri\target\release\cc-usage-widget.exe + 설치 관리자
```

## 조작

- **드래그:** 상단 "Claude Code" 바를 잡고 이동
- **클릭:** 본문 클릭 시 분당 차트 펼침/접기
- **설정(⚙):** 헤더의 톱니바퀴 → **별도 설정 팝업 창**이 열림. 크기(작게/보통) · 테마(다크/글래스/라이트/미니멀) · 위치(네 모서리) · **로그인 시 시작(켜기/끄기)**을 변경하면 위젯에 즉시 반영됨(Tauri 이벤트로 창 간 동기화). 크기·테마·위치는 `localStorage`에 저장. 팝업의 X(닫기)는 창을 숨길 뿐 종료하지 않음(재오픈 가능).
- **기본 위치:** 우하단 (설정에서 변경 가능). 크기·위치 변경 시 선택한 모서리에 자동 재정렬됨.
- **종료/숨김:** 시스템 트레이 아이콘 우클릭 → Show/Hide, Quit

## 로그인 시 자동 시작

위젯 안에서 **사용자가 직접 켜고 끕니다** — ⚙ 설정 → "시작" → `로그인 시 켜기` / `끄기`. (Tauri `autostart` 플러그인이 Windows 레지스트리 `Run` 키를 관리.) 기본값은 **꺼짐**이며, 자동으로 등록하지 않습니다.

> 자동시작은 **현재 실행 중인 exe 경로**를 등록합니다. 따라서 반드시 **릴리스 exe**(또는 고정된 설치 위치의 exe)에서 토글하세요. 개발 모드(`tauri dev`)에서 켜면 임시 디버그 exe 경로가 등록되어 다음 로그인 때 동작하지 않습니다.

릴리스 빌드 산출물(독립 실행):

```
src-tauri\target\release\cc-usage-widget.exe
```

이 exe를 원하는 위치로 옮겨 두고(예: `%LOCALAPPDATA%\ccwidget\`) 그 경로에서 한 번 실행한 뒤 ⚙에서 자동시작을 켜면, 이후 로그인 때 그 위치에서 자동 실행됩니다.

## 구조

```
cc-usage-widget/
├─ src/                  # 프론트엔드 (정적, 빌드 단계 없음)
│  ├─ index.html         # 위젯 마크업
│  ├─ styles.css         # 테마 변수 + 카드/세그먼트 스타일 (두 창 공용)
│  ├─ main.js            # 위젯: get_usage 폴링 + 캔버스 분당 차트 + prefs 이벤트 수신
│  ├─ settings.html      # 별도 설정 팝업 창
│  └─ settings.js        # 설정 팝업: prefs 변경 → 이벤트로 위젯에 전달
└─ src-tauri/
   ├─ src/usage.rs       # JSONL 파싱·dedup·5h블록·분당버킷 (핵심 로직)
   ├─ src/statusline.rs  # ~/.cc-usage-widget/status.json sidecar 읽기 (실측 5h/7d)
   ├─ src/hook.rs        # statusLine 훅 자동 설치/래핑/복원 + --statusline 캡처 런타임
   ├─ src/lib.rs         # Tauri 셋업: 트레이, 창 배치, 명령, 훅 설치
   ├─ src/main.rs        # 진입점 (--statusline 이면 헤드리스 캡처 후 종료)
   ├─ tauri.conf.json    # 무테두리·투명·항상위·트레이 숨김 창 설정
   └─ capabilities/default.json
```
