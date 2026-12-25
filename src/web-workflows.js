// 원격에 닿는 워크플로: 스캔, 적용, 삭제후보 다시 확인, 프로젝트 목록 읽기. 잠금·영수증을 다룬다.
import { existsSync, readFileSync, readdirSync, rmSync, statSync, writeFileSync } from "node:fs";
import { KIND } from "./error-kinds.js";
import { message, translate } from "./i18n.js";
import { PHASE } from "./phases.js";
import { join } from "node:path";
import { assert } from "./assert.js";
import { hasRunReceipts, runFiles } from "./run-files.js";
import { sha256 } from "./content-hash.js";
import { runsDir } from "./data-dir.js";
import { acquireLock, releaseLock } from "./maintenance-lock.js";
import { applyPlanSet, preparePlanSet } from "./plan-set.js";
import { finalizeMaintenanceRun } from "./finalize.js";
import { RESUME_MAX_AGE_MS, findPartialScan, finishPartialScan, keptTitleMap, reusableBodyDirs, scanMaintenanceRun, validateScope } from "./scan.js";
import { prepareProjectRouting, projectRoutingStatus, runProjectRouting, validateProjectRouting } from "./project-routing.js";
import { compileProjectRouting, compileReviewedDecisions } from "./decision-compile.js";
import { writeClassificationReview } from "./classification-review.js";
import { DEFAULT_PROPOSAL_OPTIONS } from "./proposal-options.js";
import { workProjectName, workProposal } from "./work-chat.js";
import { addTrashed, assertTrashProject, readTrash, refreshTrashed, trashProjects } from "./trash.js";
import { collectScopedCatalog, listProjectsWithRecency } from "./catalog.js";
import { readKnownProjects, rememberProjects, writeKnownProjects } from "./known-projects.js";
import { buildResultReport, reportMarkdown, rowsFromDecisions } from "./summary.js";
import { publicPointer, readPointer, runId, writePointer } from "./web-common.js";
import { readJson, writeJsonAtomic } from "./fs-json.js";
import { currentJobItem, jobEvent, jobItem, reportProgress, untilDone } from "./web-jobs.js";
import { proposalData } from "./web-views.js";
import { buildReviewedDecisions } from "./web-decisions.js";

// 수집은 도중에 끊겨도(취소·창 닫힘·재시작) 이어받도록, 같은 범위로 시작했고 인벤토리가 없는(=끝나지 않은)
// 실행 폴더를 재사용한다. 받아 둔 본문이 낡지 않도록 마지막 수정이 RESUME_MAX_AGE_MS 안인 폴더만 쓴다.
function scopeDescription(scope) {
  if (scope.kind === "project") return message("workflow.scope.project", { projects: scope.projectNames.join(", ") });
  if (scope.kind === "work") return message("workflow.scope.work", { projects: scope.projectNames.join(", ") });
  if (scope.kind === "recent") return message("workflow.scope.recent", { days: scope.days });
  if (scope.kind === "unassigned" && scope.days) return message("workflow.scope.unassignedRecent", { days: scope.days });
  return message(`workflow.scope.${scope.kind}`);
}

export function resumableRunDir(dataDir, scope, { now = Date.now() } = {}) {
  const root = runsDir(dataDir);
  const prefix = scope.kind === "all" ? "overhaul-" : `scan-${sha256(Buffer.from(JSON.stringify(scope))).slice(0, 8)}-`;
  const open = existsSync(root)
    ? readdirSync(root).filter((name) => {
      if (!name.startsWith(prefix)) return false;
      const dir = join(root, name);
      if (existsSync(runFiles(dir).inventory)) return false;
      try {
        const jsonDir = join(dir, "json");
        return now - statSync(existsSync(jsonDir) ? jsonDir : dir).mtimeMs <= RESUME_MAX_AGE_MS;
      } catch { return false; }
    }).sort().pop()
    : null;
  return join(root, open || `${prefix}${runId()}`);
}

