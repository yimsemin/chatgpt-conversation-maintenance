// 확인 패널(수집 범위 선택)과 적용 대기 패널.
import { errorExplanation, t } from "/assets/language.js";
import { S, hooks } from "/assets/state.js";
import { ask, h, when } from "/assets/dom.js";
import { fail, notify, post } from "/assets/net.js";
import { projectIdFromLink } from "/assets/shared/project-link.js";
import { refreshSession } from "/assets/session-client.js";

// ---------- step 1: scan ----------
const SCOPE_KINDS = [["unassigned", t("scan.scopeUnassigned")], ["project", t("scan.scopeProjects")], ["recent", t("scan.scopeRecent")], ["untidy", t("scan.scopeUntidyLong")],
  ["work", t("scan.scopeWork")],
  ["all", t("scan.allConversationsFull")]];

// 프로젝트를 골라야 하는 범위.
const needsProjectChoice = (kind) => kind === "project" || kind === "work";

// 프로젝트 없는 대화의 기간 선택지(일). 0 은 기간 제한 없음.
const UNASSIGNED_WINDOWS = [[14, t("scan.last14")], [30, t("scan.last30")], [0, t("scan.all.time")]];

// 받지 못하는 대화를 4회 실패 시 건너뛸지(기본 켬). 끄면 전부 받을 때까지 멈추고 재시도한다.
// 수집 옵션 한 줄: 체크 상자(브라우저에 기억) + 짧은 설명.
function option(key, on, label, note) {
  return h("label", { class: "check" }, h("input", { type: "checkbox", checked: on ? true : null, onchange: (e) => { try { localStorage.setItem(key, e.target.checked ? "1" : "0"); } catch {} } }),
    h("span", {}, label, h("span", { class: "muted", text: ` — ${note}` })));
}

function skipFailedOn() { try { return localStorage.getItem("app_skip_failed") !== "0"; } catch { return true; } }

function skipStandardOn() { try { return localStorage.getItem("app_skip_standard") === "1"; } catch { return false; } }

function saveScope() { try { localStorage.setItem("app_scan_scope", JSON.stringify(S.scope)); } catch {} }

export function loadScope() {
  try {
    const saved = JSON.parse(localStorage.getItem("app_scan_scope") || "null");
    if (saved?.kind) S.scope = { ...S.scope, ...saved, projectNames: Array.isArray(saved.projectNames) ? saved.projectNames : [] };
  } catch {}
  if (!SCOPE_KINDS.some(([value]) => value === S.scope.kind)) S.scope.kind = "unassigned";
  if (!UNASSIGNED_WINDOWS.some(([value]) => value === S.scope.window)) S.scope.window = 14;
}

const SCOPE_HINTS = {
  unassigned: t("scan.unassignedScopeNote"),
  project: t("scan.projectScopeNote"),
  recent: t("scan.recentScopeNote"),
  untidy: t("scan.untidyScopeNote"),
  work: t("scan.workScopeNote"),
  all: t("scan.collectAllNote"),
};

// 프로젝트가 마지막으로 쓰인 때를 사람이 읽는 말로(알 때만).
function since(iso) {
  const ms = Date.parse(iso || ""); if (!Number.isFinite(ms)) return "";
  const days = Math.floor((Date.now() - ms) / 86400000);
  return days <= 0 ? t("scan.today") : t("scan.days.ago", { days: days });
}

// 수집 범위를 고른다. 후보는 고른 범위의 대화 전부이며 지난 확인과 비교하지 않는다.
function scopePicker() {
  const s = S.session;
  const kind = h("select", { onchange: (e) => { S.scope.kind = e.target.value; saveScope(); S.panelKey = ""; hooks.render(); } },
    ...SCOPE_KINDS.map(([value, label]) => h("option", { value, text: label })));
  kind.value = S.scope.kind;
  const days = h("input", { type: "number", min: "1", max: "3650", value: String(S.scope.days || 7), size: "4",
    onchange: (e) => { S.scope.days = Math.max(1, Math.min(3650, Math.floor(Number(e.target.value)) || 7)); saveScope(); } });
  // 프로젝트 없는 대화는 기간을 좁힐 수 있다(기본 14일). 기간이 짧을수록 대화 목록을 덜 읽는다.
  const period = h("select", { onchange: (e) => { S.scope.window = Number(e.target.value); saveScope(); } },
    ...UNASSIGNED_WINDOWS.map(([value, label]) => h("option", { value: String(value), text: label })));
  period.value = String(S.scope.window);
  // 한 줄: 범위 선택 + (프로젝트 없는 대화면 기간, 최근 N일이면 일수 입력)
  const line = h("div", { class: "row" }, h("label", { class: "field inline" }, t("scan.collection.scope"), kind),
    S.scope.kind === "unassigned" ? h("label", { class: "field inline" }, t("scan.time.range"), period) : null,
    S.scope.kind === "recent" ? h("label", { class: "field inline" }, t("scan.last"), days, t("scan.days")) : null);
  // 이 범위는 프로젝트 목록을 읽지 않으므로, 아는 프로젝트가 없으면 AI가 옮길 곳을 제안할 수 없다.
  const needsProjects = S.scope.kind === "unassigned" && !s.knownProjects?.projects?.length;
  return h("div", { class: "stack" }, line, h("p", { class: "muted small", text: SCOPE_HINTS[S.scope.kind] }), needsProjectChoice(S.scope.kind) ? projectChooser() : null,
    needsProjects ? h("div", { class: "callout" }, h("p", { text: t("scan.projectsUnknown") }), projectListButton("scan.loadProjectList")) : null);
}

