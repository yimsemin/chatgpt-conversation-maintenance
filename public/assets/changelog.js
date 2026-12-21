// 업데이트 내역: 버전 버튼을 누르면 CHANGELOG.md 의 내용을 대화 상자로 보여 준다.
import { t } from "/assets/language.js";
import { $, fill, h } from "/assets/dom.js";
import { api, fail } from "/assets/net.js";

const heading = (section) => section.version === "Unreleased" ? t("changelog.unreleased") : `v${section.version} · ${section.date}`;

function renderSection(section) {
  return [h("h3", { text: heading(section) }),
    ...section.groups.flatMap((group) => [h("p", { class: "small muted", lang: "ko", text: group.label }),
      h("ul", { lang: "ko" }, ...group.entries.map((entry) => h("li", {}, h("strong", { text: `${entry.title}. ` }), entry.body)))])];
}

// 새 버전 알림: 버튼을 누르면 바뀐 내용과 에이전트에게 줄 업데이트 요청문을 보여 준다.
export function renderUpdateNotice(version) {
  const button = $("update");
  button.hidden = !version;
  button.dataset.version = version || "";
  button.textContent = version ? t("update.available", { version }) : "";
}

function initUpdate() {
  $("update").addEventListener("click", async () => {
    try {
      const { update } = await api("/update");
      if (!update) return;
      $("update-title").textContent = t("update.available", { version: update.version });
      $("update-prompt").textContent = t("prompt.update", { version: update.version });
      $("update-copy").textContent = t("update.copyPrompt");
      fill($("update-body"), ...update.sections.flatMap(renderSection));
      $("update-dialog").showModal();
    } catch (error) { fail(error); }
  });
  $("update-copy").addEventListener("click", async () => {
    await navigator.clipboard.writeText($("update-prompt").textContent);
    $("update-copy").textContent = t("update.copied");
  });
}

export function initChangelog() {
  initUpdate();
  $("version").addEventListener("click", async () => {
    try {
      const data = await api("/changelog");
      fill($("changelog-body"), ...data.sections.flatMap(renderSection));
      $("changelog").showModal();
    } catch (error) { fail(error); }
  });
}