// 확인 결과(인벤토리)를 현재 실행으로 삼고 분류 요청 준비까지 마친다.
function publishScan({ workspace, dataDir, job, runDir, scanResult, scope }) {
  const inventoryPath = runFiles(runDir).inventory;
  const reviewPath = runFiles(runDir).review;
  // 프로젝트 없는 대화 범위는 프로젝트 목록을 읽지 않으므로 알려진 프로젝트 기록을 건드리지 않는다.
  if (scope.kind !== "unassigned") {
    writeKnownProjects(dataDir, scanResult.catalog.projects.map((project) => ({ name: project.projectName, updatedAt: project.latestUpdate })));
  }
  const counts = scanResult.inventory.counts;
  const candidateCount = Number(counts?.candidates || 0);
  const workOnly = scope.kind === "work";
  const workChecked = scanResult.inventory.workChecked || 0;
  const partial = scanResult.inventory.partial || null;
  const skipped = scanResult.inventory.skipped || [];
  const standardTitlesExcluded = scanResult.inventory.standardTitlesExcluded || 0;
  const pointer = {
    phase: candidateCount > 0 ? PHASE.AWAITING_PROPOSAL : PHASE.COMPLETE,
    runDir,
    inventoryPath,
    reviewPath: candidateCount > 0 && !workOnly ? reviewPath : null,
    proposalPath: runFiles(runDir).proposal,
    result: { counts, warnings: scanResult.inventory.warnings || [], scope, knownProjects: scanResult.inventory.projects.length, ...(partial ? { partial } : {}), ...(skipped.length ? { skipped } : {}), ...(standardTitlesExcluded ? { standardTitlesExcluded } : {}), ...(workOnly ? { workChecked } : {}) },
  };
  if (candidateCount > 0) {
    if (workOnly) {
      writeJsonAtomic(pointer.proposalPath, workProposal(scanResult.inventory, sha256(readFileSync(inventoryPath)), translate(job.locale, "workflow.workRationale")));
    } else {
      jobEvent(job, "review", message("workflow.prepareReview"));
      writeClassificationReview(inventoryPath, reviewPath, undefined, job.locale);
      writeJsonAtomic(runFiles(runDir).proposalOptions, DEFAULT_PROPOSAL_OPTIONS);
    }
    writePointer(workspace, pointer);
    job.result = { phase: PHASE.AWAITING_PROPOSAL, run: publicPointer({ ...pointer, updatedAt: new Date().toISOString() }) };
    jobEvent(job, "ready", message(workOnly ? "workflow.workReady" : "workflow.ready", { count: candidateCount }));
    return;
  }
  writePointer(workspace, pointer);
  jobEvent(job, "complete", workOnly ? message("workflow.noWork", { count: workChecked }) : message("workflow.noCandidates"));
  job.result = { phase: PHASE.COMPLETE, run: publicPointer({ ...pointer, updatedAt: new Date().toISOString() }) };
}

// 끊긴 수집을 지금까지 받은 본문만으로 마무리한다(로컬 작업, ChatGPT는 읽지 않는다).
export async function partialScanWorkflow(workspace, dataDir, job) {
  let lockHeld = false;
  try {
    jobEvent(job, "lock", message("workflow.lock"));
    acquireLock({ dataDir });
    lockHeld = true;
    const partial = findPartialScan(dataDir);
    assert(partial, message("error.noPartialScan"));
    jobEvent(job, "scan", message("workflow.partial", { scope: scopeDescription(partial.scope), downloaded: partial.downloaded, total: partial.total }));
    const scanResult = finishPartialScan({ runDir: partial.runDir });
    publishScan({ workspace, dataDir, job, runDir: partial.runDir, scanResult, scope: partial.scope });
  } finally {
    if (lockHeld) releaseLock({ dataDir });
  }
}

