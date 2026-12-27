import assert from "node:assert/strict";
import fs, { mkdirSync, readFileSync, utimesSync, writeFileSync } from "node:fs";
import { syncBuiltinESMExports } from "node:module";
import { tmpdir } from "node:os";
import { join } from "node:path";
import test from "node:test";
import { withTemp } from "./support/tmp.js";
import { fakeProjectId } from "./support/fake-chatgpt.js";

import { sha256 } from "../src/content-hash.js";
import { PHASE } from "../src/phases.js";
import { runFiles } from "../src/run-files.js";
import { createSafeDiagnostic, readPointer, writePointer } from "../src/web-common.js";
import { buildReviewedDecisions, buildReviewedDecisionsFromInputs, writeReviewedDecisions } from "../src/web-decisions.js";
import { jobEvent } from "../src/web-jobs.js";
import { sessionData } from "../src/web-views.js";
import { applyWorkflow, planReuseDecision, resumableRunDir } from "../src/web-workflows.js";

function inventoryFixture(root) {
  const inventoryPath = join(root, "inventory.json");
  const inventory = {
    version: 1,
    kind: "conversation-maintenance-inventory",
    warnings: [],
    projects: [{ projectName: "조사" }],
    conversations: [
      { conversationId: "c-new", title: "임시 제목", projectName: null },
      { conversationId: "c-proj", title: "기존 — 제목", projectName: "조사" },
    ],
  };
  writeFileSync(inventoryPath, JSON.stringify(inventory));
  return { pointer: { runDir: root, inventoryPath }, inventory };
}

test("approved proposals become complete reviewed decisions without extra fields", () => {
  const pointer = { runDir: "/tmp/local-run" };
  const result = buildReviewedDecisions(pointer, {
    inventoryDigest: "abc",
    items: [
      {
        conversationId: "keep-id",
        suggestedDecision: "keep",
        suggestedNewTitle: "주제 — 정리 결과",
        suggestedProjectAction: "use-or-create",
        suggestedProjectName: "조사",
        rationale: "보존 가치가 있다.",
      },
      {
        conversationId: "delete-id",
        suggestedDecision: "delete",
        suggestedProjectAction: "none",
        rationale: "재사용 가치가 없다.",
      },
    ],
  });

  assert.equal(result.kind, "reviewed-decisions");
  assert.equal(result.decisions.length, 2);
  assert.deepEqual(result.decisions[0], {
    conversationId: "keep-id",
    decision: "keep",
    newTitle: "주제 — 정리 결과",
    projectName: "조사",
    reviewed: true,
    rationale: "보존 가치가 있다.",
  });
  assert.deepEqual(result.decisions[1], {
    conversationId: "delete-id",
    decision: "delete",
    reviewed: true,
    rationale: "재사용 가치가 없다.",
  });
});

test("jobEvent updates a retry notice in place instead of piling up", () => {
  const job = { events: [] };
  jobEvent(job, "lock", "로컬 유지관리 잠금을 획득합니다.");
  jobEvent(job, "retry", "연결이 잠시 끊겼습니다. 5초 뒤 다시 시도합니다(1번째 재시도).");
  jobEvent(job, "rate-limit", "ChatGPT가 요청 속도를 제한했습니다(429). 10초 뒤 다시 시도합니다.");
  jobEvent(job, "rate-limit", "ChatGPT가 요청 속도를 제한했습니다(429). 20초 뒤 다시 시도합니다.");
  jobEvent(job, "ready", "3개 후보의 분류 요청 준비가 끝났습니다.");
  assert.equal(job.events.length, 3);
  assert.equal(job.events[1].stage, "rate-limit");
  assert.match(job.events[1].message, /20초/);
  assert.equal(job.events[2].stage, "ready");
});

