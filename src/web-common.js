// 유지관리 웹앱 공용: 요청 읽기·응답, 앱 폴더, 현재 실행 포인터, 안전한 오류 진단.
import { randomUUID } from "node:crypto";
import { existsSync } from "node:fs";
import { hostname } from "node:os";
import { basename, dirname, join, relative, resolve, sep } from "node:path";
import { fileURLToPath } from "node:url";
import { assert } from "./assert.js";
import { runFiles } from "./run-files.js";
import { readJson, writeJsonAtomic } from "./fs-json.js";
import { resolveDataDir, runsDir } from "./data-dir.js";
import { CONFIG } from "./config.js";
import { KIND } from "./error-kinds.js";
import { explainError } from "./errors.js";
import { fallbackLocale, localizedError, message as messageOf, messageText } from "./i18n.js";

export const APP_ROOT = dirname(dirname(fileURLToPath(import.meta.url)));

export const MAX_BODY_BYTES = 2 * 1024 * 1024;

export function jsonResponse(res, status, value) {
  res.writeHead(status, {
    "Content-Type": "application/json; charset=utf-8",
    "Cache-Control": "no-store",
    "X-Content-Type-Options": "nosniff",
  });
  res.end(JSON.stringify(value));
}

export async function readRequestJson(req, limit = MAX_BODY_BYTES) {
  let size = 0;
  const chunks = [];
  for await (const chunk of req) {
    size += chunk.length;
    assert(size <= limit, messageOf("error.requestTooLarge"));
    chunks.push(chunk);
  }
  try { return JSON.parse(Buffer.concat(chunks).toString("utf8")); }
  catch { throw localizedError(messageOf("error.requestInvalidJson")); }
}

function isInside(root, path) {
  const rel = relative(resolve(root), resolve(path));
  return rel === "" || (!rel.startsWith(`..${sep}`) && rel !== "..");
}

// 앱 폴더(이 저장소 폴더)와 그 안의 데이터 폴더. 요청이 폴더를 고르지 않는다: 이 폴더를 지우면 관련 파일이 모두 지워진다.
export function appFolders() {
  const workspace = CONFIG.root ? resolve(CONFIG.root) : APP_ROOT;
  return { workspace, dataDir: resolveDataDir({ appRoot: workspace }) };
}

export function pointerPath(workspace) {
  return join(workspace, ".local", "maintenance-web.json");
}

export function readPointer(workspace, dataDir) {
  const path = pointerPath(workspace);
  if (!existsSync(path)) return null;
  const pointer = readJson(path, messageOf("file.runPointer"));
  if (pointer?.version !== 1 || typeof pointer.runDir !== "string") return null;
  if (!isInside(runsDir(dataDir), pointer.runDir)) return null;
  return pointer;
}

export function writePointer(workspace, value) {
  writeJsonAtomic(pointerPath(workspace), {
    version: 1,
    updatedAt: new Date().toISOString(),
    ...value,
  });
}

export function publicPointer(pointer) {
  return {
    phase: pointer.phase,
    runId: basename(pointer.runDir),
    runDir: pointer.runDir,
    inventoryPath: pointer.inventoryPath,
    reviewPath: pointer.reviewPath || null,
    proposalPath: pointer.proposalPath || runFiles(pointer.runDir).proposal,
    updatedAt: pointer.updatedAt,
    result: pointer.result || null,
  };
}

function safeText(value, workspace = "") {
  let text = String(value || messageText(fallbackLocale, messageOf("cli.unknownError")));
  if (workspace) text = text.split(resolve(workspace)).join("<workspace>");
  text = text
    .replace(/Bearer\s+[A-Za-z0-9._~-]+/gi, "Bearer <redacted>")
    .replace(/eyJ[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+\.[A-Za-z0-9_-]+/g, "<redacted-token>")
    .replace(/"accessToken"\s*:\s*"[^"]+"/gi, '"accessToken":"<redacted>"');
  return text.slice(0, 3000);
}

function errorCode(message, kind) {
  if (kind === KIND.staleTitle) return "STALE_TITLE";
  if (kind === KIND.rateLimited) return "RATE_LIMITED";
  if (kind === KIND.remoteAuth) return "AUTH_INVALID";
  if (kind) return "WORKFLOW_FAILED";
  const value = String(message).toLowerCase();
  if (value.includes("session") || value.includes("accesstoken") || value.includes("http 401")) return "AUTH_INVALID";
  if (value.includes("lock")) return "LOCK_UNAVAILABLE";
  if (value.includes("inventory digest") || value.includes("do not match the inventory")) return "STALE_PROPOSAL";
  if (value.includes("undecided")) return "PROPOSAL_UNDECIDED";
  if (value.includes("manual-move")) return "MANUAL_MOVE_REQUIRED";
  if (value.includes("http 429")) return "RATE_LIMITED";
  return "WORKFLOW_FAILED";
}

export function createSafeDiagnostic(stage, error, workspace, runId = null) {
  const message = safeText(error?.message || error, workspace);
  return {
    stage,
    code: errorCode(message, error?.kind),
    runId,
    occurredAt: new Date().toISOString(),
    message,
    explain: explainError(message, error?.diagnostic, error?.kind),
  };
}

export function runId() {
  const stamp = new Date().toISOString().replace(/[-:]/g, "").replace(/\.\d{3}Z$/, "Z");
  const device = hostname().replace(/[^A-Za-z0-9._-]/g, "-").slice(0, 40) || "device";
  return `${stamp}-${device}-${randomUUID().slice(0, 6)}`;
}
