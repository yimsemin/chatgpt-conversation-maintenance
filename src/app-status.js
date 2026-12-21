// 지금 돌고 있는 앱 프로세스가 무엇인지 사용자가 알 수 있게 하는 정보: 프로세스 번호, 시작 시각, 시작 뒤 코드 변경 여부.
// 서버(/health)와 화면(세션)이 같은 값을 쓴다. 파일을 읽기만 한다.
import { readdirSync, statSync } from "node:fs";
import { extname, join } from "node:path";
import { APP_VERSION } from "./app-version.js";
import { availableUpdate } from "./update-check.js";

// 이 모듈을 처음 불러온 시각 = 앱 프로세스가 시작된 시각.
const STARTED_AT = Date.now();

// 데이터 폴더 위치와 관계없이 앱 코드와 화면 파일만 확인한다.
function latestSourceChange(rootDir) {
  let latest = 0;
  const check = (path) => {
    try { latest = Math.max(latest, statSync(path).mtimeMs); } catch {}
  };
  check(join(rootDir, "package.json"));
  for (const [folder, extensions] of [
    ["src", [".js"]],
    ["public", [".html"]],
    ["public/assets", [".js", ".css", ".woff2"]],
  ]) {
    const dir = join(rootDir, folder);
    let entries = [];
    try { entries = readdirSync(dir, { withFileTypes: true }); } catch { continue; }
    for (const entry of entries) {
      if (entry.isFile() && extensions.includes(extname(entry.name))) check(join(dir, entry.name));
    }
  }
  return latest;
}

export function appStatus(rootDir, { now = Date.now() } = {}) {
  return {
    pid: process.pid,
    startedAt: new Date(STARTED_AT).toISOString(),
    uptimeSeconds: Math.max(0, Math.floor((now - STARTED_AT) / 1000)),
    version: APP_VERSION,
    codeChanged: latestSourceChange(rootDir) > STARTED_AT,
    newVersion: availableUpdate()?.version ?? null,
  };
}