test("GUI decisions require a complete inventory and validate titles, deletions and project changes", async () => {
  await withTemp("maintenance-web-inv-", (root) => {
    const { pointer, inventory } = inventoryFixture(root);
    const review = (decisions) => buildReviewedDecisionsFromInputs(pointer, inventory, decisions);
    const decisions = [
      { conversationId: "c-new", decision: "keep", newTitle: "새 주제 — 정리 결과", projectName: "신규 조사" },
      { conversationId: "c-proj", decision: "delete" },
    ];
    assert.throws(() => buildReviewedDecisionsFromInputs(pointer, { ...inventory, warnings: ["불완전한 수집"] }, decisions), /경고가 있어/);
    const result = review(decisions);
    assert.equal(result.kind, "reviewed-decisions");
    assert.match(result.inventoryDigest, /^[0-9a-f]{64}$/);
    assert.equal(result.receiptDir, join(root, "receipts"));
    assert.deepEqual(result.decisions[0], {
      conversationId: "c-new", decision: "keep", newTitle: "새 주제 — 정리 결과", projectName: "신규 조사", reviewed: true,
    });
    assert.deepEqual(result.decisions[1], { conversationId: "c-proj", decision: "delete", reviewed: true });
    assert.throws(() => review([
      { conversationId: "c-new", decision: "keep", newTitle: "주제 — 결과", projectName: "조사" },
    ]), /하나의 결정/);
    assert.throws(() => review([
      { conversationId: "c-new", decision: "keep", newTitle: "형식없는제목", projectName: "조사" },
      { conversationId: "c-proj", decision: "keep", projectName: "조사" },
    ]), /주제 — 작업\/결과/);
    const moved = review([
      { conversationId: "c-new", decision: "keep", newTitle: "주제 — 결과", projectName: "조사" },
      { conversationId: "c-proj", decision: "keep", projectName: "다른 프로젝트" },
    ]);
    assert.equal(moved.decisions[1].projectName, "다른 프로젝트");
    assert.throws(() => review([
      { conversationId: "c-new", decision: "delete", newTitle: "주제 — 결과" },
      { conversationId: "c-proj", decision: "keep", projectName: "조사" },
    ]), /제목은 바꿀 수 없습니다/);
    const kept = review([
      { conversationId: "c-new", decision: "keep", newTitle: "임시 제목", keepTitle: true, projectName: "" },
      { conversationId: "c-proj", decision: "keep", projectName: "조사" },
    ]);
    assert.equal(kept.decisions[0].keepTitle, true);
    assert.equal(kept.decisions[0].newTitle, undefined);
    assert.throws(() => review([
      { conversationId: "c-new", decision: "keep", projectName: "" },
      { conversationId: "c-proj", decision: "keep", projectName: "조사" },
    ]), /주제 — 작업\/결과/);
    const projectless = review([
      { conversationId: "c-new", decision: "keep", newTitle: "주제 — 결과", projectName: "" },
      { conversationId: "c-proj", decision: "keep", projectName: "조사" },
    ]);
    assert.equal(projectless.decisions[0].projectName, null);
  });
});

test("copyable diagnostics redact tokens and the private workspace path", () => {
  const workspace = join(tmpdir(), "private-workspace");
  const token = "eyJheader.payload.signature";
  const result = createSafeDiagnostic("scan", new Error(
    `Bearer ${token} failed in ${workspace}/data/runs/x.json`,
  ), workspace, "run-1");
  const serialized = JSON.stringify(result);
  assert.equal(result.stage, "scan");
  assert.equal(result.runId, "run-1");
  assert.doesNotMatch(serialized, /eyJheader/);
  assert.equal(serialized.includes(workspace), false);
  assert.match(serialized, /<redacted>/);
  assert.match(serialized, /<workspace>/);
});

// ---- 적용 실패 후 결정을 바꿨을 때의 계획 재사용 ----

const DECISIONS_DIGEST = "d".repeat(64);

test("plan reuse follows the decisions digest: reuse, compile, recompile or halt once anything was applied", () => {
  const decide = (state) => planReuseDecision({ hasCompiledArtifacts: true, stampDigest: DECISIONS_DIGEST, decisionsDigest: DECISIONS_DIGEST, hasReceipts: false, ...state });
  assert.deepEqual(decide({ hasReceipts: true }), { action: "reuse", reason: "match" });
  assert.equal(decide({ hasCompiledArtifacts: false, stampDigest: null }).action, "compile");
  assert.deepEqual(decide({ stampDigest: "a".repeat(64) }), { action: "recompile", reason: "changed" });
  assert.deepEqual(decide({ stampDigest: "a".repeat(64), hasReceipts: true }), { action: "halt", reason: "changed-after-apply" });
  assert.deepEqual(decide({ stampDigest: null }), { action: "recompile", reason: "unknown-source" });
  assert.deepEqual(decide({ stampDigest: null, hasReceipts: true }), { action: "halt", reason: "unknown-source-after-apply" });
});

