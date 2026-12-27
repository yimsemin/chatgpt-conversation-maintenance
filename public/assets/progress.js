// 진행 중 작업의 진행률·로그 블록과 적용 단계 표시.
import { displayMessage, eventText, progressLabel, t } from "/assets/language.js";
import { S } from "/assets/state.js";
import { ask, clock, dotted, duration, fill, h } from "/assets/dom.js";
import { api, fail, post } from "/assets/net.js";

// 기본은 대화 단위 줄만 보여 주고, detail 이면 서버가 ChatGPT에 보낸 요청 줄까지 보여 준다.
const LOG_CLASS = { "rate-limit": "rl", "relay-down": "rl", retry: "rl", error: "er", "item-fail": "er", "item-skip": "rl" };
export const logLines = (events, detail = false) => events.filter((e) => detail || e.stage !== "request")
  .map((e) => h("div", { class: LOG_CLASS[e.stage] || "" }, `${clock(e.at)}  ${eventText(e)}`));

// 종류별 누계 한 줄: 제목 변경 31건 · 프로젝트 이동 41건 · … / 본문 받음 20건 · 재활용 25건 · 건너뜀 1건
const COUNT_LABELS = [["rename", t("progress.renamed")], ["move", t("progress.moved")], ["trash", t("progress.countTrashed")], ["delete", t("progress.deleted")], ["fetch", t("progress.downloaded")], ["reuse", t("progress.reused")], ["skip", t("progress.skipped")], ["failed", t("progress.failed")]];
const countsText = (counts) => COUNT_LABELS.filter(([key]) => counts?.[key] > 0).map(([key, label]) => t("progress.count", { label: label, count: counts[key] })).join(" · ");

// 진행바 위 두 줄: 단계·전체 진행·남은 시간 / 지금 처리 중인 대화·경과 시간.
function statusLines(job) {
  const p = job.progress;
  if (job.waiting) return [`${job.waiting.stage === "relay-down" ? t("progress.disconnected") : t("progress.waiting")} — ${eventText(job.waiting)}`, t("progress.elapsed", { elapsed: duration(job.elapsedSeconds) })];
  if (!p) return [t("progress.preparing"), t("progress.elapsed", { elapsed: duration(job.elapsedSeconds) })];
  const unit = p.phase === "projects" ? t("progress.projects") : t("progress.conversations");
  const finishing = p.overallTotal > 0 && p.overallIndex >= p.overallTotal;
  const phase = finishing ? t("progress.verifyingReport") : `${progressLabel(p)}${p.total ? ` (${p.index}/${p.total}${unit})` : ""}`;
  const overall = !finishing && p.overallTotal > 0 ? t("progress.overall", { percent: Math.round(p.overallIndex / p.overallTotal * 100), completed: p.overallIndex, total: p.overallTotal }) : "";
  return [[phase, overall, p.etaSeconds ? t("progress.about.left", { remaining: duration(p.etaSeconds) }) : ""].filter(Boolean).join(" · "),
    [job.currentItem ? t("progress.current", { item: displayMessage(job.currentItem) }) : "", t("progress.elapsed", { elapsed: duration(job.elapsedSeconds) })].filter(Boolean).join(" · ")];
}

// 멈춰도 되는지, 어떻게 이어 가는지를 누르기 전에 알린다. 수집은 본문 받기부터 저장할 것이 생긴다(목록만 읽던 수집은 처음부터 다시 읽는다).
const isCollection = (job) => job?.kind === "scan" && !job.task;
const savingBodies = (job) => isCollection(job) && job.progress?.phase === "downloads";
const stopNote = (job) => savingBodies(job) ? t("progress.scanStopNote") : job?.kind === "apply" ? t("progress.applyStopNote") : "";

function stopQuestion(job) {
  const ok = t("progress.stopOk");
  // 확인 창에는 버튼 옆 안내에 없는 것(지금 어디까지 했는지)만 적는다.
  if (job.kind === "apply") {
    const { overallIndex: completed, overallTotal: total } = job.progress || {};
    return { title: t("progress.applyStopTitle"), lines: total > 0 ? [t("progress.applyStopCount", { completed, total })] : [], ok };
  }
  if (!isCollection(job)) return { title: t("progress.stopConfirm"), lines: [t("progress.resumeHint")], ok: t("progress.stop") };
  const saved = savingBodies(job) ? job.progress.index - (job.counts?.skip || 0) : 0;
  return { title: t("progress.scanStopTitle"), lines: [saved > 0 ? t("progress.scanStopSaved", { count: saved }) : t("progress.scanStopNothing")], ok };
}