export async function scanWorkflow(workspace, dataDir, api, job, { scope, skipFailed = false, skipStandardTitles = false }) {
  const validScope = validateScope(scope);
  let lockHeld = false;
  try {
    jobEvent(job, "lock", message("workflow.lock"));
    acquireLock({ dataDir });
    lockHeld = true;
    const runDir = resumableRunDir(dataDir, validScope);
    jobEvent(job, "scan", message("workflow.scan", { scope: scopeDescription(validScope) }));
    // 연결이 잠시 끊기거나 429 가 나도 같은 실행 폴더에서 이어 간다(받은 본문은 다시 받지 않는다).
    const scanResult = await untilDone(job, message("workflow.operation.scan"), () => scanMaintenanceRun({
      runDir, api, scope: validScope, skipFailed, skipStandardTitles, keptTitles: keptTitleMap(dataDir), reuseDirs: reusableBodyDirs(dataDir, runDir),
      // 이 실행에 이미 받아 둔 본문(자동 재개로 다시 도는 경우)은 줄을 다시 찍지 않는다.
      onBody: (item, source) => { if (source !== "own") jobItem(job, source, { title: item.title }); },
      onSkip: (item) => jobItem(job, "skip", { title: item.title, reason: item.status ? message("workflow.skipHttp", { status: item.status }) : message("workflow.skipTimeout") }),
      knownProjects: readKnownProjects(dataDir).projects.map((project) => project.name), onProgress: (info) => reportProgress(job, info),
    }));
    const c = job.counts || {};
    jobEvent(job, "scan", message("workflow.bodiesReady", { downloaded: c.fetch || 0, reused: c.reuse || 0, skipped: c.skip || 0 }));
    publishScan({ workspace, dataDir, job, runDir, scanResult, scope: validScope });
  } finally {
    if (lockHeld) releaseLock({ dataDir });
  }
}

// 적용이 끝난 뒤 삭제후보 목록을 맞춘다: 새로 보낸 대화를 더하고, 이번에 다룬 대화 중 삭제하거나 삭제후보 프로젝트 밖으로 옮긴 대화를 뺀다.
function settleTrash(pointer, dataDir, afterCatalog) {
  const metaPath = runFiles(pointer.runDir).trashMeta;
  if (existsSync(metaPath)) {
    const meta = readJson(metaPath, message("file.trashInfo"));
    addTrashed(dataDir, { project: meta.project, items: meta.items });
  }
  const trash = readTrash(dataDir);
  if (!trash.items.length) return;
  const inventory = readJson(pointer.inventoryPath, message("file.inventory"));
  const names = new Set([...trashProjects(trash), workProjectName(trash.project)]);
  const present = new Map(afterCatalog.conversations.filter((item) => names.has(item.projectName))
    .map((item) => [item.conversationId, { title: item.title, project: item.projectName }]));
  refreshTrashed(dataDir, present, new Set(inventory.conversations.map((item) => item.conversationId)));
}

function writeResultReport(pointer, afterCatalog, renameOrder, locale) {
  const inventory = readJson(pointer.inventoryPath, message("file.inventory"));
  const catalogBefore = readJson(inventory.catalogFile, message("file.catalog"));
  const decisions = readJson(runFiles(pointer.runDir).decisions, message("file.decisions"));
  const report = buildResultReport({
    catalogBefore,
    catalogAfter: afterCatalog,
    rows: rowsFromDecisions(decisions, inventory),
    renameOrder,
  });
  writeJsonAtomic(runFiles(pointer.runDir).report, report);
  writeFileSync(runFiles(pointer.runDir).reportMarkdown, reportMarkdown(report, locale), { mode: 0o600 });
  return report;
}

const PLAN_HALT_MESSAGES = {
  "changed-after-apply": message("error.planChanged"),
  "unknown-source-after-apply": message("error.planSourceUnknown"),
};

// 이미 컴파일된 plans/·routing.json 을 지금의 승인(reviewed-decisions.json)에 그대로 써도 되는지 판정한다.
// 결정이 바뀐 뒤 옛 계획을 재사용하면 보존으로 바꾼 대화가 삭제될 수 있고,
// 이미 원격에 적용한 결과가 있으면 계획을 다시 만드는 것도 안전하지 않다.
export function planReuseDecision({ hasCompiledArtifacts, stampDigest, decisionsDigest, hasReceipts }) {
  if (!hasCompiledArtifacts) return { action: "compile", reason: "none" };
  if (stampDigest && stampDigest === decisionsDigest) return { action: "reuse", reason: "match" };
  const reason = stampDigest ? "changed" : "unknown-source";
  if (hasReceipts) return { action: "halt", reason: `${reason}-after-apply` };
  return { action: "recompile", reason };
}

