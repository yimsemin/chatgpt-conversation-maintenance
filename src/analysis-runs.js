import { lstatSync, readdirSync, readFileSync } from "node:fs";
import { basename, join } from "node:path";
import { checkAnalysisSize } from "./analysis-zip.js";
import { contentSha256, sha256 } from "./content-hash.js";
import { CONVERSATION_ID } from "./ids.js";
import { runFiles } from "./run-files.js";

export function isRecord(value) {
  return value !== null && typeof value === "object" && !Array.isArray(value);
}

function filesIn(dir) {
  try {
    return readdirSync(dir, { withFileTypes: true }).sort((left, right) => left.name.localeCompare(right.name));
  } catch (error) {
    if (error.code !== "ENOENT") throw error;
    return [];
  }
}

function readRunJson(path, onInvalid, accept, { required = false } = {}) {
  try {
    const info = lstatSync(path);
    if (!info.isFile()) throw new Error("Not a regular file");
    checkAnalysisSize(info.size);
    const bytes = readFileSync(path);
    const value = JSON.parse(bytes);
    if (!isRecord(value) || !accept(value, bytes)) throw new Error("Invalid analysis source");
    return value;
  } catch (error) {
    if (error.code === "ANALYSIS_SIZE") throw error;
    if (error.code !== "ENOENT" || required) onInvalid(basename(path), error.code === "ENOENT" ? "missing" : "unreadable");
    return null;
  }
}

export function hasBody(value) {
  return isRecord(value.mapping) && Object.keys(value.mapping).length > 0
    && (value.current_node == null || (typeof value.current_node === "string" && Object.hasOwn(value.mapping, value.current_node)));
}

function selectedFields(value, fields) {
  return Object.fromEntries(fields.filter((field) => value[field] !== undefined).map((field) => [field, value[field]]));
}