const projectListButton = (label) => h("button", { class: "btn ghost", type: "button", disabled: !S.session.relay?.connected, onclick: startProjectList }, t(label));

// 프로젝트를 여러 개 고른다. 최근에 쓴 프로젝트가 앞에 온다(수정 시각을 알 수 있으면 그 순서, 아니면 ChatGPT 목록 순서).
function projectChooser() {
  const s = S.session;
  const projects = s.knownProjects?.projects || [];
  // 목록에서 사라진 프로젝트(이름 변경·삭제)를 고른 채로 두면 화면에는 안 보이는데 수집만 실패한다.
  if (projects.length) S.scope.projectNames = S.scope.projectNames.filter((name) => projects.some((project) => project.name === name));
  const chosen = new Set(S.scope.projectNames);
  const count = h("span", { class: "muted small", text: t("scan.selected", { count: chosen.size }) });
  const items = projects.map((project) => {
    const box = h("input", { type: "checkbox", checked: chosen.has(project.name) ? true : null, onchange: (e) => {
      if (e.target.checked) chosen.add(project.name); else chosen.delete(project.name);
      S.scope.projectNames = projects.map((p) => p.name).filter((name) => chosen.has(name));
      count.textContent = t("scan.selected", { count: chosen.size }); saveScope();
    } });
    return h("label", { class: "check project-item" }, box, project.name, project.updatedAt ? h("span", { class: "muted small", text: ` · ${since(project.updatedAt)}` }) : null);
  });
  // 프로젝트 링크(ChatGPT에서 프로젝트를 열었을 때 주소창 주소)를 붙여 넣으면 그 프로젝트를 고른다.
  const link = h("input", { type: "text", size: "34", placeholder: t("scan.pasteLink"), onchange: (e) => {
    const id = projectIdFromLink(e.target.value); e.target.value = "";
    const project = id ? projects.find((p) => p.id === id) : null;
    if (!id) { notify(t("scan.notProjectLink"), t("scan.pasteUrlHelp")); return; }
    if (!project) { notify(t("scan.projectNotInList"), t("scan.refreshListHint")); return; }
    if (!chosen.has(project.name)) { chosen.add(project.name); S.scope.projectNames = projects.map((p) => p.name).filter((name) => chosen.has(name)); saveScope(); }
    notify(t("scan.project.selected"), project.name); S.panelKey = ""; hooks.render();
  } });
  if (!projects.length) return h("div", { class: "stack" }, h("p", { class: "muted small", text: t("scan.loadListHint") }), projectListButton("scan.loadProjectList"));
  return h("div", { class: "stack" }, h("div", { class: "row" }, count, link, projectListButton("scan.refreshProjectList")), h("div", { class: "project-list" }, items));
}

// 실행(run)에 기록된 수집 범위를 사람이 읽는 말로.
export function scopeLabel(scope) {
  if (!scope) return "";
  if (needsProjectChoice(scope.kind)) return t(scope.kind === "work" ? "scan.projectsWork" : "scan.projects", { projects: scope.projectNames.map((name) => t("common.quoted", { text: name })).join(", ") });
  if (scope.kind === "recent") return t("scan.last.days", { days: scope.days });
  if (scope.kind === "untidy") return t("scan.scopeUntidy");
  if (scope.kind === "all") return t("scan.all.conversations");
  return scope.days ? t("scan.scopeUnassignedRecent", { days: scope.days }) : t("scan.scopeUnassigned");
}

