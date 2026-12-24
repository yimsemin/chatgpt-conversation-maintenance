import { KIND } from "./error-kinds.js";
import { fallbackLocale, message, messageText } from "./i18n.js";

// 내부 오류 문장(영문·검증 메시지)을 사용자가 바로 행동할 수 있는 "무슨 일 + 무엇을 하면 되는가"로 바꾼다.
// 순서가 중요하다: 더 구체적인 패턴이 앞에 온다.
// recovery: 화면이 오류 옆에 보여 줄 "다시 시작" 동작. rescan = 같은 범위를 다시 수집해 최신 상태를 읽는다.
const RULES = [
  { kind: KIND.staleTitle, test: /Remote title does not match|Backup title does not match|Remote conversation ID does not match/i,
    key: "staleTitle",
    recovery: "rescan" },
  { kind: KIND.uncertainWrite, test: /Uncertain in-progress receipt actions/i,
    key: "uncertainWrite" },
  { test: /\block\b/i,
    key: "locked" },
  { kind: KIND.remoteAuth, test: /HTTP 40[13]|accessToken|session lookup|session has no access token/i,
    key: "auth" },
  { kind: KIND.remoteNotFound, test: /HTTP 4(04|10)/i,
    key: "notFound" },
  { kind: KIND.rateLimited, test: /HTTP 429|rate.?limit|429/i,
    key: "limited" },
  { kind: KIND.relayTimeout, test: /timed out|HTTP 599|page-timeout/i,
    key: "timeout" },
  { kind: KIND.relayReplaced, test: /Relay client was replaced|relay page disconnected/i,
    key: "relayChanged" },
  { kind: KIND.relayDown, test: /relay.*not connected|ChatGPT relay page/i,
    key: "relayDown" },
  { kind: KIND.remoteServer, test: /HTTP 5\d\d/i,
    key: "remote" },
  { key: "cancelled" }, // 문장이 아니라 diagnostic(error.cancelled.title)로만 알아본다.
  { test: /INTERRUPTED/,
    key: "interrupted" },
];

export function explainError(text, diagnostic, kind = null) {
  const rule = diagnostic
    ? RULES.find(({ key }) => diagnostic.key === `error.${key}.title`)
    : kind ? RULES.find((item) => item.kind === kind) : RULES.find(({ test }) => test?.test(String(text || "")));
  const titleContent = diagnostic || message(rule ? `error.${rule.key}.title` : "error.generic.title");
  // 앱이 직접 쓴 안내 문장은 그 자체가 할 일을 알려 준다. 뜻을 모르는 오류만 에이전트에게 알려 달라고 한다.
  const actionContent = rule ? message(`error.${rule.key}.action`) : diagnostic ? null : message("error.generic.action");
  return {
    title: rule || diagnostic ? messageText(fallbackLocale, titleContent) : String(text || "").split("\n")[0].slice(0, 160) || messageText(fallbackLocale, titleContent),
    action: messageText(fallbackLocale, actionContent),
    titleContent, actionContent,
    ...(rule?.recovery ? { recovery: rule.recovery } : {}),
  };
}
