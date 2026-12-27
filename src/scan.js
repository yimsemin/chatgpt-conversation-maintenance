// 스캔: 고른 범위의 대화를 후보로 삼고 후보 본문을 받아 인벤토리를 만든다. ChatGPT는 읽기만 한다.
import { existsSync, mkdirSync, readFileSync, readdirSync, statSync, writeFileSync } from "node:fs";
import { join, resolve } from "node:path";
import { assert } from "./assert.js";
import { httpFailureKind } from "./error-kinds.js";
import { message } from "./i18n.js";
import { runFiles } from "./run-files.js";
import { writeJsonAtomic } from "./fs-json.js";
import { attachmentReferenceCount, contentSha256, sha256 } from "./content-hash.js";
import { isWorkOrigin, needsWorkMove } from "./work-chat.js";
import { runsDir } from "./data-dir.js";
import { collectConversationCatalog, collectScopedCatalog, timeMilliseconds } from "./catalog.js";
import { isNormalizedTitle } from "./title-rules.js";

try { process.umask(0o077); } catch {}

// 수집 도중 끊긴 실행만 같은 폴더에서 이어받는다. 인벤토리까지 만든 실행은 다시 쓰지 않는다.
function prepareRunDirectory(path) {
  const root = resolve(path);
  mkdirSync(root, { recursive: true });
  assert(statSync(root).isDirectory(), `Run path is not a directory: ${root}`);
  assert(readdirSync(root).every((name) => name === "json" || name === "scan-draft.json"), `Run directory is not resumable: ${root}`);
  mkdirSync(join(root, "json"), { recursive: true });
  return root;
}

// 수집 범위. kind: "unassigned"(프로젝트 없는 대화) | "project"(projectName 프로젝트) | "recent"(최근 days일 안에 수정) |
// "untidy"(수정 최신순으로 읽다 표준 제목 대화가 3건 연달아 나오면 멈춤) | "work"(projectNames 프로젝트의 Work 대화만 후보) | "all"(모든 대화, 보관된 것 포함 — 전체 재정비용).
export const SCOPE_KINDS = ["unassigned", "project", "recent", "untidy", "work", "all"];
const MAX_RECENT_DAYS = 3650;
const MAX_SCOPE_PROJECTS = 20;

export function validateScope(scope) {
  assert(scope && typeof scope === "object" && !Array.isArray(scope), message("error.scopeInvalid"));
  assert(SCOPE_KINDS.includes(scope.kind), message("error.scopeKindInvalid"));
  if (scope.kind === "project" || scope.kind === "work") {
    const names = scope.projectNames;
    assert(Array.isArray(names), message("error.projectNamesRequired"));
    assert(names.length >= 1 && names.length <= MAX_SCOPE_PROJECTS, message("error.projectCountRange", { max: MAX_SCOPE_PROJECTS }));
    for (const name of names) {
      assert(typeof name === "string" && name.trim() === name && name.length > 0 && name.length <= 100, message("error.projectNameInvalid"));
    }
    return { kind: scope.kind, projectNames: [...new Set(names)] };
  }
  const validDays = (days) => Number.isInteger(days) && days >= 1 && days <= MAX_RECENT_DAYS;
  if (scope.kind === "recent") {
    assert(validDays(scope.days), message("error.daysInvalid"));
    return { kind: "recent", days: scope.days };
  }
  if (scope.kind === "unassigned") {
    // days 가 없으면 기간 제한 없이 프로젝트 없는 대화 전체다.
    assert(scope.days == null || validDays(scope.days), message("error.daysInvalid"));
    return scope.days == null ? { kind: "unassigned" } : { kind: "unassigned", days: scope.days };
  }
  return { kind: scope.kind };
}