// 진행 중인 분류·검토가 있으면 새 수집을 시작할 때 버려진다는 것을 알린다.
function pendingRun() {
  const run = S.session?.run;
  return run && run.phase !== "complete" ? run : null;
}

// 진행 중인 정리를 부르는 말(없으면 빈 글). 삭제후보를 처리하면 그 정리가 대체되므로 미리 알린다.
export function pendingRunLabel() {
  const pending = pendingRun();
  return pending ? t("scan.pendingLabel", { scope: scopeLabel(pending.scope), count: pending.candidates ?? "?" }) : "";
}

function chosenScope() {
  const { kind, projectNames, days, window } = S.scope;
  if (needsProjectChoice(kind)) return { kind, projectNames };
  if (kind === "recent") return { kind, days };
  if (kind === "unassigned") return window ? { kind, days: window } : { kind };
  return { kind };
}

// options: 끊긴 수집을 시작할 때의 설정. 없으면 화면의 체크 상태를 쓴다.
function scanBody(scope, options) {
  const { skipFailed, skipStandardTitles } = options || { skipFailed: skipFailedOn(), skipStandardTitles: skipStandardOn() };
  return { scope, skipFailed, skipStandardTitles };
}

// 받지 못해 건너뛴 대화 안내. 후보에서 빠졌으므로 나중에 같은 범위로 다시 확인하면 다시 시도한다.
export function skippedCallout(skipped) {
  return h("div", { class: "callout" }, h("strong", { text: t("scan.conversations.skipped", { count: skipped.length }) }),
    t("scan.skippedAfterFour"),
    h("ul", {}, ...skipped.slice(0, 20).map((item) => h("li", { text: `${item.title}${item.status ? ` (HTTP ${item.status})` : ""}` })),
      skipped.length > 20 ? h("li", { text: t("scan.and.more", { count: skipped.length - 20 }) }) : null));
}

// 삭제후보 프로젝트에 옮겨 둔 대화 현황.
export function trashCallout() {
  const trash = S.session.trash;
  if (!trash?.count) return null;
  return h("div", { class: "callout" },
    h("strong", { text: t("scan.deletion.candidates", { count: trash.count }) }), t("scan.chatgpt.project"), h("b", { text: trash.projects.map((text) => t("common.quoted", { text })).join(", ") }),
    t("scan.trashHint", { oldest: trash.oldestDays ? t("scan.oldestCandidate", { days: trash.oldestDays }) : "" }),
    h("button", { class: "btn ghost", type: "button", onclick: () => { S.view = "trash"; S.panelKey = ""; hooks.render(); } }, t("scan.reviewTrash")));
}

// 끊기거나 멈춘 수집: 저장해 둔 양과, 이어받거나 받은 것만으로 넘어가는 버튼. 수집 화면과 다른 단계의 맨 위 안내가 함께 쓴다.
export function partialSummary() {
  const { scope, total, downloaded } = S.session.partialScan;
  return t("scan.partialSaved", { scope: scopeLabel(scope), total, downloaded });
}

export function partialActions() {
  const partial = S.session.partialScan;
  const remaining = partial.total - partial.downloaded;
  return [h("button", { class: "btn", type: "button", disabled: !S.session.relay?.connected, onclick: () => startScan(partial) },
      remaining > 0 ? t("scan.resumeRemaining", { count: remaining }) : t("scan.resumeCollection")),
    partial.classifiable ? h("button", { class: "btn ghost", type: "button", onclick: startPartialScan }, t("scan.classifyCollected", { count: partial.downloaded })) : null];
}

