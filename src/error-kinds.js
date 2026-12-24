// 오류의 종류를 문장이 아니라 코드로 구분한다. 화면 문구(번역)를 고쳐도 자동 재개·오류 안내가 달라지지 않게 하려는 것이다.
// 새 오류는 발생 지점에서 종류를 붙인다. 종류가 없는 오류에는 기존 문장 판별을 적용한다.
export const KIND = Object.freeze({
  relayDown: "relay-down",
  relayTimeout: "relay-timeout",
  relayReplaced: "relay-replaced",
  projectNotFound: "project-not-found",
  staleTitle: "stale-title",
  renameVerification: "rename-verification",
  uncertainWrite: "uncertain-write",
  remoteAuth: "remote-auth",
  rateLimited: "rate-limited",
  remoteServer: "remote-server",
  remoteNotFound: "remote-not-found",
  remoteHttp: "remote-http",
});

export function withKind(error, kind) {
  error.kind = kind;
  return error;
}

export function httpFailureKind(status) {
  if (status === 401 || status === 403) return KIND.remoteAuth;
  if (status === 404 || status === 410) return KIND.remoteNotFound;
  if (status === 429) return KIND.rateLimited;
  if (status === 599) return KIND.relayTimeout;
  if (status >= 500 && status < 599) return KIND.remoteServer;
  return KIND.remoteHttp;
}

// 사용자가 버튼을 다시 누르지 않아도 기다렸다가 이어서 해도 되는 종류.
const TRANSIENT_KINDS = new Set([KIND.relayDown, KIND.relayTimeout, KIND.relayReplaced, KIND.rateLimited, KIND.remoteServer]);
const TRANSIENT_EXTERNAL = /429|rate.?limit|timed out|HTTP 5\d\d|HTTP 599|disconnected|not connected/i;

export function isTransientFailure(error) {
  if (error?.kind) return TRANSIENT_KINDS.has(error.kind);
  return TRANSIENT_EXTERNAL.test(String(error?.message || error));
}
