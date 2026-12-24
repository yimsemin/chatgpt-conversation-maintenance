# 구조와 그 이유

현재 구현된 구조다. 코드와 어긋나면 코드·테스트가 정본이고 이 문서를 고친다.

## 세 계층

### A. 로컬 앱 (판단)

`127.0.0.1:8523`에서만 동작하는 웹 화면. 외부에 배포되지 않는다. **AI를 호출하지 않는다** — 분류는 계층 C로 넘긴다.

**화면**(`public/app.html` + `public/assets/*`, 엄격한 CSP: 외부·인라인 스크립트 없음)은 정리 흐름 하나를 중심으로 한다: 수집 → 제안 → 검토 → 적용 → 결과(화면 용어는 아래 "화면 설계와 용어"). 검토는 요약(무엇이 바뀌는가, 프로젝트별 증감)과 예외 목록만 보이고, 삭제후보 확인(삭제·복원 확정)은 별도 화면이다. 화면과 서버가 공유하는 순수 계산(`src/summary.js`, `src/title-rules.js`, `src/project-link.js`)은 `/assets/shared/`로 그대로 서빙한다.

ChatGPT가 기본 화면이다. 도움말 영역 아래의 **Codex 채팅 제목 정리**는 같은 창에서 제목만 정리하는 작업을 연다. 다섯 단계, 제목 입력, 확인 창, 진행 표시를 공유한다. **첫 화면으로**는 ChatGPT의 현재 화면으로 돌아간다.

**서버**는 라우트 표(`src/maintenance-web.js`)와 역할별 모듈로 나뉜다. 위 계층이 아래를 부르고 거꾸로는 부르지 않는다(`test/architecture.test.js`가 강제한다).

| 계층 | 모듈 | 책임 |
| --- | --- | --- |
| 라우터 | `src/maintenance-web.js` | `/maintenance/*` 라우트 표. 릴레이 확인·작업 시작 공통 처리 |
| 워크플로 | `src/web-workflows.js` | 수집·적용·삭제후보 다시 확인·프로젝트 목록 읽기(`applyWorkflow`는 점검→컴파일→제목삭제→프로젝트 이동→결과 확정→마무리 단계 함수를 부르는 조정자) |
| 결정 | `src/web-decisions.js` | 결정 검증·저장, 삭제후보 이동 정보, 후속 실행 준비 |
| 화면 데이터 | `src/web-views.js` | 세션·요약·보고서·분류안·카탈로그(읽기 전용) |
| 작업 | `src/web-jobs.js` | 작업 목록·이벤트·진행률, 자동 재개, 릴레이 API 생성 |
| 공용 | `src/web-common.js` | 앱 폴더 확정, 현재 실행 포인터, 안전한 오류 진단 |

| 영역 | 모듈 | 책임 |
| --- | --- | --- |
| 실행·상태 | `src/launcher.js`, `src/server.js`, `src/app-status.js` | 앱을 터미널 프로세스로 켜고(하나만) 끄기·상태 확인, `/health`·`/app/shutdown`, 프로세스·시작 시각·코드 변경 여부 |
| 카탈로그 | `src/catalog.js`, `src/known-projects.js` | 수집: 완전한 전체 수집(프로젝트 순회)과 범위 수집(프로젝트 범위는 그 프로젝트만, 프로젝트 없는 대화는 프로젝트 목록 없이 대화 목록만, 최근 N일·미정돈(`untidy`, 표준 제목 3건 연속 전까지)은 목록 + 프로젝트 이름), 알려진 프로젝트 이름 사본 |
| 수집·결과 확정 | `src/scan.js`, `src/finalize.js` | 수집 범위 검증·후보 본문 받기(이전 실행의 수정되지 않은 본문 재활용)·인벤토리, 적용 뒤 결과 확정(결정·계획·영수증 대조, 결과 카탈로그, 제목 변경 뒤 목록 순서 확인) |
| 분류 | `src/classification-criteria.js`, `src/classification-review.js`, `src/proposal-validation.js`, `src/decision-compile.js`, `src/workflow.js`(로컬 명령) | 판단 기준 압축본, `review.json`·요청문, 제안 검증, 결정 → 실행 계획 |
| 적용 엔진 | `src/management.js`, `src/plan-set.js`, `src/project-management.js`, `src/project-routing.js` | 제목·삭제 계획, 25건 묶음, 프로젝트 생성·이동 |
| 릴레이 | `src/relay-api.js`, `src/remote-relay.js`, `src/relay-trace.js`, `src/remote-ops.js` | 브로커·어댑터(재시도·429 쿨다운·pacer), 릴레이 HTTP 표면, 경계 진단 기록, 허용 op 계약(B 계층과 공용) |
| 잠금·도구 | `src/maintenance-lock.js`, `src/brief.js`, `src/overhaul.js`, `src/runs-prune.js`, `src/repo-check.js` | 로컬 잠금, 상태 요약(`npm run brief`), 전체 재정비 카드 도구, 중복 본문 정리, 커밋 전 민감 파일 점검 |
| 분석 자료 | `src/analysis.js`, `src/analysis-runs.js`, `src/analysis-dataset.js`, `src/analysis-zip.js` | 수집본과 작업 이력 읽기, 통합 데이터셋 생성, ZIP 내보내기·가져오기 |
| 순수 계산·상태 | `src/summary.js`, `src/session.js`, `src/errors.js`, `src/jobs.js`, `src/trash.js`, `src/phases.js`, `src/run-files.js`, `src/fs-json.js`, `src/config.js`, `src/data-dir.js`, `src/update-check.js` | 검토 요약·결과 보고, 단계·연결 판정, 오류 설명, 작업 로그·ETA, 삭제후보 목록, 단계 상수, 실행 폴더 파일 이름, JSON 원자적 입출력, 환경 변수, 데이터 폴더·삭제후보 설정, 새 버전 확인 |