export function scanPanel() {
  const s = S.session;
  const last = s.run?.phase === "complete" && s.run.candidates === 0 && !s.run.hasReport ? s.run : null;
  const pending = pendingRun();
  const partial = s.partialScan;
  const newCollection = [scopePicker(),
    option("app_skip_failed", skipFailedOn(), t("scan.skipFailedOption"), t("scan.skipFailedOffNote")),
    S.scope.kind === "work" ? null : option("app_skip_standard", skipStandardOn(), t("scan.skipStandardOption"), t("scan.skipKeptTitlesNote")),
    // 멈춘 수집이 있으면 이어받기가 이 화면의 주 버튼이다.
    h("div", { class: "row" }, h("button", { class: partial ? "btn ghost" : "btn", type: "button", disabled: !s.relay?.connected, onclick: () => startScan() }, t("scan.collectButton")))];
  return h("div", {},
    pending ? h("div", { class: "callout" }, h("strong", { text: t("scan.unfinishedCleanup") }),
      t("scan.collectAgainReplaces", { scope: scopeLabel(pending.scope), count: pending.candidates ?? "?" }),
      h("button", { class: "btn ghost", type: "button", onclick: () => { S.forceStep = null; S.panelKey = ""; hooks.render(); } }, t("scan.returnToCleanup"))) : null,
    partial ? [h("div", { class: "row" }, ...partialActions()),
      h("details", { open: S.newScopeOpen, ontoggle: (e) => { S.newScopeOpen = e.target.open; } }, h("summary", { text: t("scan.newCollection") }), ...newCollection.filter(Boolean))]
      : newCollection,
    last?.standardTitlesExcluded ? h("p", { class: "muted small", text: t("scan.skippedStandardNote", { count: last.standardTitlesExcluded }) }) : null,
    last?.workChecked != null ? h("p", { class: "muted small", text: t("scan.workCheckedNote", { count: last.workChecked }) }) : null,
    last?.skipped?.length ? skippedCallout(last.skipped) : null,
    !s.relay?.connected ? h("p", { class: "muted small", text: t("scan.connectToCollect") }) : null,
    trashCallout());
}

// 이미 검토가 끝난 결정(후속 실행 등)을 적용한다. 서버가 도중에 멈춰도 같은 버튼으로 이어진다.
export function applyReadyPanel() {
  // 다시 수집해야만 풀리는 실패를 알리는 동안에는 같은 자리에서 멈출 "이어서 적용"을 권하지 않는다.
  const last = S.session?.recentJobs?.[0];
  if (last?.kind === "apply" && last.done && !last.ok && !S.dismissed.has(last.id) && errorExplanation(last.error)?.recovery === "rescan") return h("div", {});
  const started = S.session?.run?.applyStarted;
  return h("div", {},
    h("p", { class: "muted", text: t(started ? "scan.resumeDecisions" : "scan.decisionsReady") }),
    h("div", { class: "row" }, h("button", { class: "btn", type: "button", disabled: !S.session?.relay?.connected, onclick: async () => {
      try { await post("/maintenance/apply", { confirmDeletes: true }); await refreshSession(); } catch (e) { fail(e); }
    } }, t(started ? "review.applyResume" : "review.applyStart"))));
}

// 다른 화면에서 이 프로젝트들의 Work 대화 골라내기로 넘어온다. 수집은 사용자가 범위를 확인하고 시작한다.
export function openWorkScope(projectNames) {
  Object.assign(S.scope, { kind: "work", projectNames }); saveScope();
  S.view = null; S.forceStep = "scan"; S.panelKey = ""; S.newScopeOpen = true; hooks.render();
}

// resume: 끊긴 수집(partialScan). 주면 화면에서 고른 것 대신 그 수집의 범위와 설정으로 이어받는다.
export async function startScan(resume = null) {
  const scope = resume?.scope || chosenScope();
  if (needsProjectChoice(scope.kind) && !scope.projectNames.length) { notify(t("scan.choose.projects"), t("scan.chooseOneProject")); return; }
  const pending = pendingRun();
  if (pending && !await ask({ title: t("scan.startNewTitle"), lines: [t("scan.replaceCollectionWarning", { scope: scopeLabel(pending.scope), count: pending.candidates ?? "?" })], ok: t("scan.collect.again") })) return;
  if (!resume && scope.kind === "all" && !await ask({ title: t("scan.collectAllTitle"), lines: [t("scan.collectAllTimeNote")], ok: t("scan.start.collection") })) return;
  try { S.forceStep = null; await post("/maintenance/scan", scanBody(scope, resume?.options)); await refreshSession(); } catch (e) { fail(e); }
}

async function startPartialScan() {
  const pending = pendingRun();
  if (pending && !await ask({ title: t("scan.continuePartialTitle"), lines: [t("scan.replaceWithPartialWarning", { scope: scopeLabel(pending.scope), count: pending.candidates ?? "?" })], ok: t("scan.continue") })) return;
  try { S.forceStep = null; await post("/maintenance/scan/partial"); await refreshSession(); } catch (e) { fail(e); }
}

export async function startProjectList() {
  try { await post("/maintenance/projects"); await refreshSession(); } catch (e) { fail(e); }
}

// 삭제후보 프로젝트의 지금 대화를 읽어, 직접 지우거나 옮긴 대화를 목록에서 뺀다(읽기 전용).
export async function startTrashSync() {
  try { await post("/maintenance/trash/sync"); await refreshSession(); } catch (e) { fail(e); }
}
