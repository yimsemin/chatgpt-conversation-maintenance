import { summaryHeadline } from "./summary.js";
// 화면이 읽는 데이터(세션·요약·보고서·분류안·카탈로그). 읽기 전용이다.
import { existsSync } from "node:fs";
import { proposalOptionInstructions, readProposalOptions } from "./proposal-options.js";
import { hasRunReceipts, runFiles } from "./run-files.js";
import { basename, join } from "node:path";
import { lockStatus } from "./maintenance-lock.js";
import { relayBroker } from "./remote-relay.js";
import { buildClaudePrompt } from "./classification-review.js";
import { localizedError, message, translate, translator } from "./i18n.js";
import { classificationCriteria } from "./classification-criteria.js";
import { validateClassificationProposals } from "./proposal-validation.js";
import { readTrash, trashProjects } from "./trash.js";
import { findPartialScan } from "./scan.js";
import { readKnownProjects } from "./known-projects.js";
import { deriveStep, describeRelay } from "./session.js";
import { PHASE } from "./phases.js";
import { APP_ROOT, publicPointer, readPointer } from "./web-common.js";
import { appStatus } from "./app-status.js";
import { readJson } from "./fs-json.js";
import { jobLogFor, jobs, publicJob } from "./web-jobs.js";

// 삭제후보 프로젝트에 옮겨 둔 대화 현황: 프로젝트 이름, 건수, 가장 오래 둔 대화의 경과 일수.
function trashSummary(dataDir, nowMs = Date.now()) {
  const trash = readTrash(dataDir);
  const times = trash.items.map((item) => Date.parse(item.trashedAt || "")).filter(Number.isFinite);
  return {
    project: trash.project, projects: trashProjects(trash), count: trash.items.length,
    oldestDays: times.length ? Math.floor((nowMs - Math.min(...times)) / 86400000) : null,
  };
}

// 화면 첫 진입에 필요한 모든 상태를 한 번에 준다: 연결, 알려진 프로젝트, 삭제후보 현황, 현재 실행, 작업, 단계.
export function sessionData(workspace, dataDir, locale) {
  const pointer = readPointer(workspace, dataDir);
  const relay = relayBroker.status();
  const active = [...jobs.values()].filter((job) => job.workspace === workspace && !job.done && !job.kind.startsWith("codex-"));
  const activeJob = active[0] ? publicJob(active[0]) : null;
  let run = null;
  let hasReceipts = false;
  if (pointer) {
    const files = runFiles(pointer.runDir);
    const proposalPath = pointer.proposalPath || files.proposal;
    hasReceipts = pointer.phase === PHASE.AWAITING_PROPOSAL && hasRunReceipts(files);
    run = {
      id: basename(pointer.runDir), phase: pointer.phase || "unknown", updatedAt: pointer.updatedAt || null,
      candidates: pointer.result?.counts?.candidates ?? null,
      knownProjects: pointer.result?.knownProjects ?? null,
      scope: pointer.result?.scope || null,
      skipped: pointer.result?.skipped || [],
      standardTitlesExcluded: pointer.result?.standardTitlesExcluded || 0,
      workChecked: pointer.result?.workChecked ?? null,
      hasProposal: existsSync(proposalPath),
      proposalOptions: pointer.phase === PHASE.AWAITING_PROPOSAL ? readProposalOptions(pointer.runDir) : null,
      hasDecisions: existsSync(files.decisions),
      hasReport: existsSync(files.report),
      applyStarted: hasReceipts || (pointer.phase === PHASE.READY_TO_APPLY && existsSync(files.planSource)),
    };
  }
  let report = null;
  if (run?.hasReport) {
    try { const data = readJson(runFiles(pointer.runDir).report, message("file.report")); report = { headline: data.totals && data.changes ? summaryHeadline(data, locale) : data.headline, finishedAt: data.finishedAt }; } catch {}
  }
  // 결과 보고서 뒤에 끝난 읽기 전용 작업(scan 종류: 확인·삭제후보 다시 확인)이 있으면 결과 화면으로 되돌리지 않는다.
  const recent = jobLogFor(dataDir).recent(run?.hasReport ? 10 : 3, 12, "chatgpt");
  const reportAt = Date.parse(report?.finishedAt || "") || 0;
  const resultSuperseded = run?.hasReport && recent.some((job) => job.kind === "scan" && job.ok && Date.parse(job.finishedAt || "") > reportAt);
  const lock = lockStatus({ dataDir });
  return {
    relay: { ...relay, ...describeRelay(relay, locale) },
    app: appStatus(APP_ROOT),
    knownProjects: readKnownProjects(dataDir),
    trash: trashSummary(dataDir),
    run,
    // 끊긴 수집에서 받아 둔 본문이 있으면 그것만으로 분류를 진행할 수 있다(진행 중인 작업이 없을 때만 알린다).
    partialScan: activeJob ? null : (() => {
      const found = findPartialScan(dataDir);
      if (!found) return null;
      const { runDir: _runDir, ...partial } = found;
      return partial;
    })(),
    report,
    // 프로젝트 목록 읽기·삭제후보 다시 확인은 정리 단계를 옮기지 않는다.
    step: deriveStep({ activeJobKind: activeJob?.task ? null : activeJob?.kind || null, phase: run?.phase, hasProposal: run?.hasProposal,
      hasReport: run?.hasReport, hasRun: Boolean(run), hasReceipts, resultSuperseded }),
    job: activeJob,
    recentJobs: recent.slice(0, 3),
    lock: lock.locked ? { device: lock.holder?.device || null, stale: lock.stale } : null,
  };
}