// adoptTitle: 방금 받은 본문의 제목이 목록의 제목과 다르면(수집하는 사이 ChatGPT가 제목을 붙이거나 바꿈) 본문의 제목이 더 새것이므로 그것을 쓴다.
// 저장해 둔 본문을 재사용할 때는 제목이 같아야 한다.
function conversationRecord(catalogItem, data, raw, backupFile, { adoptTitle = false } = {}) {
  const id = data?.conversation_id || data?.id;
  assert(id === catalogItem.conversationId, `Conversation download returned a different ID: ${catalogItem.conversationId}`);
  assert(adoptTitle ? typeof data?.title === "string" : data?.title === catalogItem.title, `Conversation title changed during scan: ${catalogItem.conversationId}`);
  assert(data?.mapping && typeof data.mapping === "object" && Object.keys(data.mapping).length > 0,
    `Conversation has no mapping: ${catalogItem.conversationId}`);
  return {
    ...catalogItem,
    ...(adoptTitle ? { title: data.title } : {}),
    ...(isWorkOrigin(data.conversation_origin) ? { isWork: true } : {}),
    messageCount: Object.values(data.mapping).filter((node) => node?.message).length,
    attachmentReferenceCount: attachmentReferenceCount(data),
    contentSha256: contentSha256(data),
    backupFile,
    backupBytes: raw.length,
    backupSha256: sha256(raw),
  };
}

// 저장해 둔 본문이 이 대화의 지금 상태와 맞으면 그 기록을 돌려주고, 아니면 null 이다(없음·깨짐·제목 불일치·그 뒤 수정됨).
// 같은 시각도 엔드포인트마다 0.1~0.3초 어긋나므로 수정 시각 비교에 허용 오차를 둔다.
const RESUME_TIME_TOLERANCE_MS = 2000;
function storedBodyRecord(file, catalogItem, backupFile) {
  try {
    const raw = readFileSync(file);
    const data = JSON.parse(raw.toString("utf8"));
    const stored = timeMilliseconds(data?.update_time);
    const listed = timeMilliseconds(catalogItem.updateTime);
    if (stored !== null && listed !== null && Math.abs(stored - listed) > RESUME_TIME_TOLERANCE_MS) return null;
    return { record: conversationRecord(catalogItem, data, raw, backupFile), raw };
  } catch { return null; }
}

// 받지 못하는 대화 건너뛰기: 이 횟수만큼 시도해도 응답이 실패로 오면 그 대화만 건너뛴다(첫 시도 포함).
const SKIP_AFTER_FAILURES = 4;
// 로그인 만료(401)와 요청 제한(429)은 그 대화의 문제가 아니라 계정 전체의 상태다. 건너뛰면 멀쩡한 대화가 줄줄이 빠지므로 멈추고 이어받는다.
const ACCOUNT_WIDE_FAILURES = new Set([401, 429]);

// 사용자가 검토 화면에서 제목 변경을 해제해 둔 대화(id -> 그때의 제목). 제목이 그대로인 동안만 "정돈된" 것으로 본다.
// 결정에는 제목을 적지 않으므로 그때의 제목은 같은 실행의 인벤토리에서 읽는다. 같은 대화가 여러 번 나오면 나중 결정이 이긴다.
export function keptTitleMap(dataDir) {
  const root = runsDir(dataDir);
  const kept = new Map();
  if (!existsSync(root)) return kept;
  const readRun = (name) => {
    const files = runFiles(join(root, name));
    try { return { at: statSync(files.decisions).mtimeMs, files, decisions: JSON.parse(readFileSync(files.decisions, "utf8")).decisions }; }
    catch { return null; }
  };
  for (const { files, decisions } of readdirSync(root).map(readRun).filter(Boolean).sort((a, b) => a.at - b.at)) {
    const ids = new Set((Array.isArray(decisions) ? decisions : []).filter((item) => item?.keepTitle === true).map((item) => item.conversationId));
    if (!ids.size) continue;
    try {
      const inventory = JSON.parse(readFileSync(files.inventory, "utf8"));
      // Work 대화 골라내기는 제목을 보지 않는 정리라, 거기서 그대로 둔 제목은 사용자가 정한 제목이 아니다.
      if (inventory.source?.scope?.kind === "work") continue;
      for (const item of inventory.conversations) if (ids.has(item.conversationId)) kept.set(item.conversationId, item.title);
    } catch {}
  }
  return kept;
}