// 이미 적용을 마친 실행은 다시 적용하지 않는다. 중단된 적용은 저장한 결정으로 재개한다.
export function assertApplyablePhase(phase) {
  assert(phase !== PHASE.COMPLETE,
    message("error.alreadyApplied"));
  return true;
}

// ---- 적용 ----
// applyWorkflow 는 아래 단계를 순서대로 부르는 조정자다. 각 단계는 ctx(작업 폴더·실행·API·작업)만 알면 되고
// 서로의 내부를 모른다. 단계 사이의 값은 반환값으로만 넘긴다.

// 적용 전 점검: 현재 실행이 적용 가능하고, 삭제가 있으면 사용자 확인이 있는지. 삭제 수와 결정 수를 돌려준다.
function checkApplyPreconditions({ workspace, dataDir, pointer, files, confirmDeletes }) {
  assert(pointer, message("error.noRun"));
  assertApplyablePhase(pointer.phase);
  let deletes;
  let decisionCount;
  // 화면에서 저장한 결정이 있으면 그것을 그대로 쓰고, 없으면 붙여넣은 proposal.json에서 만든다.
  if (existsSync(files.decisions)) {
    const reviewed = readJson(files.decisions, message("file.decisions"));
    assert(reviewed?.version === 1 && reviewed.kind === "reviewed-decisions"
      && Array.isArray(reviewed.decisions), message("error.fileInvalid", { label: message("file.decisions") }));
    deletes = reviewed.decisions.filter((item) => item.decision === "delete").length;
    decisionCount = reviewed.decisions.length;
  } else {
    const proposal = proposalData(workspace, dataDir);
    assert(proposal.ready, message("error.saveProposal"));
    assert(proposal.blockers.undecided === 0, message("error.resolveUndecided"));
    deletes = proposal.items.filter((item) => item.suggestedDecision === "delete").length;
    decisionCount = proposal.items.length;
  }
  assert(deletes === 0 || confirmDeletes === true, message("error.confirmDeletion", { count: deletes }));
  return { deletes, decisionCount };
}

// 승인된 결정을 실행 계획(제목·삭제 배치, 프로젝트 배치)으로 컴파일한다. 이미 컴파일된 계획은 같은 결정에서
// 나왔을 때만 재사용하고, 어긋나면 적용 결과(영수증)가 없을 때만 다시 만든다.
function compilePlans({ pointer, files, job }) {
  if (!existsSync(files.decisions)) {
    writeJsonAtomic(files.decisions, buildReviewedDecisions(pointer, readJson(pointer.proposalPath, message("file.proposal"))));
  }
  const decisionsDigest = sha256(readFileSync(files.decisions));
  // 출처 파일이 깨졌으면 출처를 모르는 계획으로 취급한다(영수증이 있으면 아래에서 중단한다).
  let planSource = null;
  if (existsSync(files.planSource)) {
    try { planSource = readJson(files.planSource, message("file.planSource")); } catch { planSource = null; }
  }
  const reuse = planReuseDecision({
    hasCompiledArtifacts: existsSync(files.plans) || existsSync(files.routing),
    stampDigest: planSource?.decisionsDigest || null,
    decisionsDigest,
    hasReceipts: hasRunReceipts(files),
  });
  assert(reuse.action !== "halt", PLAN_HALT_MESSAGES[reuse.reason]);
  if (reuse.action === "recompile") {
    jobEvent(job, "compile", message("workflow.recompile"));
    rmSync(files.plans, { recursive: true, force: true });
    rmSync(files.routing, { force: true });
  }

  jobEvent(job, "compile", message("workflow.compile"));
  if (!existsSync(files.plans)) compileReviewedDecisions(pointer.inventoryPath, files.decisions, files.plans);
  const routingRequired = existsSync(files.routing)
    ? true
    : compileProjectRouting(pointer.inventoryPath, files.decisions, files.routing).routingRequired;
  if (reuse.action !== "reuse") {
    writeJsonAtomic(files.planSource, { version: 1, kind: "compiled-plan-source", decisionsDigest,
      compiledAt: new Date().toISOString() });
  }
  const hasManagementPlans = readdirSync(files.plans).some((name) => name.toLowerCase().endsWith(".json"));
  return { routingRequired, hasManagementPlans };
}

