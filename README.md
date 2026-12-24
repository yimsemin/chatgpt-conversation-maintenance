# ChatGPT 대화 정리

ChatGPT 대화의 제목을 정돈하고 관련 대화를 프로젝트로 모으는 로컬 앱입니다. Codex나 Claude Code가 제목·프로젝트 이동·삭제후보를 제안하고, 사용자가 화면에서 적용할 변경을 고릅니다. 삭제후보는 기본적으로 별도 프로젝트에 모읍니다.

![수집 화면에서 프로젝트에 넣지 않은 대화와 최근 14일을 선택한 모습](docs/screenshots/collect.png)

화면 예시는 모의 데이터를 사용했습니다.

## 빠른 시작

### 에이전트에게 설치 요청하기

macOS 또는 Windows에서 Node.js 24 이상과 ChatGPT에 로그인할 브라우저가 필요합니다. Codex나 Claude Code에 아래 요청문을 보냅니다.

**한국어**

> https://github.com/yimsemin/chatgpt-conversation-maintenance 저장소를 내 컴퓨터에 내려받고 실행할 수 있게 준비해줘. AGENTS.md를 읽고 Node.js 버전과 설치 상태를 확인해. 준비가 끝나면 프로젝트 폴더 위치와 내가 직접 할 다음 단계만 한국어로 알려줘.

**English setup**

> Download https://github.com/yimsemin/chatgpt-conversation-maintenance to my computer and get it ready to run. Read AGENTS.md and check that Node.js 24 or later is available. Then tell me where the folder is and walk me through my first cleanup in English, using the app’s English labels.

### 첫 정리하기

