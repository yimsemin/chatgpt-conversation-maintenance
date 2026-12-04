import { timeMilliseconds } from "./catalog.js";
import { contentSha256, sha256, stableJson } from "./content-hash.js";
import { CONVERSATION_ID } from "./ids.js";
import { hasBody, isRecord } from "./analysis-runs.js";
import { checkAnalysisSize, packAnalysisZip, readAnalysisZip } from "./analysis-zip.js";

const TYPES = ["collection", "decision", "result", "issue"];
const FORMAT = "chatgpt-conversation-analysis";
const time = (value) => timeMilliseconds(value) ?? -Infinity;
const compareTime = (left, right) => (left > right ? 1 : left < right ? -1 : 0);
const orderByTime = (left, right) => compareTime(time(left.at ?? left.applicationStartedAt), time(right.at ?? right.applicationStartedAt));
const identify = (value) => sha256(stableJson(value));
const versionKey = (version) => JSON.stringify([version.bodyHash, version.currentNode]);
const workRecord = (item) => item.type === "decision" || item.type === "result";

function unique(items, compare = () => 0) {
  return [...new Map(items.map((item) => [identify(item), item]))]
    .sort(([leftKey, left], [rightKey, right]) => compare(left, right) || leftKey.localeCompare(rightKey))
    .map(([, item]) => item);
}

function versionTime(version) {
  return version.sources.reduce((latest, source) => Math.max(latest, time(source.updateTime)), -Infinity);
}

function buildConversation({ conversationId, observations, versions }) {
  const ordered = [...versions.values()].map((version) => ({ ...version, sources: unique(version.sources, orderByTime) }))
    .sort((left, right) => compareTime(versionTime(right), versionTime(left)) || versionKey(left).localeCompare(versionKey(right)));
  const newest = ordered[0];
  const needsReview = ordered.length > 1 && (versionTime(newest) === versionTime(ordered[1])
    || versionTime(ordered.at(-1)) === -Infinity);
  const history = unique(observations, (left, right) => orderByTime(left, right)
    || ["catalog", "candidate", "after-catalog"].indexOf(left.source)
      - ["catalog", "candidate", "after-catalog"].indexOf(right.source));
  return { conversationId, metadata: history.at(-1) ?? null, observations: history, versions: ordered,
    representative: newest && !needsReview ? { bodyHash: newest.bodyHash, currentNode: newest.currentNode } : null,
    needsReview };
}

export function mergeAnalysis(...inputs) {
  const grouped = new Map();
  for (const { conversations } of inputs) {
    for (const row of conversations) {
      const { observations, versions } = row;
      const conversationId = row.conversationId.toLowerCase();
      if (!grouped.has(conversationId)) grouped.set(conversationId, { conversationId, observations: [], versions: new Map() });
      const group = grouped.get(conversationId);
      for (const observation of observations) group.observations.push(observation);
      for (const version of versions) {
        const key = versionKey(version);
        if (!group.versions.has(key)) group.versions.set(key, { ...version, sources: [] });
        for (const source of version.sources) group.versions.get(key).sources.push(source);
      }
    }
  }
  const activity = unique(inputs.flatMap((input) => input.activity).map((item) => item.conversationId
    ? { ...item, conversationId: item.conversationId.toLowerCase() } : item), orderByTime);
  for (const { conversationId } of activity) {
    if (conversationId && !grouped.has(conversationId)) grouped.set(conversationId, { conversationId, observations: [], versions: new Map() });
  }
  const conversations = [...grouped.values()].sort((left, right) => left.conversationId.localeCompare(right.conversationId))
    .map(buildConversation);
  return { conversations, activity };
}

export function analysisCounts({ conversations, activity }) {
  return {
    conversations: conversations.length,
    withBody: conversations.filter((row) => row.versions.length).length,
    withoutBody: conversations.filter((row) => !row.versions.length).length,
    multipleVersions: conversations.filter((row) => row.versions.length > 1).length,
    needsReview: conversations.filter((row) => row.needsReview).length,
    work: activity.filter(workRecord).length,
    issues: activity.filter((item) => item.type === "issue").length,
  };
}

export function analysisChanges(current, incoming) {
  const existing = new Map(current.conversations.map((row) => [row.conversationId, new Set(row.versions.map(versionKey))]));
  const knownWork = new Set(current.activity.filter(workRecord).map(identify));
  const changes = { added: 0, duplicateVersions: 0, newVersions: 0, newWork: 0 };
  for (const row of incoming.conversations) {
    const versions = existing.get(row.conversationId);
    if (!versions) { changes.added++; continue; }
    for (const version of row.versions) {
      if (versions.has(versionKey(version))) changes.duplicateVersions++;
      else changes.newVersions++;
    }
  }
  changes.newWork = incoming.activity.filter((item) => workRecord(item) && !knownWork.has(identify(item))).length;
  return changes;
}

function jsonLines(rows) {
  return Buffer.from(rows.map((row) => JSON.stringify(row)).join("\n") + (rows.length ? "\n" : ""));
}

export function packAnalysis(dataset) {
  const payload = { "conversations.jsonl": jsonLines(dataset.conversations), "activity.jsonl": jsonLines(dataset.activity) };
  const files = Object.fromEntries(Object.entries(payload).map(([name, content]) => [name, sha256(content)]));
  const manifest = { format: FORMAT, version: 1, counts: analysisCounts(dataset), sha256: files };
  return packAnalysisZip({ "manifest.json": Buffer.from(JSON.stringify(manifest, null, 2) + "\n"), ...payload });
}

function requireDataset(condition) {
  if (!condition) throw Object.assign(new Error("Invalid analysis data"), { code: "ANALYSIS_DATA" });
}

function validId(id) {
  return typeof id === "string" && CONVERSATION_ID.test(id);
}

function validOrigin(row) {
  return isRecord(row) && typeof row.runId === "string" && row.runId.length > 0;
}

function parseLines(bytes, validate) {
  checkAnalysisSize(bytes.length);
  const lines = bytes.toString("utf8").split("\n");
  if (lines.at(-1) === "") lines.pop();
  return lines.map((line) => {
    const row = JSON.parse(line);
    requireDataset(validate(row));
    return row;
  });
}

export function unpackAnalysis(path) {
  const files = readAnalysisZip(path);
  try {
    const manifest = JSON.parse(files["manifest.json"]);
    requireDataset(manifest?.format === FORMAT && manifest.version === 1);
    for (const name of ["conversations.jsonl", "activity.jsonl"]) {
      requireDataset(sha256(files[name]) === manifest.sha256?.[name]);
    }
    const conversations = parseLines(files["conversations.jsonl"], (row) =>
      isRecord(row) && validId(row.conversationId) && Array.isArray(row.observations) && row.observations.every(validOrigin)
      && Array.isArray(row.versions) && row.versions.every((version) =>
        isRecord(version) && version.currentNode !== undefined
        && hasBody({ mapping: version.mapping, current_node: version.currentNode })
        && version.bodyHash === contentSha256(version)
        && Array.isArray(version.sources) && version.sources.length && version.sources.every(validOrigin)));
    const activity = parseLines(files["activity.jsonl"], (row) => validOrigin(row)
      && TYPES.includes(row.type) && (row.conversationId === undefined || validId(row.conversationId)));
    return mergeAnalysis({ conversations, activity });
  } catch (error) {
    if (error.code) throw error;
    requireDataset(false);
  }
}