// 이전 수집 실행의 본문 폴더(json/)를 새 것부터 돌려준다. 그 안의 본문은 아직 수정되지 않았으면 다시 받지 않고 재활용한다.
export function reusableBodyDirs(dataDir, excludeRunDir) {
  const root = runsDir(dataDir);
  if (!existsSync(root)) return [];
  const exclude = resolve(excludeRunDir);
  return readdirSync(root).map((name) => join(root, name)).filter((dir) => dir !== exclude && existsSync(join(dir, "json")))
    .map((dir) => ({ dir: join(dir, "json"), at: statSync(join(dir, "json")).mtimeMs })).sort((a, b) => b.at - a.at).map((item) => item.dir);
}

// 본문을 준비한다. 순서: 이 실행에 이미 받은 것 → 이전 실행의 것(재활용) → ChatGPT에서 받기.
// skipFailed 이면 SKIP_AFTER_FAILURES 번 시도해 실패하는 대화는 null 을 돌려주고(호출 쪽이 건너뜀), 아니면 실패로 중단한다.
async function downloadConversation(api, catalogItem, jsonDirectory, { resume = false, reuseDirs = [], skipFailed = false, onSkip = () => {}, onReuse = () => {}, onBody = () => {} } = {}) {
  const backupFile = resolve(jsonDirectory, `${catalogItem.conversationId}.json`);
  if (resume) {
    const own = existsSync(backupFile) ? storedBodyRecord(backupFile, catalogItem, backupFile) : null;
    if (own) { onBody(catalogItem, "own"); return own.record; }
    for (const dir of reuseDirs) {
      const file = join(dir, `${catalogItem.conversationId}.json`);
      const found = existsSync(file) ? storedBodyRecord(file, catalogItem, backupFile) : null;
      if (!found) continue;
      writeFileSync(backupFile, found.raw, { mode: 0o600, flag: "w" });
      onReuse(catalogItem);
      onBody(catalogItem, "reuse");
      return found.record;
    }
  }
  const response = await api.getConversation(catalogItem.conversationId, skipFailed ? { tries: SKIP_AFTER_FAILURES } : {});
  if (!response.ok && skipFailed && !ACCOUNT_WIDE_FAILURES.has(response.status)) { onSkip({ conversationId: catalogItem.conversationId, title: catalogItem.title, status: response.status ?? null }); return null; }
  assert(response.ok, `Conversation download failed for ${catalogItem.conversationId}: HTTP ${response.status}`
    + (response.bodySnippet ? ` (${String(response.bodySnippet).slice(0, 120)})` : ""), httpFailureKind(response.status));
  const data = response.data;
  const raw = Buffer.from(JSON.stringify(data, null, 2));
  const record = conversationRecord(catalogItem, data, raw, backupFile, { adoptTitle: true });
  writeFileSync(backupFile, raw, { mode: 0o600, flag: resume ? "w" : "wx" });
  onBody(catalogItem, "fetch");
  return record;
}

function maintenanceInventory({ runRoot, catalogPath, catalog, conversations, scope, partial = null, skipped = [], standardTitlesExcluded = 0, workChecked = null }) {
  return {
    version: 1,
    kind: "conversation-maintenance-inventory",
    generatedAt: catalog.generatedAt,
    runRoot,
    catalogFile: catalogPath,
    source: { mode: "scope", scope },
    counts: {
      catalogConversations: catalog.conversations.length,
      candidates: conversations.length,
      attachmentReferences: conversations.reduce((sum, item) => sum + item.attachmentReferenceCount, 0),
    },
    warnings: [],
    ...(partial ? { partial } : {}),
    ...(skipped.length ? { skipped } : {}),
    ...(standardTitlesExcluded ? { standardTitlesExcluded } : {}),
    ...(workChecked === null ? {} : { workChecked }),
    projects: catalog.projects,
    conversations: conversations.sort((left, right) => left.conversationId.localeCompare(right.conversationId)),
  };
}