1. **앱 켜기.** 설치한 폴더에서 macOS는 `start-local.command`, Windows는 `start-local.cmd`를 더블클릭합니다. 터미널 창을 닫으면 앱이 꺼집니다.
2. **ChatGPT 연결하기.** 처음 실행하면 브라우저에 연결 안내가 열립니다. 안내에 따라 **ChatGPT → 대화 정리** 버튼을 브라우저의 북마크바에 끌어다 놓고, `chatgpt.com`에 로그인한 탭에서 그 북마크를 누릅니다. 수집과 적용 중에는 ChatGPT 탭과 새로 열린 정리 창을 닫거나 최소화하지 않습니다.
3. **수집하기.** 처음에는 **프로젝트에 넣지 않은 대화**에서 **최근 14일**을 고릅니다. 기존 프로젝트로 옮기는 제안도 받으려면 **프로젝트 목록 읽기**를 먼저 누르고, 이어서 **이 범위 수집**을 누릅니다. [수집 범위와 옵션](docs/ARCHITECTURE.md#수집-범위와-옵션)
4. **제안 받기.** 수집이 끝나면 **요청문 복사**를 누르고, 설치한 폴더를 연 Codex나 Claude Code에 붙여넣습니다. 에이전트가 제안을 만들면 앱에 검토 화면이 열립니다.
5. **검토하고 적용하기.** 제목과 이동할 프로젝트, 삭제후보를 확인하고 필요한 항목을 고칩니다. **검토하고 적용**을 누른 뒤 확인 창에서 **적용 시작**을 눌러야 ChatGPT에 변경이 반영됩니다.

![검토 화면의 변경 요약, 삭제후보 처리 옵션, 검토하고 적용 버튼](docs/screenshots/review.png)

앱에서 오류가 나면 **오류 복사**로 내용을 복사해 에이전트에게 전달합니다.

### Codex 채팅 제목 정리

앱을 켠 뒤 브라우저에서 [첫 화면](http://127.0.0.1:8523)을 열고, 화면 아래쪽의 **Codex 채팅 제목 정리**를 누릅니다. 앱을 실행한 컴퓨터에 Codex CLI 또는 Windows용 Codex 데스크톱 앱이 필요합니다. Codex 제목 정리는 북마클릿 없이 열 수 있습니다.

1. 수집 범위를 고르고 **이 범위 수집**을 누릅니다.
2. **제목 제안 요청문 복사**를 누르고 이 저장소를 연 Codex 채팅에 붙여넣습니다.
3. 검토 화면에서 새 제목을 고치거나 **제목 바꾸지 않기**를 누릅니다. 이번에 건너뛸 채팅은 체크를 풉니다.
4. **Codex 채팅 제목 N건 변경**을 누른 뒤 **적용 시작**을 확정합니다. 결과 화면에서 변경을 확인합니다.

**첫 화면으로**를 눌러 ChatGPT 대화 정리로 돌아갈 수 있습니다. 다시 Codex 제목 정리를 열면 저장된 작업이 이어집니다.

### 여러 컴퓨터의 수집본 합치기

1. 보내는 컴퓨터에서 수집이나 적용이 끝나면 터미널에서 `npm run analysis -- export`를 실행합니다. 명령이 표시한 ZIP 파일을 원하는 방법으로 옮깁니다. ZIP에는 대화 본문이 들어 있습니다.
2. 받는 컴퓨터에서 `npm run analysis -- import "옮겨온 ZIP 경로"`를 실행합니다. 이 컴퓨터에 남은 수집본과 이전에 합친 자료를 기준으로 새 대화, 중복 본문, 작업 기록, 본문 누락 건수를 보여줍니다.
3. 확인한 뒤 같은 명령에 `--apply`를 붙입니다. 데이터 폴더의 `analysis/dataset.zip`에 합친 결과가 저장됩니다. ZIP 안의 `conversations.jsonl`과 `activity.jsonl`을 대화 ID로 연결해 분석할 수 있습니다.

기본 데이터 폴더는 앱 설정을 따릅니다. 다른 폴더를 쓸 때는 두 명령 모두 `--data-dir "데이터 폴더 경로"`를 붙입니다. [통합 데이터와 집계 기준](docs/ARCHITECTURE.md#분석용-자료-합치기)

## 업데이트

새 릴리스가 있으면 앱 화면 위쪽에 **새 버전**이 표시됩니다. 누른 뒤 **업데이트 요청문 복사**를 누르고, 설치한 폴더를 연 Codex나 Claude Code에 붙여넣습니다.

**새 버전** 표시가 없는 v1.1.0 이하에서는 아래 요청문을 보냅니다.

> 이 저장소의 앱을 최신 GitHub Release로 업데이트해줘. 앱을 끄고, 직접 고친 파일이 있으면 멈추고 알려줘. 릴리스 태그까지만 `git merge --ff-only`로 올리고 data/와 .local/은 그대로 둬.

## 주의사항

- 앱은 비공식 ChatGPT 웹 API를 사용합니다. ChatGPT가 웹 서비스를 바꾸면 연결이나 정리 기능이 작동하지 않을 수 있습니다.
- 수집한 대화 사본은 기본적으로 설치 폴더의 `data/`에 저장됩니다. 분류에 사용하는 AI 서비스는 대화 발췌본을 처리합니다. [데이터와 로컬 설정](docs/ARCHITECTURE.md#데이터와-코드의-분리)
- 앱을 켤 때 새 버전이 있는지 GitHub에 한 번 묻습니다. 대화나 계정 정보는 보내지 않으며 GitHub에는 접속 IP가 전달됩니다. 끄려면 [로컬 설정](docs/ARCHITECTURE.md#데이터와-코드의-분리)의 `updateCheck`를 `false`로 둡니다.
- 옮겨 둔 대화는 **삭제후보 확인**에서 복원하거나 영구 삭제할 수 있습니다. 영구 삭제는 되돌릴 수 없습니다. 대화 보관·보관 해제와 Memory 설정은 ChatGPT에서 직접 관리합니다.

## 저장소 작업

브랜치, 로컬 검사, 릴리스 절차는 [Git·릴리스 규칙](docs/GIT.md)에 있습니다.

## 라이선스

[MIT License](LICENSE) · [Pretendard 글꼴 라이선스](docs/PRETENDARD-LICENSE.txt)