export function reportData(workspace, dataDir, locale) {
  const pointer = readPointer(workspace, dataDir);
  const path = pointer ? runFiles(pointer.runDir).report : null;
  if (!path || !existsSync(path)) return { ready: false };
  const report = readJson(path, message("file.report"));
  return { ready: true, report: { ...report, note: translate(locale, "summary.note"),
    headline: report.totals && report.changes ? summaryHeadline(report, locale) : report.headline } };
}

// 제안 검증. 형식 오류(영어 내부 문구)는 사용자가 알아볼 안내로 감싸고 원인은 그 안에 남긴다.
export function checkedProposal(inventoryPath, proposalPath, options) {
  try { return validateClassificationProposals(inventoryPath, proposalPath, options); }
  catch (error) {
    if (error.diagnostic) throw error;
    throw localizedError(message("error.unusableProposal", { reason: error.message }));
  }
}

export function proposalData(workspace, dataDir, locale) {
  const pointer = readPointer(workspace, dataDir);
  if (!pointer) return { ready: false, run: null };
  const proposalPath = pointer.proposalPath || runFiles(pointer.runDir).proposal;
  if (!existsSync(proposalPath)) {
    return {
      ready: false,
      run: publicPointer(pointer),
      prompt: classificationPrompt(pointer, locale),
      claudePrompt: claudePrompt(pointer, locale),
    };
  }
  const validation = checkedProposal(pointer.inventoryPath, proposalPath);
  const proposal = readJson(proposalPath, message("file.proposal"));
  const manualMoves = proposal.items.filter((item) => item.suggestedProjectAction === "manual-move").length;
  return {
    ready: true,
    run: publicPointer(pointer),
    validation,
    items: proposal.items,
    prompt: classificationPrompt(pointer, locale),
    claudePrompt: claudePrompt(pointer, locale),
    blockers: {
      undecided: validation.decisionCounts.undecided,
      manualMoves,
    },
  };
}

// 파일 접근이 가능한 에이전트(같은 저장소의 Codex/Claude Code)용. 규칙 문서를
// 통째로 읽게 하지 않고 압축 기준을 프롬프트에 바로 넣는다.
function classificationPrompt(pointer, locale) {
  const t = translator(locale);
  const proposalPath = pointer.proposalPath || runFiles(pointer.runDir).proposal;
  return [
    t("prompt.agentIntro"), "",
    t("prompt.inventory", { path: pointer.inventoryPath }),
    t("prompt.review", { path: pointer.reviewPath }),
    t("prompt.proposal", { path: proposalPath }), "",
    `## ${t("prompt.criteria")}`,
    ...classificationCriteria(locale).map((line) => `- ${line}`), "",
    ...proposalOptionInstructions(readProposalOptions(pointer.runDir), locale),
    t("prompt.candidateScope"),
    t("prompt.proposalFields"),
    t("prompt.validateFile", { inventory: pointer.inventoryPath, proposal: proposalPath }),
    t("prompt.paste"),
  ].join("\n");
}

// claude.ai 등 파일 접근이 없는 곳에 그대로 붙여넣을 자립형 요청문.
function claudePrompt(pointer, locale) {
  if (!pointer.reviewPath || !existsSync(pointer.reviewPath)) return null;
  try {
    return buildClaudePrompt(readJson(pointer.reviewPath, message("file.reviewInput")), {
      locale, inventoryPath: pointer.inventoryPath,
      proposalPath: pointer.proposalPath || runFiles(pointer.runDir).proposal,
      options: readProposalOptions(pointer.runDir),
    });
  } catch { return null; }
}

// 이번 실행의 catalog.json에서 대화 목록을 만든다. 화면의 검색·필터·정렬은 클라이언트가 처리한다.
export function catalogData(workspace, dataDir) {
  const pointer = readPointer(workspace, dataDir);
  const runCatalogPath = pointer ? runFiles(pointer.runDir).catalog : null;
  if (!runCatalogPath || !existsSync(runCatalogPath)) return { ready: false };
  const catalog = readJson(runCatalogPath, message("file.catalog"));

  const reasonsById = new Map();
  const workIds = new Set((catalog.conversations || []).filter((item) => item.isWork).map((item) => item.conversationId));
  if (existsSync(pointer.inventoryPath)) {
    const inventory = readJson(pointer.inventoryPath, message("file.inventory"));
    for (const item of inventory.conversations || []) {
      reasonsById.set(item.conversationId, item.reasons || []);
      if (item.isWork) workIds.add(item.conversationId);
    }
  }

  const conversations = (catalog.conversations || []).map((item) => ({
    conversationId: item.conversationId,
    title: item.title,
    projectName: item.projectName || null,
    createTime: item.createTime ?? null,
    updateTime: item.updateTime ?? null,
    isArchived: item.isArchived === true,
    isWork: workIds.has(item.conversationId),
    reasons: reasonsById.get(item.conversationId) || [],
  }));

  return {
    ready: true,
    scope: catalog.scope || null,
    generatedAt: catalog.generatedAt || null,
    counts: {
      conversations: conversations.length,
      unassigned: conversations.filter((item) => !item.projectName).length,
      archived: conversations.filter((item) => item.isArchived).length,
      candidates: reasonsById.size,
      projects: (catalog.projects || []).length,
    },
    projects: (catalog.projects || []).map((project) => ({
      projectName: project.projectName,
      conversationCount: project.conversationCount ?? null,
    })),
    currentRun: pointer ? publicPointer(pointer) : null,
    conversations,
  };
}