**화면**(`public/assets/`)도 같은 원칙이다: `state.js`(공유 상태 하나) ← `dom.js`, `net.js`, `session-client.js` ← 패널(`panel-*.js`, `progress.js`) ← `app.js`(시작점). 패널은 `app.js`를 부르지 않고 `hooks.render`로 갱신을 요청한다.

계획·검증·영수증·잠금, 그리고 pacing(429 이력에 맞춰 조절되는 읽기 간격)·재시도·429 쿨다운·자동 재개가 모두 여기 있다. 작업 상태는 파일이 정본이다(`runs/<id>/`, `data/jobs/*.jsonl`, `data/trash.json`).

#### Codex 채팅 제목

`src/codex-titles-api.js`는 로컬 Codex CLI의 [App Server](https://learn.chatgpt.com/docs/app-server)에 표준 입출력으로 연결해 `thread/list`, `thread/read`, `thread/name/set`을 호출한다. 이 컴퓨터의 대화 저장소가 대상이다. `src/web-codex-titles.js`는 최근 채팅부터 후보를 최대 30개 골라 제목과 짧은 발췌를 저장하고, 수집본에 맞는 제안과 화면 결정을 검증한다. 사용자가 확정한 뒤 잠금 아래에서 각 제목을 변경 직전에 읽고, 변경 뒤 다시 읽어 확인한다. 변경 결과가 불분명하면 이어서 적용할 때 현재 제목을 확인한다.

Codex는 별도 실행 기록을 쓴다. 데이터 폴더의 `codex-titles.json`에는 현재 Codex 작업과 이미 검토한 채팅의 상태 해시를 기록한다. `runs/codex-*/`에는 발췌본, 제안, 검토 결정, 결과를 저장한다. 작업 로그는 `jobs/`에 기록한다. ChatGPT 화면의 최근 작업에는 ChatGPT 작업만 표시한다.

### B. 원격 호출 (수행)

비공개 웹 API(`https://chatgpt.com/backend-api`)를 만지는 유일한 경로이며 두 조각이다.

- **`src/remote-ops.js` (앱·페이지 공용)** — 허용 op 목록, 파라미터·응답 형태 검증. DOM에 의존하지 않아 Node에서 테스트한다.
- **페이지 실행기 (chatgpt.com 안)** — 앱이 보낸 `{op, params}`를 자기 op→URL 표로만 요청으로 바꿔 **한 번에 하나씩** 수행하고 결과만 돌려준다. 판단하지 않는다.

앱은 원시 URL을 보내지 않고 페이지는 표에 없는 요청을 만들지 않는다. **양쪽 모두 임의 요청을 실행할 수 없다.** 인증은 페이지 자신의 로그인 세션을 쓰고 토큰은 앱으로 넘기지 않는다.

노출하는 기능은 좁게 고정한다: 대화 목록(활성·보관), 대화 1건 읽기, 소유 프로젝트 목록, 프로젝트별 대화 목록, 대화 변경(제목·보관·표시), 프로젝트 생성, 프로젝트 배치.

Node에서 직접 호출하면 차단되므로 브라우저에서 원격 요청을 수행한다. 차단 실측과 요청 계약은 [API 호환성 기록](API_COMPATIBILITY.md)에 있다.

### C. 분류 핸드오프 (외부)

별도 AI 채팅에서 수행한다. 이 저장소의 실행 파일이 아니다.

- 입력: 최소 분류 입력(`review.json`) + 압축된 판단 기준
- 출력: 삭제/보존/미결정·표준 제목·최종 프로젝트 제안(`proposal.json`)
- 저장소 코드는 이 출력을 **검증만** 한다(형식·해시·후보 전체성·제목 규칙). 제안은 승인이 아니다.

## 화면 설계와 용어

### 사용자 여정 기준 목표 (수용 기준)

단계는 시스템 층이 아니라 **사용자가 겪는 순간**으로 평가한다.

| 순간 | 목표 |
| --- | --- |
| 화면을 열었다 | 3초 안에 연결 상태(끊겼다면 이유), 수집 범위 선택, 삭제후보 현황, 마지막 정리 결과가 보인다 |
| 정리를 시작한다 | 범위를 고르고 버튼 1번. 남은 시간이 즉시 보이고 범위가 작을수록 빨리 끝난다(특정 프로젝트는 그 프로젝트만 읽는다) |
| 기다린다 | 화면을 닫아도 작업이 계속되고 다시 열면 복원된다. 429·무응답은 이유와 자동 재개 시각이 보인다 |
| 검토한다 | 전체 표 없이 요약 한 화면 + 예외 목록. 적용 전에 "무엇이 바뀌는가"를 안다 |
| 적용한다 | 버튼 1번. 내부 한도·해시·계획 파일이 보이지 않는다 |
| 끝났다 | 바뀐 것과 직접 할 일(비게 된 프로젝트 이름, 수동 제거 대화, 삭제후보로 표시만 한 대화), 제목을 바꾼 대화의 목록 순서 확인이 결과 화면에 있다 |

### 화면 용어

화면·오류 문구·`npm run brief`는 아래 말만 쓴다. 새 문구를 넣기 전에 여기와 맞는지 본다.

| 말 | 뜻 (쓰지 않는 말) |
| --- | --- |
| 수집 | 범위 안의 대화 목록·본문을 읽어 후보로 삼는 첫 단계 (확인·스캔·조사) |
| 후보 | 수집한 대화 |
| 제안 | AI 에이전트가 만든 분류안. 승인이 아니다 |
| 삭제후보 | 삭제후보 프로젝트로 옮기는 대화와 그 프로젝트 (삭제 후보) |
| 영구 삭제 | 되돌릴 수 없는 실제 삭제. 삭제후보 확인 화면과 고급 옵션에서만 나온다 |
| 복원 | 삭제후보를 원래 자리·프로젝트로 되돌리는 것 (남기기) |
| 프로젝트 이동 | 대화를 프로젝트 사이로 옮기는 것 (배치) |
| 묶음 | 적용을 나누는 25건 단위 (배치) |

### 언어 선택과 메시지

- 앱과 북마클릿 설치 화면은 저장한 언어 선택, 브라우저 선호 언어 순으로 한국어 또는 영어를 고른다. 지원 언어가 없는 브라우저에서는 영어를 보여 준다. 작업 중에는 연결과 검토 상태를 유지하기 위해 앱에서 언어 선택을 잠근다.
- 앱 시작·상태·종료의 터미널 안내는 시스템 언어가 한국어 또는 영어이면 해당 언어를 쓰고, 그 밖에는 한국어를 쓴다. 더블클릭 실행기의 Node.js 설치 안내와 종료 안내는 실행 파일에서 제공한다.
- 화면과 서버는 `src/i18n.js`를 공유한다. 번역은 `src/messages-ko.js`와 `src/messages-en.js`에서 같은 키와 매개변수를 쓴다. `npm run repo:check`가 키·매개변수 일치와 화면 문구의 내부 용어(영수증·인벤토리·릴레이 등)·언어 혼입을 검사한다. 키 이름은 문구가 아니라 용도로 짓는다(`app.relayWindowNote`). 새 언어는 사전과 `src/i18n.js`의 지원 언어 목록에 등록한다.
- 분석 CLI의 한국어·영어 문구는 `src/analysis-messages.js`에 둔다.
- 수집과 제목 변경·삭제의 HTTP 실패는 응답 상태에서 오류 종류를 정한다. 수집한 제목이나 대화가 적용 시점에 달라졌으면 오류 종류로 새 수집을 안내한다. 앞선 시도가 응답 없이 끝났지만 제목이 이미 승인한 새 제목이면 달라진 것으로 보지 않고 완료로 기록한다. 형식이 틀린 분류 제안은 이유와 함께 에이전트에게 줄 수정 요청문을 보인다. 오류 종류가 없는 기존 경로는 메시지로 자동 재개와 안내를 판별한다(`src/error-kinds.js`, `src/errors.js`).
- 작업 상태는 단계와 값으로 판단한다. 로그는 메시지 키와 매개변수를 저장해 읽는 언어에 맞춰 표시한다. 이전 형식의 로그는 저장된 문장을 표시한다. 원격 오류 원문, 대화 제목, 프로젝트 이름, 이미 작성된 제안 근거와 변경 이력은 원문으로 표시한다.
- 분류 요청문은 화면 언어로 작성하고 새 제목은 대화의 주된 언어를 따르게 한다. 날짜와 시각은 화면 언어에 맞춰 표시한다.

### 설계 원칙

- 사용자에게 내부 한도·해시·계획 파일 이름을 노출하지 않는다. 오류는 "무슨 일이 있었고 지금 무엇을 하면 되는지"로 쓴다.
- 작업 상태는 파일이 정본이다(`runs/<id>/`, `data/jobs/*.jsonl`). 화면·서버가 죽어도 이어 간다. 서버가 죽으면 다음 조회에서 작업을 "중단됨"으로 닫는다(작업 기록에 적힌 프로세스가 아직 살아 있으면 닫지 않는다). 기록에 `end`가 여럿이면 마지막이 결과다.
- 적용을 시작하면 실행을 적용 대기 상태로 기록하고 결정을 고정한다. 중단 뒤 ‘이어서 적용’은 저장된 결정과 영수증을 사용한다. 이전 버전에서 영수증을 남기고 중단된 실행도 같은 화면을 표시한다.
- 일부만 읽은 범위의 결과는 읽지 않은 것(프로젝트별 대화 수 등)을 지어내지 않는다.
- `GET /maintenance/session`이 현재 실행 포인터·작업·연결 상태·삭제후보 현황·알려진 프로젝트를 합쳐 단계(수집·제안·검토·적용·결과, 삭제후보 확인)를 계산한다(`src/session.js`). 실행 포인터(`.local/maintenance-web.json`)와 `phase` 문자열이 그 뒤에 있다.
- `src/overhaul.js`는 일반 명령으로 흡수하지 않고 카드·조각·조립 도구로 유지한다.

수용 기준의 3초 목표는 실측 전이다.

## 파일 계약 (누가 쓰고 누가 읽는가)

| 파일 | 쓰는 곳 | 읽는 곳 |
| --- | --- | --- |
| `runs/<id>/inventory.json`·`catalog.json`·`review.json` | `src/scan.js`, `src/classification-review.js`, `src/web-decisions.js`(후속 실행) | `src/proposal-validation.js`, `src/decision-compile.js`, `src/finalize.js`, `src/web-views.js` |
| `runs/<id>/json/<대화 ID>.json`(후보 본문 사본) | `src/scan.js`, `src/web-decisions.js`(후속 실행) | `src/scan.js`(이어받기·이전 실행 재활용), `src/decision-compile.js`(삭제 백업 검증), `src/runs-prune.js` |
| `runs/<id>/scan-draft.json`(끊긴 수집이 남기는 범위·카탈로그·받을 목록) | `src/scan.js` | `src/scan.js`(`finishPartialScan`, 받아 둔 본문만으로 인벤토리를 만든다), `src/web-views.js`(끊긴 수집 알림) |
| `runs/<id>/proposal.json` | AI 에이전트(`src/overhaul.js assemble` 포함) 또는 화면 붙여넣기 | `src/web-views.js`, `src/web-workflows.js` |
| `runs/<id>/proposal-options.json` | `src/web-workflows.js`(새 수집 기본값), `src/web-decisions.js`(제안 화면에서 변경) | `src/brief.js`, `src/web-views.js`, `src/classification-review.js`, `src/proposal-validation.js` |
| `runs/<id>/reviewed-decisions.json` | `src/web-decisions.js` | `src/decision-compile.js`, `src/finalize.js`, `src/web-views.js`, `src/web-workflows.js` |
| `runs/<id>/plans/`·`routing.json`·`receipts/` | `src/decision-compile.js`, 적용 엔진 | `src/plan-set.js`, `src/project-routing.js`, `src/web-workflows.js` |
| `runs/<id>/after-catalog.json` | `src/finalize.js` | `src/web-workflows.js`(결과 보고서) |
| `runs/<id>/report.json`·`report.md` | `src/web-workflows.js`(`finishRun`) | `src/web-views.js` |
| `runs/<id>/trash-meta.json`·`followup.json` | `src/web-decisions.js` | `src/web-workflows.js`(`settleTrash`) |
| `data/trash.json` | `src/trash.js` | `src/web-views.js`, `src/web-decisions.js`, `src/web-workflows.js`, `src/brief.js` |
| `data/known-projects.json` | `src/known-projects.js`(프로젝트 범위·최근 N일·미정돈 수집, 프로젝트 목록 읽기, 적용 뒤 대화를 넣은 프로젝트 기억) | `src/web-views.js`(범위 선택용), `src/web-decisions.js`(복원할 프로젝트 확인), `src/scan.js`(프로젝트 없는 대화의 옮길 후보 문맥) |
| `data/jobs/*.jsonl` | `src/jobs.js` | `src/web-views.js` |
| `.local/maintenance-web.json`(현재 실행 포인터, `src/phases.js` 단계) | `src/web-common.js`(`writePointer`) | `web-*`, `src/brief.js` |

파일 이름은 `src/run-files.js`에만 있다. 새 실행 파일을 추가하면 거기에 이름을 더하고 이 표를 고친다.

## 알려진 부채

- 긴 함수 세 개가 남아 있다: `src/management.js`의 `runManagementWorkflow`(쓰기 엔진, 순차 적용 한 경로만 있고 검증이 촘촘해 더 쪼개지 않았다), `src/proposal-validation.js`의 `validateClassificationProposals`, `src/relay-api.js`의 `createRelayBroker`.
- 화면 스크립트에는 동작 시험이 없다. 다른 화면 모듈의 함수를 import 없이 부르는 실수만 `test/architecture.test.js`가 잡고, 종단 간 시험은 API까지다. 화면 논리를 바꿀 때는 `node dev/fake-server.js`(포트는 `MAINTENANCE_PORT`)로 띄워 직접 확인한다.

## 수집·정리 동작 계약

화면이 고르는 옵션과 그 뒤의 동작이다. 원격 호출 제약은 [API 호환성 기록](API_COMPATIBILITY.md)에 있다.

- **수집 범위** (`POST /maintenance/scan`의 `scope`): 현재 선택한 범위가 후보 목록의 기준이다. `all` 범위는 활성·보관 대화를 포함하고, 나머지 범위는 보관 대화를 제외한다. 지난 실행의 후보 목록은 기준으로 쓰지 않는다. 프로젝트 없는 대화(`scope.days`)는 대화 목록만 읽고 **프로젝트 목록은 읽지 않는다**(옮길 후보는 `known-projects.json`). 프로젝트 범위(`scope.projectNames`)는 고른 프로젝트만 읽고 나머지 대화 수는 `null`이다. 프로젝트 목록 읽기는 꼭 필요한 곳(프로젝트 범위·최근 N일·미정돈·적용 때 이동 대상 찾기)에만 쓴다.
- **옵션** (요청 본문): `skipFailed`(기본 켬)는 `getConversation(id, { tries: 4 })`로 첫 시도 포함 4번만 시도하고 실패한 대화를 `inventory.skipped`에 기록해 넘어간다. 끄면 릴레이 기본 재시도 8회 뒤 예외로 멈추고 자동 재개가 반복한다. 로그인 만료(401)·요청 제한(429)처럼 계정 전체에 걸린 실패와 릴레이 연결 끊김 같은 예외는 건너뛰지 않고 멈춘다(429는 자동으로 이어받는다). `skipStandardTitles`(기본 끔)는 표준 제목이거나 사용자가 제목 변경을 해제해 두고(`keptTitleMap`, 제목이 그대로인 동안) 있는 대화를 후보에서 빼고 `inventory.standardTitlesExcluded`에 센다. 제목만 보므로 프로젝트가 틀린 대화는 못 찾는다.
- **본문 받기 순서**: 수정 시각 최신순. 대화마다 이 실행에 받은 본문 → 이전 실행의 본문(`reusableBodyDirs`, 새 실행 폴더로 복사) → ChatGPT. 저장된 본문은 `update_time`이 목록과 2초 안이고 제목이 같을 때만 쓴다(엔드포인트마다 0.1~0.3초 어긋난다). 그 뒤 수정된 대화는 새로 받는다.
- **이어받기**: 범위별 `scan-<범위 해시>-<run-id>`(전체 범위는 `overhaul-`) 폴더를 인벤토리가 없고 24시간 안에 수정됐으면 `resumableRunDir`가 재사용한다. 지금까지 받은 본문만으로 분류를 진행할 수도 있다(`finishPartialScan`, 같은 24시간 안의 폴더만 `findPartialScan`이 내놓는다). 범위 해시는 `validateScope`가 돌려준 값의 JSON이라 필드 순서를 바꾸면 이어받기가 끊긴다.
- **연결 끊김 대기**: 정리 창(ChatGPT 연결)이 끊기면 `createRelayApi`가 재시도 횟수를 쓰지 않고 다시 연결될 때까지(최대 30분, 사용자 중단 가능) 기다리며 작업 로그에 한 번 알린다. 응답 시간 초과 뒤 연결이 끊긴 것으로 판정돼도 같다.
- **수집 중 제목 변경**: 본문을 받는 사이 ChatGPT가 제목을 붙이거나 바꾸면 방금 받은 본문의 제목을 후보의 제목으로 쓴다(저장된 본문 재사용은 제목이 같아야 한다).
- **쓰기 간격**: 읽기와 쓰기가 같은 계정 한도를 쓰므로 `createPacer` 상태를 공유한다. 쓰기는 고정 간격(`requestDelayMs`)을 바닥으로 두되 429 뒤 늘어난 간격을 따른다. 적용에는 건너뛰기 설정이 없다(쓰기는 순서·모호한 결과 때문에 건너뛰면 검증이 깨진다).
- **`npm run runs:prune`**: 같은 대화의 본문이 여러 실행에 있으면 수정 시각이 가장 새로운 하나만 남긴다(수집 재활용 저장소이기도 하다). 진행 중인 실행 폴더·인벤토리 없는 이어받기 폴더·`trash.json`이 가리키는 파일은 남기고, 결정·계획·영수증·보고서는 건드리지 않는다. 기본은 미리보기이고 `--apply`에서만 잠금을 잡고 지운다.
- **작업 로그·진행 표시**(`src/web-jobs.js`, `public/assets/progress.js`): 사용자가 읽는 로그는 대상(대화·프로젝트·목록) 하나가 끝날 때마다 한 줄이다(`jobItem`: `✓ 제목 변경  이전 → 새 제목`, `✓ 프로젝트 이동`, `✓ 삭제후보로 이동`, `✓ 본문 받음`·`본문 재활용`, `✓ 프로젝트 읽음`, `⚠ 건너뜀`, 실패 `✗`). 대상별 동사는 번역 사전의 `log.verb.*` 키로 정의한다. 이 실행에 이미 받아 둔 본문(자동 재개로 다시 도는 경우)은 줄을 찍지 않는다. ChatGPT 요청 줄(`stage: request`)은 `data/jobs/*.jsonl`에만 남고 `publicJob`이 화면용 이벤트에서 뺀다("상세 기록 보기"는 파일 전체를 읽는다). 프로젝트 목록 읽기와 삭제후보 다시 확인은 `job.task`(`projects`·`trash`)로 수집과 구분하며 정리 단계를 옮기지 않는다. 사용자가 멈춘 작업은 오류가 아니라 중단으로 알린다. 진행률·지금 처리 중인 대상은 로그에 줄을 쌓지 않고 `job.progress`·`job.currentItem`으로만 낸다. 적용은 제목 변경·삭제와 프로젝트 이동을 합친 전체 진행도(`overallIndex/overallTotal`, 시작 때 `job.overall`로 총량을 정한다)와 전체 기준 남은 시간을 내고, 마지막 검증·보고서 작성이 남은 동안 바는 99%에서 멈춘다. 마지막 이벤트가 `rate-limit`·`relay-down`·`retry`이면 `publicJob`이 `waiting`을 내고 진행바가 주황색이 된다. 종류별 누계는 `job.counts`다.
- **개발·시험용 환경 변수**(`src/config.js`만 읽는다): `MAINTENANCE_PORT`, `MAINTENANCE_REQUEST_DELAY_MS`, `MAINTENANCE_RELAY_BACKOFF_MS`, `MAINTENANCE_RESUME_WAIT_SECONDS`, `MAINTENANCE_ROOT`. 실제 사용에서는 설정하지 않는다.

### 수집 범위와 옵션

| 수집 범위 | 맞는 상황 |
| --- | --- |
| 프로젝트에 넣지 않은 대화 | 최근 14일·30일·전체 기간에서 흩어진 대화를 찾는다. 배치 제안에는 이전에 확인한 프로젝트를 참고한다. |
| 특정 프로젝트의 대화 | 지정한 프로젝트의 대화를 확인한다. **프로젝트 목록 읽기** 후 한 개 이상 고른다. 링크가 목록에 없으면 목록을 새로 읽는다. |
| 최근 며칠 안에 수정한 대화 | 최근 작업을 훑는다. 주 목록 특성상 프로젝트 안 대화가 일부 빠질 수 있다. |
| 아직 정돈되지 않은 대화 | 새로 생겼거나 바뀐 대화부터 본다. 표준 제목이 세 건 연속 나오면 멈춘다. |
| 모든 대화 | 보관된 대화까지 포함해 [ChatGPT 계정의 프로젝트와 대화](OVERHAUL.md)를 재정비한다. |

받지 못한 대화는 기본적으로 4회 실패 후 건너뛰며 다음 수집에서 다시 시도할 수 있다. **표준 제목인 대화는 받지 않기**는 제목만 정리할 때 쓰는 옵션이다. 그 대화의 프로젝트 배치도 점검하려면 기본값인 꺼짐을 쓴다.

### 수집·적용 재개

같은 범위로 수집하면 받아 둔 본문부터 이어간다. 화면에 **받은 N건으로 분류 진행**이 보이면 지금까지 받은 대화만 제안 대상으로 삼을 수 있다. 다른 범위의 새 수집을 확정하면 현재 작업이 바뀌고 기존 작업 파일은 데이터 폴더에 남는다.

중단된 적용은 같은 실행에서 **이어서 적용**을 누르면 영수증을 기준으로 이어간다. `Uncertain in-progress receipt actions`는 쓰기를 반복하기 전에 원격 상태를 확인해야 하는 중단이다. 적용 후 보고서는 `runs/<실행>/report.md`, 진행 기록은 화면의 **최근 작업**에서 찾는다.

### 삭제후보 확인

검토 화면의 **프로젝트 목록 읽기**로 이동 대상을 불러올 수 있다. 삭제후보를 옮길 곳 또는 **이동 없이 표시만**을 고른다. 기본 프로젝트는 기록된 대상, 목록에 있는 기본 이름의 ♻️ 접두사 버전, 화면 언어의 기본 이름 순으로 결정한다. 후보가 남아 있는 동안에는 다른 프로젝트를 새 이동 대상으로 지정할 수 없다. 표시만 한 대화는 결과 화면의 안내에 따라 ChatGPT에서 직접 처리한다. 옮겨 둔 대화는 **삭제후보 확인**에서 처리한다. 기본은 **그대로 두기**이며, **영구 삭제**나 **복원**(복원할 프로젝트 지정)을 고른 대화만 **확정하고 적용**과 확인 창을 거쳐 반영한다. ChatGPT에서 직접 옮기거나 지우거나 제목을 바꾼 항목은 **ChatGPT에서 다시 확인**으로 목록에 맞춘다.

삭제후보의 제목을 바꾼 뒤 삭제를 확정하는 실행은 현재 제목을 반영한 본문 사본을 만든다. `backupWithCurrentTitle`은 제목만 맞추며 본문의 `mapping` 해시는 그대로 둔다. 그 사이 원격 제목이 바뀌면 적용에서 멈춘다.

## 데이터와 코드의 분리

| 대상 | 위치 | Git |
| --- | --- | --- |
| 코드·테스트·기준 문서 | 저장소 | 추적 |
| 실행 산출물 `runs/` (후보 본문, 제안, 승인, 계획, 영수증, 결과) · 삭제후보 목록 `trash.json` · 알려진 프로젝트 `known-projects.json` · 작업 로그 `jobs/` | 데이터 폴더 | 제외 |
| 분류체계 `classification-taxonomy.md` | 데이터 폴더 | 제외 |
| 분석용 내보내기 ZIP과 통합 결과 `analysis/dataset.zip` | 데이터 폴더 | 제외 |
| 세션 토큰·쿠키 | 브라우저 안에만 | 제외 |

기본 데이터 폴더는 `<repo>/data/`다. 실행 중복은 데이터 폴더의 잠금으로 막는다. 정리는 한 컴퓨터에서 진행하고 다른 컴퓨터에서 시작할 때는 그곳에서 다시 수집한다.

위치는 `--data-dir` 인자 또는 Git에서 제외하는 `.local/config.json`의 `dataDir`로 바꾼다. 상대 경로는 앱 폴더 기준이다. 같은 파일의 `trash`는 삭제후보 처리 기본값이다. 프로젝트 이름을 문자열로 적는다.

```json
{
  "dataDir": "data",
  "trash": { "mode": "auto" },
  "updateCheck": true
}
```

각 키는 생략할 수 있다. 경로를 바꿀 때는 사용할 폴더 경로로 `dataDir`을 바꾼다.

| 설정 | 동작 |
| --- | --- |
| `"trash": { "mode": "auto" }` | 위 기본 프로젝트로 옮긴다. 화면 언어의 기본 이름은 한국어 `삭제후보`, 영어 `Deletion Candidates`다. 대상이 없으면 생성한다. |
| `"trash": { "mode": "fixed", "name": "프로젝트 이름" }` | 이름으로 지정한 프로젝트로 옮긴다. 대상이 없으면 기본 이름을 쓴다. |
| `"trash": { "mode": "none" }` | 현재 위치에서 삭제후보로 표시한다. |

`updateCheck`(기본 `true`)는 새 버전 확인이다. 앱을 켤 때 로컬 서버가 GitHub의 최신 Release를 한 번 읽고, 지금 버전보다 높으면 화면 위쪽에 알린다. 내보내는 데이터는 없고 확인에 실패하면 알림 없이 동작한다. 업데이트는 화면의 요청문을 받은 에이전트가 릴리스 태그까지 `git merge --ff-only`로 진행하며 앱은 자기 코드를 바꾸지 않는다. `MAINTENANCE_ROOT`를 쓰는 자동 시험·모의 서버는 확인하지 않는다.

## 분석용 자료 합치기

[수집본을 합치는 명령](../README.md#여러-컴퓨터의-수집본-합치기)은 README에 있다. 가져오기를 확정하면 분석 폴더에서 가져오기를 직렬화하고 `analysis/dataset.zip`을 원자적으로 갱신한다. ZIP은 앱이 생성한 형식 버전과 파일별 SHA-256을 검사한 뒤 메모리에서 읽는다. 가져오기와 내보내기는 압축 전 128 MiB까지 지원한다.

가져오기가 강제 종료돼 다음 가져오기가 막히면, 가져오기 명령이 모두 종료된 것을 확인한 뒤 데이터 폴더의 빈 `analysis/.import-lock` 폴더를 삭제하고 다시 실행한다.

- `conversations.jsonl`은 대화 ID당 한 줄이다. 본문 버전은 `mapping` 해시와 현재 분기 노드로 구분한다. 서로 다른 본문 버전의 수정 시각이 겹치거나 시각을 알 수 없어 최신 버전을 정할 수 없으면 `needsReview`에 표시한다. 출처 실행 ID와 수집 시각은 각 본문 버전과 목록 기록에 남긴다. 제목과 프로젝트 이름은 마지막 목록 기록에서도 볼 수 있다.
- `activity.jsonl`은 수집 범위·시점, 사용자 확정 결정, 개별 적용 결과, 수집 누락·오류를 기록한다. 결정과 적용 결과는 별개로 집계하며 적용 결과의 성공 여부와 확인 상태를 보존한다. 원본에 시각이 없는 결정·결과의 시각은 비워 둔다. 같은 실행의 동일한 기록은 한 번 세고 다른 실행의 작업은 남긴다.
- `manifest.json`에는 데이터 형식 버전, 집계, 파일별 체크섬이 있다. 두 컴퓨터에 남은 본문만 합칠 수 있다. 목록에만 있는 대화는 본문 없음으로 남고 첨부는 원본 메시지에 포함된 참조만 남는다. 작업 초안, 상세 요청 로그, Codex 제목 정리 기록은 분석 ZIP의 범위 밖이다.

## 유지하는 안전장치

- **rate limit 대응** — 전역 쿨다운, 지수 백오프, 요청 간 간격. 초기 개발에서 과다 요청으로 일시 차단을 겪었고, 2026-09-12 대량 적용에서도 `429`가 지속됐다. 반드시 유지한다.
- **변경 직전 검증** — 쓰기 직전에 현재 제목과 프로젝트처럼 계획의 전제가 되는 상태를 확인한다. 전제가 달라졌으면 해당 적용을 멈춘다.
- **확인 문구** — 파괴적 계획(삭제 포함)은 정확한 확인 문구가 일치해야 실행한다.
- **묶음 크기 제한** — 계획 하나는 최대 25건이며 큰 프로젝트는 같은 프로젝트를 가리키는 타깃 여러 개로 나뉜다(총 600건, `compileProjectRouting`). 이 한도가 사용자 오류로 보이면 분할이 깨진 것이다.
- **대화별 재조회 검증** — 제목 변경·삭제·이동은 적용하면서 대화마다 다시 읽어 확인하고 영수증에 남긴다. 전체를 다시 읽는 검증은 없다. 결과 화면의 프로젝트별 변화는 스캔 카탈로그에 승인된 결정을 반영한 예상과 대조하며, 읽지 않은 프로젝트의 대화 수는 지어내지 않는다(`null`).
- **작업 폴더는 앱 폴더로 고정** — `src/launcher.js`가 더블클릭이나 다른 터미널 위치에서 켜도 앱 폴더를 기준으로 실행한다. 요청으로 작업 폴더를 바꿀 수 없다. 모의 서버는 임시 폴더를 쓴다. 앱은 실행한 창의 전경 프로세스로 하나만 켜지며 `npm run status`와 `npm run stop`으로 확인·종료할 수 있다.
- **삭제는 기본이 아니다** — 삭제후보는 삭제후보 프로젝트로 옮기고 영구 삭제는 명시적으로 켜야 한다. 앱은 원격 변경 op를 승인 흐름 밖에서 실행하는 경로를 두지 않는다.
- **삭제 후보 본문 확인** — 영구 삭제 계획은 수집한 대화 본문 사본을 요구한다. 적용 전 일치 여부를 검사하고 사본은 데이터 폴더에 남긴다. 다운로드한 원본 JSON은 읽기 전용으로 다룬다. 이 사본의 범위는 수집한 대화에 한정된다.
- **모호한 쓰기 결과** — 프로젝트 생성처럼 응답이 실패해도 실제로는 반영됐을 수 있는 요청은 자동 재시도하지 않고 원격 목록을 다시 읽어 대조한다.

## 개발·시험

`node dev/fake-server.js`는 모의 ChatGPT 계정(`test/support/fake-chatgpt.js`, 429·무응답·지연 주입 가능)을 릴레이 브로커에 붙이고 임시 작업 폴더에서 서버를 띄운다. `test/e2e-flow.test.js`는 같은 서버를 자식 프로세스로 띄워 수집부터 결과까지의 API 흐름, 429 자동 재개, 삭제후보 이동·삭제 확정·복원을 시험한다. 이동 없이 표시한 삭제후보의 집계는 `test/summary.test.js`에서 확인한다.