// 적용 줄에 쓰는 동작 종류와 실패 이유(영어 내부 문구를 사용자 말로).
const actionVerb = (event) => (event.decision === "delete" ? "delete" : event.newTitle ? "rename" : "keep");
function friendlyReason(reason, kind) {
  if (kind === KIND.staleTitle || kind === KIND.renameVerification) return message("workflow.staleTitle");
  if (kind === KIND.remoteNotFound) return message("error.notFound.title");
  if (kind === KIND.rateLimited) return message("workflow.rateLimit");
  const text = String(reason || "").trim();
  if (!kind && /title does not match|Rename verification failed/i.test(text)) return message("workflow.staleTitle");
  if (!kind && /429|rate.?limit/i.test(text)) return message("workflow.rateLimit");
  return text.slice(0, 120) || message("workflow.unknownReason");
}

// 제목 변경·삭제 배치를 적용한다(25건 단위, 영수증으로 이어받기).
async function applyManagementPlans({ files, api, accountId, job }) {
  const phase = job.deletes ? "apply-plan" : "apply-titles";
  const prepare = preparePlanSet(files.plans);
  if (!(prepare.summary?.remainingActions > 0)) return;
  const planTotal = prepare.summary.remainingActions;
  jobEvent(job, "apply", message(job.deletes ? "workflow.apply" : "workflow.applyTitles", { count: planTotal }));
  reportProgress(job, { phase, index: 0, total: planTotal });
  await untilDone(job, message(job.deletes ? "workflow.operation.apply" : "log.verb.rename"), async () => {
    const remaining = preparePlanSet(files.plans).summary;
    if (remaining.remainingActions === 0) return;
    const base = planTotal - remaining.remainingActions;
    let done = 0;
    const applied = await applyPlanSet({ plansDir: files.plans, confirmation: remaining.expectedConfirmation, accountId, api,
      onProgress: (event) => {
        if (event.type === "action-start") job.currentItem = currentJobItem(actionVerb(event), event.title, event.newTitle);
        if (event.type === "action-finish") {
          done += 1;
          const kind = actionVerb(event);
          if (event.ok) jobItem(job, kind, { title: event.title, to: kind === "rename" ? event.newTitle : "" });
          else jobItem(job, kind, { ok: false, title: event.title, reason: friendlyReason(event.error, event.errorKind) });
          reportProgress(job, { phase, total: planTotal, index: Math.min(planTotal, base + done), item: job.currentItem });
        }
        if (event.type === "batch-start" || event.type === "batch-finish") {
          jobEvent(job, "apply", event.type === "batch-start"
            ? message("workflow.batchStart", { batch: event.batch, count: event.actions })
            : message(event.ok ? "workflow.batchFinish" : "workflow.batchFail", { count: event.actions }));
        }
      } });
    assert(applied.ok, applied.error || message("workflow.applyFailed"), applied.errorKind);
  });
  job.currentItem = null;
}