function collectRun(runDir, rows, activity) {
  const runId = basename(runDir);
  const paths = runFiles(runDir);
  const issue = (file, problem, conversationId) => activity.push({
    type: "issue", runId, file, problem, ...(conversationId ? { conversationId } : {}),
  });
  const read = (path, accept) => readRunJson(path, issue, accept);
  let inventoryDigest;
  const inventory = read(paths.inventory, (value, bytes) => {
    inventoryDigest = sha256(bytes);
    return Array.isArray(value.conversations);
  });
  const draft = inventory ? null : read(paths.scanDraft, (value) =>
    isRecord(value.catalog) && Array.isArray(value.catalog.conversations) && Array.isArray(value.selected));
  const catalog = read(paths.catalog, (value) => Array.isArray(value.conversations)) ?? draft?.catalog;
  const after = read(paths.afterCatalog, (value) => Array.isArray(value.conversations));
  const candidates = inventory?.conversations ?? draft?.selected ?? [];
  const scope = inventory?.source?.scope ?? draft?.scope ?? catalog?.scope?.collected;
  const collectionTime = inventory?.generatedAt ?? catalog?.generatedAt ?? null;
  const skipped = (Array.isArray(inventory?.skipped) ? inventory.skipped : [])
    .map((item) => item?.conversationId).filter((id) => typeof id === "string" && CONVERSATION_ID.test(id));
  if (inventory || catalog) {
    activity.push({ type: "collection", runId, at: collectionTime, scope: scope ?? null,
      complete: catalog?.scope?.complete ?? null, partial: inventory?.partial ?? Boolean(draft),
      candidates: candidates.length, skipped, standardTitlesExcluded: inventory?.standardTitlesExcluded ?? draft?.standardTitlesExcluded ?? 0 });
  }
  for (const [source, snapshot] of [["catalog", catalog], ["candidate", inventory], ["after-catalog", after]]) {
    for (const item of snapshot?.conversations ?? []) {
      if (!isRecord(item) || typeof item.conversationId !== "string" || !CONVERSATION_ID.test(item.conversationId)) {
        issue(source, "invalid-conversation");
        continue;
      }
      const { conversationId, title, projectName, isArchived, createTime, updateTime } = item;
      rows.push({ conversationId, observations: [{ runId, source, at: snapshot.generatedAt ?? null,
        title: title ?? null, projectName: projectName ?? null, isArchived: isArchived ?? null,
        createTime: createTime ?? null, updateTime: updateTime ?? null }], versions: [] });
    }
  }
  const bodyFiles = new Set(filesIn(paths.jsonDir).filter((entry) => entry.isFile()
    && entry.name.endsWith(".json") && CONVERSATION_ID.test(basename(entry.name, ".json"))).map((entry) => entry.name));
  const expected = new Map();
  for (const item of candidates) {
    if (typeof item?.conversationId !== "string" || !CONVERSATION_ID.test(item.conversationId)) continue;
    const file = `${item.conversationId}.json`;
    if (inventory) expected.set(file, item.backupSha256 ?? null);
    if (inventory) bodyFiles.add(file);
  }
  for (const file of [...bodyFiles].sort()) {
    const conversationId = basename(file, ".json");
    const body = readRunJson(join(paths.jsonDir, file), (name, problem) => issue(name, problem, conversationId),
      (value, bytes) => (value.conversation_id || value.id) === conversationId && hasBody(value)
        && (!expected.get(file) || sha256(bytes) === expected.get(file)), { required: true });
    if (!body) {
      rows.push({ conversationId, observations: [], versions: [] });
      continue;
    }
    const version = { bodyHash: contentSha256(body), currentNode: body.current_node ?? null, mapping: body.mapping,
      sources: [{ runId, at: collectionTime, updateTime: body.update_time ?? null, createTime: body.create_time ?? null,
        title: body.title ?? null }] };
    rows.push({ conversationId, observations: [], versions: [version] });
  }
  for (const conversationId of skipped) issue("inventory.json", "skipped", conversationId);

  const decisions = read(paths.decisions, (value) => value.kind === "reviewed-decisions"
    && Boolean(inventory) && value.inventoryDigest === inventoryDigest && Array.isArray(value.decisions));
  for (const item of decisions?.decisions ?? []) {
    if (item?.reviewed !== true || typeof item.conversationId !== "string" || !CONVERSATION_ID.test(item.conversationId)
        || !["keep", "delete"].includes(item.decision)) {
      issue("reviewed-decisions.json", "invalid-decision");
      continue;
    }
    activity.push({ type: "decision", runId, conversationId: item.conversationId, at: decisions.reviewedAt ?? null,
      ...selectedFields(item, ["decision", "newTitle", "projectName", "keepTitle", "trashed", "marked"]) });
  }
  for (const entry of filesIn(paths.receipts)) {
    if (!entry.isFile() || !entry.name.endsWith(".json")) continue;
    const receipt = read(join(paths.receipts, entry.name), (value) => Array.isArray(value.results));
    if (!receipt) continue;
    for (const item of receipt.results) {
      if (!isRecord(item) || (item.conversationId !== undefined
        && (typeof item.conversationId !== "string" || !CONVERSATION_ID.test(item.conversationId)))) {
        issue(entry.name, "invalid-result");
        continue;
      }
      activity.push({ type: "result", runId, applicationId: receipt.runId ?? entry.name,
        at: item.finishedAt ?? null, applicationStartedAt: receipt.startedAt ?? null,
        ...selectedFields(item, ["conversationId", "decision", "expectedTitle", "ok", "skipped", "verification"]),
        action: item.type ?? "manage-conversation", projectName: item.projectName ?? receipt.project?.name ?? null,
        changes: Array.isArray(item.mutations) ? item.mutations.filter(isRecord).map((mutation) =>
          selectedFields(mutation, ["type", "title", "updateTime"])) : [] });
    }
  }
}

export function collectAnalysisRuns(dataDir) {
  const runs = join(dataDir, "runs");
  const conversations = [];
  const activity = [];
  for (const entry of filesIn(runs)) {
    if (entry.isDirectory() && !entry.name.startsWith("codex-")) collectRun(join(runs, entry.name), conversations, activity);
  }
  return { conversations, activity };
}