// 2026-12-04: Windows stopped before the next rename while replacing the receipt.
// Reopening review then replaced an approved destination with the proposal's default.
test("applying after a receipt write failure preserves the approved destination and skips completed renames", async (t) => {
  await withTemp("maintenance-apply-resume-", async (workspace) => {
    const dataDir = join(workspace, "data");
    const runDir = join(dataDir, "runs", "resume");
    const files = runFiles(runDir);
    mkdirSync(files.jsonDir, { recursive: true });
    const ids = ["55555555-5555-4555-8555-555555555501", "55555555-5555-4555-8555-555555555502"];
    const projectId = fakeProjectId(1);
    const projectName = "Approved project";
    const conversations = ids.map((conversationId, index) => {
      const title = `Original ${index}`;
      const backup = JSON.stringify({ conversation_id: conversationId, title, mapping: { root: { id: "root", message: null } } });
      const backupFile = join(files.jsonDir, `${index}.json`);
      writeFileSync(backupFile, backup);
      return { conversationId, title, backupFile, backupSha256: sha256(backup), projectName: null };
    });
    const catalog = { conversations, projects: [{ projectName, conversationCount: 0 }] };
    writeFileSync(files.catalog, JSON.stringify(catalog));
    writeFileSync(files.inventory, JSON.stringify({ ...catalog, version: 1, kind: "conversation-maintenance-inventory",
      warnings: [], runRoot: runDir, catalogFile: files.catalog }));
    const pointer = { runDir, inventoryPath: files.inventory, phase: PHASE.AWAITING_PROPOSAL };
    writePointer(workspace, pointer);
    const decisions = ids.map((conversationId, index) => ({
      conversationId, decision: "keep", newTitle: `Topic ${index} — Approved title`, projectName: index === 1 ? projectName : null,
    }));
    writeReviewedDecisions(workspace, dataDir, decisions);
    const approved = readFileSync(files.decisions);
    const remote = new Map(conversations.map(({ conversationId, title }) =>
      [conversationId, { conversation_id: conversationId, title, gizmo_id: null }]));
    const writes = [];
    const api = {
      getConversation: async (id) => ({ ok: true, data: { ...remote.get(id) } }),
      patchConversation: async (id, change) => { writes.push(id); Object.assign(remote.get(id), change); },
      listProjectSidebar: async () => ({ ok: true, data: { items: [{ id: projectId, display: { name: projectName } }] } }),
      createProject: async () => assert.fail("The approved project already exists"),
      moveConversation: async (id, destination) => {
        remote.get(id).gizmo_id = destination;
        return { ok: true, data: { success: true } };
      },
    };
    const apply = () => applyWorkflow(workspace, dataDir, api, "11111111-2222-4333-8444-555555555555", false,
      { kind: "apply", events: [], locale: "en" });
    const rename = fs.renameSync;
    const windows = process.platform === "win32";
    let transientFailure = false;
    let failedAttempts = 0;
    const blocked = () => Object.assign(new Error("EPERM: cannot replace receipt"), { code: "EPERM" });
    const mock = t.mock.method(fs, "renameSync", (from, to) => {
      if (to.startsWith(files.receipts)) {
        const receipt = JSON.parse(readFileSync(from, "utf8"));
        if (windows && !transientFailure) {
          transientFailure = true;
          throw blocked();
        }
        if (receipt.currentActions?.[0]?.conversationId === ids[1]) {
          failedAttempts++;
          throw blocked();
        }
      }
      return rename(from, to);
    });
    syncBuiltinESMExports();
    try {
      await assert.rejects(apply(), { code: "EPERM" });
    } finally {
      mock.mock.restore();
      syncBuiltinESMExports();
    }
    assert.equal(failedAttempts, windows ? 4 : 1);
    assert.deepEqual(writes, [ids[0]]);
    assert.equal(readPointer(workspace, dataDir).phase, PHASE.READY_TO_APPLY);
    const resaved = [decisions[0], { ...decisions[1], projectName: "Proposal default" }];
    for (const phase of [PHASE.READY_TO_APPLY, PHASE.AWAITING_PROPOSAL]) {
      writePointer(workspace, { ...pointer, phase });
      const reopened = sessionData(workspace, dataDir, "en");
      assert.equal(reopened.step, "apply");
      assert.equal(reopened.run.applyStarted, true);
      assert.throws(() => writeReviewedDecisions(workspace, dataDir, resaved));
      assert.deepEqual(readFileSync(files.decisions), approved);
    }
    await apply();
    assert.deepEqual(writes, ids);
    assert.equal(remote.get(ids[1]).gizmo_id, projectId);
    assert.equal(readPointer(workspace, dataDir).phase, PHASE.COMPLETE);
  });
});

test("an interrupted collection of the same scope resumes its run folder; other scopes, finished or superseded runs start a new one", async () => {
  await withTemp("maintenance-resume-", async (dataDir) => {
    const scope = { kind: "recent", days: 7 };
    const first = resumableRunDir(dataDir, scope);
    mkdirSync(join(first, "json"), { recursive: true });
    assert.equal(resumableRunDir(dataDir, scope), first);
    assert.notEqual(resumableRunDir(dataDir, { kind: "recent", days: 14 }), first);
    writeFileSync(join(first, "inventory.json"), "{}");
    assert.notEqual(resumableRunDir(dataDir, scope), first);

    // 그 뒤 전체 범위 수집을 끝냈으면 예전에 끊긴 폴더는 이어받지 않는다.
    const other = resumableRunDir(dataDir, { kind: "recent", days: 14 });
    mkdirSync(join(other, "json"), { recursive: true });
    const all = resumableRunDir(dataDir, { kind: "all" });
    mkdirSync(all, { recursive: true });
    writeFileSync(join(all, "inventory.json"), "{}");
    utimesSync(join(all, "inventory.json"), new Date(Date.now() + 60000), new Date(Date.now() + 60000));
    assert.notEqual(resumableRunDir(dataDir, { kind: "recent", days: 14 }), other);
  });
});
