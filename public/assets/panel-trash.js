// 삭제후보 확인 패널: 삭제후보 프로젝트에 옮겨 둔 대화를 삭제하거나 원래 자리로 되돌린다.
import { t } from "/assets/language.js";
import { isNormalizedTitle } from "/assets/shared/title-rules.js";
import { S } from "/assets/state.js";
import { $, ask, fill, h } from "/assets/dom.js";
import { openWorkScope, pendingRunLabel, startTrashSync } from "/assets/panel-scan.js";
import { api, fail, failPanel, notify, post } from "/assets/net.js";
import { refreshSession } from "/assets/session-client.js";
import { workProjectName } from "/assets/shared/work-chat.js";
import { item, reviewTitleInput } from "/assets/panel-review.js";

// 대화마다 고른 것(id -> { decision: "" | "delete" | "keep", project, title }). 처음에는 아무것도 고르지 않은 상태이며,
// 고른 대화만 처리한다. 목록을 다시 읽어도 남아 있는 대화의 선택은 유지한다.
let choices = new Map();

// ---------- 삭제후보 확인 ----------
export async function loadTrash() {
  let data;
  try { data = await api("/maintenance/trash"); } catch (e) { failPanel(e, loadTrash); return; }
  if (!data.items.length) { fill($("panel"), h("p", { class: "chip good", text: t("trash.empty") })); return; }
  choices = new Map(data.items.map((i) => [i.conversationId, choices.get(i.conversationId)
    || { decision: "", project: i.intendedTarget || i.fromProject || "", title: "" }]));
  const projects = (S.session?.knownProjects?.projects || []).map((p) => p.name).filter((n) => !data.projects.includes(n));
  // 따로 모은 (work) 프로젝트에서는 골라낼 것이 없다.
  const workSources = data.projects.filter((name) => workProjectName(name) !== name);
  const picked = (decision) => data.items.filter((i) => choices.get(i.conversationId).decision === decision);

  const total = h("strong");
  const apply = h("button", { class: "btn", type: "button", onclick: () => applyTrash(data.items, picked) }, t("trash.confirmApply"));
  const sync = () => {
    const [deletes, restores] = [picked("delete").length, picked("keep").length];
    total.textContent = t("trash.delete.restore", { deleteCount: deletes, restoreCount: restores, leaveCount: data.items.length - deletes - restores });
    apply.disabled = !(deletes + restores) || !S.session?.relay?.connected;
  };
  // 한 줄만 다시 맞춘다. 목록 전체를 다시 그리면 스크롤과 입력 위치를 잃는다.
  const rows = data.items.map((i) => {
    const c = choices.get(i.conversationId);
    const project = h("select", { "aria-label": t("trash.noDestination"), onchange: () => { c.project = project.value; } },
      h("option", { value: "", text: t("trash.noDestination") }), ...[...new Set([c.project, ...projects].filter(Boolean))].map((n) => h("option", { value: n, text: n })));
    const title = isNormalizedTitle(i.title) ? null : reviewTitleInput(c.title, { placeholder: t("review.newTitleLabel"), onchange: () => { c.title = title.value.trim(); show(); } });
    const decision = h("select", { "aria-label": t("trash.decision"), onchange: () => { c.decision = decision.value; show(); sync(); } },
      h("option", { value: "", text: t("trash.leave") }), h("option", { value: "delete", text: t("trash.delete") }), h("option", { value: "keep", text: t("trash.restore") }));
    const show = () => {
      decision.value = c.decision; project.value = c.project;
      project.hidden = c.decision !== "keep";
      if (title) { title.hidden = c.decision !== "keep"; title.classList.toggle("invalid", !isNormalizedTitle(c.title)); }
    };
    show();
    const row = item(i.title, t("trash.moved.from", { project: i.fromProject || t("trash.no.project"), reason: i.reason || "" }), [decision, project]);
    if (title) row.append(title);
    return { row, show };
  });
  const all = (value) => () => { for (const c of choices.values()) c.decision = value; for (const { show } of rows) show(); sync(); };
  fill($("panel"),
    h("p", { class: "muted", text: t("trash.help", { project: data.projects.join(", ") }) }),
    h("div", { class: "row" }, h("button", { class: "btn ghost", type: "button", "data-needs-relay": true, disabled: !S.session?.relay?.connected, onclick: startTrashSync }, t("trash.refresh")),
      workSources.length ? h("button", { class: "btn ghost", type: "button", onclick: () => openWorkScope(workSources) }, t("trash.pickWork")) : null),
    h("div", { class: "row" }, h("button", { class: "btn link", type: "button", onclick: all("delete") }, t("trash.delete.all")),
      h("button", { class: "btn link", type: "button", onclick: all("keep") }, t("trash.restore.all")),
      h("button", { class: "btn link", type: "button", onclick: all("") }, t("trash.leave.all"))),
    h("div", {}, rows.map(({ row }) => row)),
    h("div", { class: "row applybar" }, total, apply));
  sync();
  if (!S.live.includes(sync)) S.live.push(sync);
}

async function applyTrash(items, picked) {
  const [deletes, restores] = [picked("delete"), picked("keep")];
  const untitled = restores.filter((i) => !isNormalizedTitle(i.title) && !isNormalizedTitle(choices.get(i.conversationId).title));
  if (untitled.length) { notify(t("trash.restoreTitlesHelp", { count: untitled.length })); return; }
  const homeless = restores.filter((i) => !choices.get(i.conversationId).project);
  if (homeless.length) { notify(t("trash.restoreProjectHelp", { count: homeless.length })); return; }
  const replaced = pendingRunLabel();
  const lines = [restores.length ? t("trash.restoreNote", { count: restores.length }) : "", replaced ? t("trash.replacesRun", { cleanup: replaced }) : ""].filter(Boolean);
  if (!await ask({ title: t("trash.confirmTitle", { deleteCount: deletes.length, restoreCount: restores.length }), lines, ok: t("review.applyStart"),
    ack: deletes.length ? t("review.confirmPermanent", { count: deletes.length }) : null })) return;
  try {
    await post("/maintenance/trash/prepare", { decisions: [...deletes, ...restores].map((i) => { const c = choices.get(i.conversationId);
      return { conversationId: i.conversationId, decision: c.decision, projectName: c.project, newTitle: c.decision === "keep" && !isNormalizedTitle(i.title) ? c.title : undefined }; }) });
    await post("/maintenance/apply", { confirmDeletes: deletes.length > 0 });
    choices = new Map();
    S.view = null; S.forceStep = null; S.panelKey = ""; await refreshSession();
  } catch (e) { fail(e); }
}
