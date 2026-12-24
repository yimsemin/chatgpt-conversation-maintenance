// 서버 호출, 오류 알림.
import { errorExplanation, locale, t } from "/assets/language.js";
import { $, dotted, fill, h } from "/assets/dom.js";

export async function api(url, options) {
  const response = await fetch(url, { cache: "no-store", ...options, headers: { "Content-Type": "application/json", "X-Maintenance-Language": locale, ...(options?.headers || {}) } });
  const data = await response.json().catch(() => ({}));
  if (!response.ok) throw Object.assign(new Error(data.error?.message || `HTTP ${response.status}`), { detail: data.error });
  return data;
}

// 새 동작을 시작하면 지난 알림은 닫는다(이미 해결한 오류가 화면에 남지 않게).
export function post(path, body = {}) {
  $("toast").hidden = true;
  return api(path, { method: "POST", body: JSON.stringify(body) });
}

let closeTimer = null;
function show(level, message, detail, ...buttons) {
  const box = $("toast");
  clearTimeout(closeTimer);
  box.className = `toast ${level}`;
  box.setAttribute("role", level === "error" ? "alert" : "status");
  fill(box, h("strong", { text: message }), detail ? h("pre", { text: detail }) : null,
    h("div", { class: "row" }, h("button", { class: "btn ghost", type: "button", onclick: () => { box.hidden = true; } }, t("net.close")), ...buttons));
  box.hidden = false;
}

// 안내: 읽고 나면 할 일이 없으므로 저절로 닫힌다.
export function notify(message, detail = "") {
  show("info", message, detail);
  closeTimer = setTimeout(() => { $("toast").hidden = true; }, 8000);
}

// 오류: 사용자가 닫을 때까지 남고 내용을 복사할 수 있다.
function toast(message, detail = "") {
  show("error", message, detail, copyButton([message, detail].filter(Boolean).join("\n"), t("net.copy.error")));
}

// 누르면 내용을 복사하고 잠시 "복사됨"을 보이는 버튼. 브라우저가 복사를 막으면 직접 고를 수 있게 내용을 보여 준다.
// content 는 문자열이거나 문자열을 돌려주는 (비동기) 함수다.
export function copyButton(content, label, className = "btn ghost") {
  const button = h("button", { class: className, type: "button", onclick: async () => {
    let text = "";
    try { text = typeof content === "function" ? await content() : content; } catch (error) { fail(error); return; }
    try { await navigator.clipboard.writeText(text); } catch { show("info", t("net.copyFailed"), text); return; }
    button.textContent = t("net.copied");
    setTimeout(() => { button.textContent = label; }, 2000);
  } }, label);
  return button;
}

function friendly(error) {
  const explain = errorExplanation(error?.detail);
  if (explain) {
    // 앱이 쓴 안내 문장은 제목이 곧 원문(또는 그 번역)이므로 원문을 다시 붙이지 않는다.
    const raw = error.detail.message || "";
    const repeated = raw === explain.title || (raw === error.detail.explain.title && explain.titleContent?.key !== "error.generic.title");
    return [explain.title, [explain.action, repeated ? "" : raw].filter(Boolean).join("\n\n")];
  }
  const message = String(error?.message || error);
  if (/failed to fetch|networkerror|load failed/i.test(message)) return [t("net.serverUnreachable"), t("net.runNpmApp")];
  return [message, ""];
}

export const fail = (error) => { const [m, d] = friendly(error); toast(m, d); };

// 패널 내용을 불러오지 못했을 때 "불러오는 중"에 멈춰 있지 않도록 이유와 다시 시도 버튼을 그 자리에 보인다.
export function failPanel(error, retry, ...extra) {
  const [title, detail] = friendly(error);
  fill($("panel"), h("div", { class: "callout bad", role: "alert" }, h("strong", {}, ...dotted(title)), detail ? h("p", { text: detail }) : null),
    h("div", { class: "row" }, ...extra, h("button", { class: "btn ghost", type: "button", onclick: retry }, t("net.retry"))));
}
