// 환경 변수로 바꿀 수 있는 값의 단일 목록. 기본값이 실제 사용값이며, 나머지는 자동 시험·개발용이다.
// 여기 없는 환경 변수는 읽지 않는다.
export const CONFIG = Object.freeze({
  // 앱 폴더(저장소 폴더). 자동 시험·모의 서버가 임시 폴더를 쓸 때만 바꾼다. 실제 사용에서는 설정하지 않는다.
  get root() { return process.env.MAINTENANCE_ROOT || ""; },
  // 서버 포트. 시험이 실제 앱과 겹치지 않게 할 때만 바꾼다.
  port: Number(process.env.MAINTENANCE_PORT) || 8523,
  // 새 버전을 확인하는 주소. 자동 시험·모의 서버(MAINTENANCE_ROOT)에서는 확인하지 않는다.
  get releaseUrl() {
    return process.env.MAINTENANCE_RELEASE_URL
      || (process.env.MAINTENANCE_ROOT ? "" : "https://api.github.com/repos/yimsemin/chatgpt-conversation-maintenance/releases/latest");
  },
  // 읽기 요청 사이의 간격(ms). 설정하면 적응형 간격 조절을 끄고 이 값을 쓴다(시험에서 0).
  requestDelayMs: process.env.MAINTENANCE_REQUEST_DELAY_MS === undefined ? undefined : Number(process.env.MAINTENANCE_REQUEST_DELAY_MS),
  // 429·5xx 재시도 백오프의 시작값(ms).
  relayBackoffMs: Number(process.env.MAINTENANCE_RELAY_BACKOFF_MS) || 5000,
  // 자동 재개 대기의 시작값(초). 시도마다 늘어 최대 30분.
  resumeWaitSeconds: Number(process.env.MAINTENANCE_RESUME_WAIT_SECONDS) || 300,
});
