// 분류 제안을 받는 패널.
import { t } from "/assets/language.js";
import { S } from "/assets/state.js";
import { h } from "/assets/dom.js";
import { api, copyButton, fail, post } from "/assets/net.js";
import { refreshSession } from "/assets/session-client.js";
import { skippedCallout } from "/assets/panel-scan.js";

// ---------- step 2: proposal ----------
export function proposalPanel() {
  const run = S.session.run;
  const prompt = t("proposal.agentPrompt");
  const paste = h("textarea", { rows: "6", "aria-label": t("proposal.pasteJson"), placeholder: t("proposal.pasteJson") });
  const copy = copyButton(prompt, t("proposal.copy.prompt"), "btn");
  // 앱 폴더를 열 수 없는 AI에게 줄 요청문. 대화 발췌까지 들어 있어 길다.
  const copyStandalone = copyButton(async () => (await api("/maintenance/proposal")).claudePrompt || prompt, t("proposal.copyStandalone"));
  const load = h("button", { class: "btn ghost", type: "button", onclick: async () => {
    if (!paste.value.trim()) { paste.focus(); return; }
    try { await post("/maintenance/proposal", { proposalJson: paste.value }); await refreshSession(); } catch (e) { fail(e); }
  } }, t("proposal.loadProposal"));
  const titles = h("input", { type: "checkbox" });
  const existing = h("input", { type: "checkbox" });
  const noTrash = h("input", { type: "checkbox" });
  const minimal = h("input", { type: "checkbox" });
  // 이번 수집이 아는 프로젝트가 하나도 없으면 "기존 프로젝트로만"은 프로젝트를 아예 제안하지 말라는 뜻이 된다.
  const noProjects = h("p", { class: "small down", text: t("proposal.noKnownProjects") });
  const saving = h("span", { class: "small muted", role: "status" });
  let saved = run.proposalOptions;
  const display = () => {
    titles.checked = saved?.titlesOnly ?? false;
    existing.checked = saved?.existingProjectsOnly ?? false;
    noTrash.checked = saved?.noTrashSuggestions ?? false;
    minimal.checked = saved?.minimalReply ?? true;
    titles.disabled = minimal.disabled = copy.disabled = load.disabled = false;
    existing.disabled = noTrash.disabled = titles.checked;
    noProjects.hidden = !(run.knownProjects === 0 && existing.checked && !titles.checked);
    saving.textContent = "";
  };
  const save = async () => {
    const options = { titlesOnly: titles.checked, existingProjectsOnly: existing.checked, noTrashSuggestions: noTrash.checked, minimalReply: minimal.checked };
    titles.disabled = existing.disabled = noTrash.disabled = minimal.disabled = copy.disabled = load.disabled = true;
    saving.textContent = t("proposal.savingOptions");
    try {
      saved = await post("/maintenance/proposal/options", { runId: run.id, options });
    } catch (e) { fail(e); }
    finally { display(); }
  };
  for (const input of [titles, existing, noTrash, minimal]) input.addEventListener("change", save);
  display();
  return h("div", {},
    h("div", { role: "group", "aria-label": t("proposal.options") },
      h("label", { class: "check" }, titles, t("proposal.titlesOnly")),
      h("label", { class: "check" }, existing, t("proposal.existingProjectsOnly")), noProjects,
      h("label", { class: "check" }, noTrash, t("proposal.noTrashSuggestions")),
      h("label", { class: "check" }, minimal, t("proposal.minimalReply")),
      saving),
    h("p", { class: "muted", text: t("proposal.sendPrompt") }),
    run?.standardTitlesExcluded ? h("p", { class: "muted small", text: t("proposal.skippedStandardTitles", { count: run.standardTitlesExcluded }) }) : null,
    run?.skipped?.length ? skippedCallout(run.skipped) : null,
    h("div", { class: "callout", text: prompt }),
    h("div", { class: "row" }, copy),
    h("details", {}, h("summary", { text: t("proposal.pasteManually") }),
      h("div", { class: "body stack" }, h("p", { class: "small", text: t("proposal.standaloneHelp") }), h("div", { class: "row" }, copyStandalone),
        paste, h("div", { class: "row" }, load))));
}