// 프로젝트 배치·이동(25건 단위 타깃)을 적용하고 결과를 반영한다.
async function routingStage({ files, api, accountId, job }) {
  const routing = validateProjectRouting(readJson(files.routing, message("file.routingPlan")));
  const routingPrepare = prepareProjectRouting(routing);
  const routingStatus = projectRoutingStatus(routing);
  if (routingStatus.pendingTargets > 0) {
    jobEvent(job, "routing", message("workflow.routing", { count: routingPrepare.conversationCount }));
    reportProgress(job, { phase: "routing", index: routingStatus.completedConversations, total: routingStatus.totalConversations });
    let targetBase = 0; let targetName = ""; let movingTitle = "";
    const trashNames = existsSync(files.trashMeta) ? trashProjects(readJson(files.trashMeta, message("file.trashInfo"))) : [];
    const moveKind = () => (trashNames.includes(targetName) ? "trash" : "move");
    await untilDone(job, message("workflow.operation.routing"), async () => {
      if (projectRoutingStatus(routing).pendingTargets === 0) return;
      const routed = await runProjectRouting({ routing, confirmation: routingPrepare.expectedConfirmation,
        accountId, api, pendingOnly: true,
        onProgress: (event) => {
          if (event.type === "target-start") {
            targetBase = projectRoutingStatus(routing).completedConversations;
            targetName = event.projectName;
          }
          if (event.type === "move-start") { movingTitle = event.title; job.currentItem = currentJobItem(moveKind(), event.title, targetName); }
          if (event.type === "move-finish") {
            jobItem(job, moveKind(), { title: event.title, to: targetName });
            reportProgress(job, { phase: "routing", index: targetBase + event.done, total: routingStatus.totalConversations, item: job.currentItem });
          }
          if (event.type === "target-finish") {
            const status = projectRoutingStatus(routing);
            reportProgress(job, { phase: "routing", index: status.completedConversations, total: status.totalConversations, item: job.currentItem });
          }
          if (event.type === "move-start" || event.type === "move-finish" || event.type === "action-start") return;
          jobEvent(job, "routing", event.type === "target-start"
            ? message("workflow.projectStart", { index: event.index, total: event.targets, project: event.projectName, count: event.conversations })
            : message("workflow.projectFinish", { project: event.projectName }));
        } });
      const failed = routed.results?.find((item) => !item.ok);
      if (failed) jobItem(job, moveKind(), { ok: false, title: movingTitle, reason: friendlyReason(failed.error, failed.errorKind) });
      if (failed?.errorKind === KIND.staleTitle) assert(routed.ok, failed.error, failed.errorKind);
      assert(routed.ok, message("workflow.moveFailed", { reason: failed?.error || "" }));
    });
    job.currentItem = null;
  } else {
    jobEvent(job, "routing", message("workflow.routingVerified"));
  }
}

// 삭제후보 목록·결과 보고서·포인터를 마무리한다. 보고서 실패는 적용 자체를 실패로 만들지 않는다.
function finishRun({ workspace, dataDir, pointer, job, afterCatalog, renameOrder, deletes, decisionCount }) {
  try { settleTrash(pointer, dataDir, afterCatalog); }
  catch (error) { jobEvent(job, "report", message("workflow.trashReportFailed", { reason: error.message })); }
  let report = null;
  try { report = writeResultReport(pointer, afterCatalog, renameOrder, job.locale); }
  catch (error) { jobEvent(job, "report", message("workflow.reportFailed", { reason: error.message })); }
  if (report) {
    jobEvent(job, "report", message("workflow.result"));
    // 대화를 넣은 프로젝트는 다음 분류에서 옮길 후보로 쓰도록 기억한다(프로젝트 목록을 다시 읽지 않아도 된다).
    try { rememberProjects(dataDir, report.projects.filter((project) => project.delta > 0).map((project) => project.name)); } catch {}
  }
  const result = { counts: afterCatalog.counts, deletes, proposalCount: decisionCount, headline: report?.headline || null,
    scope: pointer.result?.scope };
  writePointer(workspace, { ...pointer, phase: PHASE.COMPLETE, result });
  jobEvent(job, "complete", message("workflow.applied"));
  job.result = { phase: PHASE.COMPLETE, ...result };
}