// 범위 안의 대화를 모두 후보로 받는다(지난 확인과 비교하지 않는다). 도중에 끊긴 실행 폴더는 같은 runDir 로 이어받는다.
// 프로젝트·기록 파일은 만들지 않고 실행 폴더(runDir)에만 결과를 남긴다.
export async function scanMaintenanceRun({ runDir, api, scope, skipFailed = false, skipStandardTitles = false, keptTitles = new Map(), reuseDirs = [], knownProjects = [], now = () => new Date(), onProgress = () => {}, onSkip = () => {}, onReuse = () => {}, onBody = () => {} }) {
  const validScope = validateScope(scope);
  // Work 대화 골라내기는 제목과 상관없이 모든 대화를 확인해야 한다.
  if (validScope.kind === "work") skipStandardTitles = false;
  const root = prepareRunDirectory(runDir);
  const catalog = validScope.kind === "all"
    ? await collectConversationCatalog(api, now, onProgress)
    : await collectScopedCatalog(api, validScope, now, onProgress, { knownProjects });
  // 본문은 수정 시각 최신순으로 받는다(끊겨도 최근 대화가 먼저 남는다).
  const inScope = catalog.conversations.filter((item) => validScope.kind === "all" || !item.isArchived);
  // skipStandardTitles: 제목이 이미 표준 형식이거나 사용자가 제목 변경을 해제해 둔(keptTitles, 제목이 그대로일 때만) 대화는 본문을 받지 않고
  // 후보에서 뺀다(제목이 표준이어도 프로젝트가 틀릴 수는 있다).
  const settled = (item) => isNormalizedTitle(item.title) || keptTitles.get(item.conversationId) === item.title;
  const standardTitlesExcluded = skipStandardTitles ? inScope.filter(settled).length : 0;
  const selected = (skipStandardTitles ? inScope.filter((item) => !settled(item)) : inScope)
    .sort((left, right) => (timeMilliseconds(right.updateTime) ?? 0) - (timeMilliseconds(left.updateTime) ?? 0)
      || left.conversationId.localeCompare(right.conversationId))
    .map((item) => ({ ...item, reasons: ["scope"] }));
  writeJsonAtomic(runFiles(root).scanDraft, { version: 1, kind: "scan-draft", scope: validScope, options: { skipFailed, skipStandardTitles }, catalog, selected, standardTitlesExcluded });
  const candidates = [];
  const skipped = [];
  for (const [index, candidate] of selected.entries()) {
    onProgress({ phase: "downloads", index, total: selected.length, title: candidate.title });
    const record = await downloadConversation(api, candidate, join(root, "json"), { resume: true, reuseDirs, skipFailed, onReuse, onBody, onSkip: (item) => { skipped.push(item); onSkip(item); } });
    if (record) candidates.push({ ...record, reasons: candidate.reasons });
  }
  onProgress({ phase: "downloads", index: selected.length, total: selected.length });
  return publishInventory({ root, catalog, candidates, scope: validScope, skipped, standardTitlesExcluded });
}

function publishInventory({ root, catalog, candidates, scope, partial = null, skipped = [], standardTitlesExcluded = 0 }) {
  const catalogPath = runFiles(root).catalog;
  writeJsonAtomic(catalogPath, catalog, { exclusive: true });
  const workOnly = scope.kind === "work";
  const inventory = maintenanceInventory({ runRoot: root, catalogPath, catalog, conversations: workOnly ? candidates.filter(needsWorkMove) : candidates,
    scope, partial, skipped, standardTitlesExcluded, workChecked: workOnly ? candidates.length : null });
  const inventoryPath = runFiles(root).inventory;
  writeJsonAtomic(inventoryPath, inventory, { exclusive: true });
  return { root, inventoryPath, catalog, inventory };
}