export function progressBlock(kind, getJob = () => S.session?.job) {
  const bar = h("i"); const barWrap = h("div", { class: "bar" }, bar);
  const label = h("p", { class: "small" }); const sub = h("p", { class: "muted small" }); const counts = h("p", { class: "small" });
  const log = h("pre", { class: "log" });
  const cancel = h("button", { class: "btn ghost", type: "button", onclick: async () => {
    if (!await ask(stopQuestion(getJob()))) return;
    try { await post("/maintenance/cancel", { jobId: getJob().id }); } catch (e) { fail(e); }
  } }, t("progress.stop"));
  let full = false;
  const hint = h("span", { class: "muted small", text: t("progress.summaryLogNote") });
  const fullBtn = h("button", { class: "btn link", type: "button", onclick: async () => {
    full = !full; fullBtn.textContent = full ? t("progress.show.summary") : t("progress.viewDetailedLog"); hint.textContent = full ? t("progress.fullLogNote") : t("progress.summaryLogNote");
    if (!full) return;
    try { const r = await api(`/maintenance/job-log?id=${encodeURIComponent(getJob().id)}`); fill(log, ...logLines(r.events, true)); log.scrollTop = log.scrollHeight; } catch (e) { fail(e); full = false; fullBtn.textContent = t("progress.viewDetailedLog"); hint.textContent = t("progress.summaryLogNote"); }
  } }, t("progress.viewDetailedLog"));
  const note = h("span", { class: "muted small" });
  const box = h("div", {}, barWrap, label, sub, counts, h("div", { class: "row" }, cancel, note), log, h("div", { class: "row" }, hint, fullBtn));
  S.live.push(() => {
    const job = getJob();
    if (!job) { label.textContent = ""; return; }
    const p = job.progress;
    const [pct, whole] = p?.overallTotal > 0 ? [p.overallIndex / p.overallTotal, true] : p?.total > 0 ? [p.index / p.total, false] : [null, false];
    barWrap.classList.toggle("waiting", Boolean(job.waiting));
    if (pct !== null) {
      barWrap.classList.remove("indeterminate");
      // 마지막 검증·보고서 작성이 남아 있는 동안은 100%로 보이지 않게 한다.
      bar.style.width = `${Math.min(whole && !job.done ? 99 : 100, Math.round(pct * 100))}%`;
    } else barWrap.classList.add("indeterminate");
    const [line1, line2] = statusLines(job);
    note.textContent = stopNote(job);
    fill(label, ...dotted(line1)); fill(sub, ...dotted(line2)); fill(counts, ...dotted(countsText(job.counts)));
    if (full) return;
    const stick = log.scrollTop + log.clientHeight >= log.scrollHeight - 8;
    fill(log, ...logLines(job.events.slice(-200)));
    if (stick) log.scrollTop = log.scrollHeight;
  });
  return box;
}

const APPLY_STAGES = [["apply", t("progress.stepApply")], ["routing", t("progress.stepMove")], ["verify", t("progress.verify.changes")], ["report", t("progress.write.report")]];

export function applyStages() {
  const list = h("p", { class: "substeps" });
  S.live.push(() => {
    const titlesOnly = !S.session?.job?.deletes;
    const events = S.session?.job?.events || [];
    const stages = events.map((e) => e.stage);
    const idx = Math.max(-1, ...APPLY_STAGES.map(([id], i) => stages.lastIndexOf(id) >= 0 ? i : -1));
    fill(list, ...APPLY_STAGES.map(([id, label], i) => h("span", { class: i < idx ? "done" : i === idx ? "current" : "" }, id === "apply" && titlesOnly ? t("progress.renamed") : label)));
  });
  return list;
}

const SCAN_STAGES = [["projects", t("progress.project.list")], ["lists", t("progress.conversation.lists")], ["downloads", t("progress.download.content")], ["review", t("progress.stepPrepare")]];
const SCAN_PHASE_STAGE = { projects: 0, active: 1, archived: 1, downloads: 2 };

// 수집 단계 표시. 범위에 따라 프로젝트 목록을 읽지 않으면 그 단계는 숨긴다.
export function scanStages() {
  const list = h("p", { class: "substeps" });
  S.live.push(() => {
    const job = S.session?.job;
    const events = job?.events || [];
    const idx = events.some((e) => e.stage === "review" || e.stage === "ready") ? 3 : SCAN_PHASE_STAGE[job?.progress?.phase] ?? -1;
    const readsProjects = job?.readProjects === true;
    fill(list, ...SCAN_STAGES.map(([id, label], i) => (i === 0 && !readsProjects ? null
      : h("span", { class: i < idx ? "done" : i === idx ? "current" : "" }, label))).filter(Boolean));
  });
  return list;
}