export async function applyWorkflow(workspace, dataDir, api, accountId, confirmDeletes, job) {
  const pointer = readPointer(workspace, dataDir);
  const files = runFiles(pointer?.runDir || "");
  const { deletes, decisionCount } = checkApplyPreconditions({ workspace, dataDir, pointer, files, confirmDeletes });
  job.deletes = deletes > 0;
  let lockHeld = false;
  try {
    jobEvent(job, "lock", message("workflow.lock"));
    acquireLock({ dataDir });
    lockHeld = true;
    if (existsSync(files.trashMeta)) {
      const meta = readJson(files.trashMeta, message("file.trashInfo"));
      if (meta.items.length) assertTrashProject(readTrash(dataDir), meta.project);
    }
    const { routingRequired, hasManagementPlans } = compilePlans({ pointer, files, job });
    if (pointer.phase === PHASE.AWAITING_PROPOSAL) {
      writePointer(workspace, { ...pointer, phase: PHASE.READY_TO_APPLY });
    }
    job.overall = {
      planTotal: hasManagementPlans ? preparePlanSet(files.plans).summary?.remainingActions || 0 : 0,
      total: 0,
    };
    job.overall.total = job.overall.planTotal + (routingRequired ? projectRoutingStatus(validateProjectRouting(readJson(files.routing, message("file.routingPlan")))).totalConversations : 0);
    if (hasManagementPlans) await applyManagementPlans({ files, api, accountId, job });
    if (routingRequired) await routingStage({ files, api, accountId, job });
    jobEvent(job, "verify", message("workflow.verify"));
    const { afterCatalog, renameOrder } = finalizeMaintenanceRun({ inventoryPath: pointer.inventoryPath, decisionsPath: files.decisions,
      plansDir: hasManagementPlans ? files.plans : "", routingPath: routingRequired ? files.routing : "" });
    finishRun({ workspace, dataDir, pointer, job, afterCatalog, renameOrder, deletes, decisionCount });
  } finally {
    if (lockHeld) releaseLock({ dataDir });
  }
}

// 삭제후보 프로젝트 다시 확인(읽기 전용): 그 프로젝트의 지금 대화를 읽어, 사용자가 ChatGPT에서 직접 지우거나 옮긴 대화를 목록에서 빼고
// 직접 바꾼 제목을 따라간다(옛 제목으로는 삭제·복원이 제목 불일치로 멈춘다).
export async function trashSyncWorkflow(workspace, dataDir, api, job) {
  const trash = readTrash(dataDir);
  assert(trash.items.length && trash.project, message("error.emptyTrash"));
  let lockHeld = false;
  try {
    jobEvent(job, "lock", message("workflow.lock"));
    acquireLock({ dataDir });
    lockHeld = true;
    const present = new Map();
    for (const project of trashProjects(trash)) {
      jobEvent(job, "scan", message("workflow.trashScan", { project }));
      try {
        const catalog = await untilDone(job, message("workflow.operation.trash"), () => collectScopedCatalog(api, { kind: "project", projectNames: [project] },
          () => new Date(), (info) => reportProgress(job, info)));
        for (const item of catalog.conversations) present.set(item.conversationId, { title: item.title, project });
      } catch (error) {
        // 프로젝트 자체가 지워졌다면 그 안의 대화도 더 이상 그곳에 없다.
        if (error?.kind !== KIND.projectNotFound) throw error;
      }
    }
    const remaining = refreshTrashed(dataDir, present).items.length;
    const summary = { released: trash.items.length - remaining, remaining };
    jobEvent(job, "complete", message("workflow.trashSync", { total: trash.items.length, ...summary }));
    job.result = { trashSync: summary };
  } finally {
    if (lockHeld) releaseLock({ dataDir });
  }
}

// 프로젝트 이름 목록 읽기(읽기 전용, 요청 1~2회): 범위 선택의 프로젝트 목록을 채운다.
export async function projectListWorkflow(dataDir, api, job) {
  jobEvent(job, "scan", message("workflow.projectList"));
  const projects = await untilDone(job, message("workflow.operation.projects"), () => listProjectsWithRecency(api));
  writeKnownProjects(dataDir, projects);
  jobEvent(job, "complete", message("workflow.projectListDone", { count: projects.length }));
  job.result = { projects: projects.length };
}