// 끊긴 수집에서 지금까지 받은 본문만으로 인벤토리를 만든다(받지 못한 대화는 후보에서 뺀다). ChatGPT는 읽지 않는다.
// scan-draft.json 은 대화 목록을 다 읽은 뒤 본문을 받기 시작할 때 남긴다. 인벤토리를 만들면 그 폴더는 더 이어받지 않는다.
export function readScanDraft(runDir) {
  const path = runFiles(runDir).scanDraft;
  if (!existsSync(path) || existsSync(runFiles(runDir).inventory)) return null;
  try {
    const draft = JSON.parse(readFileSync(path, "utf8"));
    return draft?.kind === "scan-draft" && Array.isArray(draft.selected) ? draft : null;
  } catch { return null; }
}

export function countDownloaded(runDir, draft) {
  return draft.selected.filter((item) => existsSync(join(runFiles(runDir).jsonDir, `${item.conversationId}.json`))).length;
}

// 끊긴 수집을 이어받는 것은 언제든 된다: 대화 목록을 다시 읽고, 그사이 수정된 대화는 본문을 다시 받는다.
// ChatGPT를 읽지 않고 받아 둔 것만으로 분류하는 것은 목록이 낡지 않은 이 시간 안에만 된다.
// 2026-11-01: 기한 검사가 없어 33일 전 끊긴 수집이 "최근 1일" 후보로 진행됐다.
export const CLASSIFY_PARTIAL_MAX_AGE_MS = 24 * 3600 * 1000;

const collectionPrefix = (name) => /^(overhaul-|scan-[0-9a-f]{8}-)/.exec(name)?.[1] || null;

// 인벤토리가 없는 수집 폴더. 그 뒤에 같은 범위나 전체 범위의 수집을 끝냈으면 더 이어받을 것이 없으므로 뺀다.
export function openCollectionDirs(dataDir) {
  const root = runsDir(dataDir);
  if (!existsSync(root)) return [];
  const finished = new Map();
  const open = [];
  for (const name of readdirSync(root)) {
    if (!name.startsWith("scan-") && !name.startsWith("overhaul-")) continue;
    const runDir = join(root, name);
    const files = runFiles(runDir);
    try {
      if (existsSync(files.inventory)) {
        const prefix = collectionPrefix(name);
        finished.set(prefix, Math.max(finished.get(prefix) || 0, statSync(files.inventory).mtimeMs));
        continue;
      }
      const modified = Math.max(...[runDir, files.scanDraft, files.jsonDir].filter(existsSync).map((path) => statSync(path).mtimeMs));
      open.push({ name, runDir, modified });
    } catch {}
  }
  return open.filter((run) => !(Math.max(finished.get(collectionPrefix(run.name)) || 0, finished.get("overhaul-") || 0) > run.modified));
}

// 가장 최근에 끊긴(대화 목록은 읽었고 받아 둔 본문이 있는) 수집.
export function findPartialScan(dataDir, { now = Date.now() } = {}) {
  for (const { runDir, modified } of openCollectionDirs(dataDir).sort((left, right) => right.modified - left.modified)) {
    const draft = readScanDraft(runDir);
    if (!draft) continue;
    const downloaded = countDownloaded(runDir, draft);
    if (downloaded === 0) continue;
    return { runDir, scope: draft.scope, options: draft.options || null, downloaded, total: draft.selected.length,
      classifiable: now - modified <= CLASSIFY_PARTIAL_MAX_AGE_MS };
  }
  return null;
}

export function finishPartialScan({ runDir }) {
  const root = resolve(runDir);
  const draft = readScanDraft(root);
  assert(draft, message("error.noPartialScan"));
  const candidates = [];
  for (const item of draft.selected) {
    const backupFile = resolve(root, "json", `${item.conversationId}.json`);
    if (!existsSync(backupFile)) continue;
    try {
      const raw = readFileSync(backupFile);
      candidates.push({ ...conversationRecord(item, JSON.parse(raw.toString("utf8")), raw, backupFile), reasons: item.reasons });
    } catch {}
  }
  assert(candidates.length > 0, message("error.noPartialScan"));
  return publishInventory({ root, catalog: draft.catalog, candidates, scope: draft.scope,
    partial: { downloaded: candidates.length, total: draft.selected.length }, standardTitlesExcluded: draft.standardTitlesExcluded || 0 });
}
