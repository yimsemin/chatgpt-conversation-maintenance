#!/usr/bin/env node

import { existsSync, readdirSync, readFileSync } from "node:fs";
import { PHASE } from "./phases.js";
import { runFiles } from "./run-files.js";
import { basename, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

import { resolveDataDir } from "./data-dir.js";
import { lockStatus } from "./maintenance-lock.js";
import { readTrash, trashProjects } from "./trash.js";
import { translator } from "./i18n.js";
import { proposalOptionInstructions, readProposalOptions } from "./proposal-options.js";

// 새 대화(에이전트)가 코드를 탐색하지 않고 현재 상태와 다음 할 일을 바로
// 알도록 하는 읽기 전용 요약이다. ChatGPT에 요청하지 않고 파일만 읽는다.

function readJsonOrNull(path) {
  try { return JSON.parse(readFileSync(path, "utf8")); }
  catch { return null; }
}

function countFiles(dir) {
  try { return readdirSync(dir).filter((name) => name.endsWith(".json")).length; }
  catch { return 0; }
}

function describeRun(pointer) {
  if (!pointer || typeof pointer.runDir !== "string") return null;
  const runDir = pointer.runDir;
  const inventory = readJsonOrNull(runFiles(runDir).inventory);
  return {
    runId: basename(runDir),
    phase: pointer.phase || "unknown",
    updatedAt: pointer.updatedAt || null,
    candidates: inventory?.counts?.candidates ?? null,
    scope: inventory?.source?.scope || null,
    hasReview: existsSync(runFiles(runDir).review),
    reviewPath: runFiles(runDir).review,
    inventoryPath: runFiles(runDir).inventory,
    promptPath: runFiles(runDir).prompt,
    hasProposal: existsSync(runFiles(runDir).proposal),
    proposalOptions: pointer.phase === PHASE.AWAITING_PROPOSAL ? readProposalOptions(runDir) : null,
    proposalPath: runFiles(runDir).proposal,
    hasDecisions: existsSync(runFiles(runDir).decisions),
    hasPlanSource: existsSync(runFiles(runDir).planSource),
    receipts: countFiles(runFiles(runDir).receipts),
    result: pointer.result || null,
  };
}

const t = translator("ko");

// 사용자가 버튼으로 하는 일과 에이전트가 하는 일을 구분해 다음 행동 하나만 돌려준다.
export function nextAction({ lock, run }) {
  if (lock?.locked && !lock.stale) {
    return { actor: "user", text: "다른 작업이 잠금을 잡고 있다. 그 작업이 끝날 때까지 기다린다" };
  }
  if (!run || run.phase === PHASE.COMPLETE) {
    return { actor: "user", text: `화면에서 수집 범위를 고르고 ‘${t("scan.collectButton")}’을 누른다` };
  }
  if ((run.phase === PHASE.READY_TO_APPLY && run.hasPlanSource) ||
      (run.phase === PHASE.AWAITING_PROPOSAL && run.receipts > 0)) {
    return { actor: "user", text: `화면에서 ‘${t("review.applyResume")}’을 누른다` };
  }
  if (run.phase === PHASE.READY_TO_APPLY) {
    return { actor: "user", text: `화면에서 검토가 끝난 결정의 ‘${t("review.applyStart")}’을 누른다` };
  }
  if (run.phase === PHASE.AWAITING_PROPOSAL && !run.hasProposal) {
    return {
      actor: "agent",
      text: `"${run.reviewPath}"의 후보와 기준을 읽고 docs/CLASSIFICATION_WORKFLOW.md의 제목 기준과 제안 형식에 맞춰 "${run.proposalPath}"을 쓴다. node src/workflow.js validate-proposal "${run.inventoryPath}" "${run.proposalPath}"로 검증한다`,
    };
  }
  return { actor: "user", text: `화면에서 제안을 검토한 뒤 ‘${t("review.apply")}’을 누른다` };
}

export function buildBrief({ appRoot, dataDir = "", now = () => Date.now() } = {}) {
  const resolvedRoot = resolve(appRoot);
  const dir = resolveDataDir({ dataDir, appRoot: resolvedRoot });
  const lock = lockStatus({ dataDir: dir, now });
  const pointer = readJsonOrNull(join(resolvedRoot, ".local", "maintenance-web.json"));
  const run = pointer?.version === 1 ? describeRun(pointer) : null;
  const trash = readTrash(dir);
  return {
    lock: lock.locked ? { device: lock.holder?.device || null, stale: lock.stale } : null,
    run,
    trash: trash.items.length ? { projects: trashProjects(trash), count: trash.items.length } : null,
    next: nextAction({ lock, run }),
  };
}

export function formatBrief(brief) {
  const lines = [];
  lines.push(`잠금: ${brief.lock ? `${brief.lock.device || "unknown"}${brief.lock.stale ? " (오래됨)" : ""}` : "없음"}`);
  if (brief.run) {
    const r = brief.run;
    const scope = r.scope ? ` · 범위 ${r.scope.kind === "project" ? `프로젝트 ${r.scope.projectNames.join(", ")}` : r.scope.kind === "work" ? `프로젝트 ${r.scope.projectNames.join(", ")}의 Work 대화` : r.scope.kind === "recent" ? `최근 ${r.scope.days}일` : r.scope.kind === "untidy" ? "미정돈" : r.scope.kind === "all" ? "전체" : "프로젝트 없는 대화"}` : "";
    lines.push(
      `최근 실행: ${r.runId} · ${r.phase}${scope} · 후보 ${r.candidates ?? "?"}건`
      + ` · 분류안 ${r.hasProposal ? "있음" : "없음"} · 결정 ${r.hasDecisions ? "있음" : "없음"} · 영수증 ${r.receipts}건`,
    );
  } else {
    lines.push("최근 실행: 없음");
  }
  if (brief.trash) lines.push(`삭제후보: ${brief.trash.count}건 (ChatGPT 프로젝트 ${brief.trash.projects.map((name) => `「${name}」`).join(", ")}) — 화면의 '삭제후보 확인'에서 사용자가 확정한다`);
  for (const instruction of proposalOptionInstructions(brief.run?.proposalOptions, "ko")) lines.push(instruction);
  lines.push(`다음: [${brief.next.actor === "agent" ? "에이전트" : "사용자"}] ${brief.next.text}`);
  return lines.join("\n");
}

const isDirect = process.argv[1] && resolve(process.argv[1]) === fileURLToPath(import.meta.url);
if (isDirect) {
  const appRoot = fileURLToPath(new URL("..", import.meta.url));
  const brief = buildBrief({ appRoot });
  console.log(process.argv.includes("--json") ? JSON.stringify(brief, null, 2) : formatBrief(brief));
}
