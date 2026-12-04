// JSON 파일 읽기·쓰기의 단일 구현. 모든 파일 쓰기는 임시 파일에 쓴 뒤 이름을 바꿔 원자적으로 반영한다.
import { randomUUID } from "node:crypto";
import { existsSync, mkdirSync, readFileSync, renameSync, unlinkSync, writeFileSync } from "node:fs";
import { dirname } from "node:path";

import { assert } from "./assert.js";
import { localizedError } from "./i18n.js";

const WINDOWS_RENAME_DELAYS = [10, 20, 40];
const renameWait = new Int32Array(new SharedArrayBuffer(4));

// label: 화면에 나올 수 있는 파일은 message("file.*") 번역 키를, 개발용 CLI는 영어 문자열을 넘긴다.
export function readJson(path, label = "JSON") {
  try { return JSON.parse(readFileSync(path, "utf8")); }
  catch {
    if (label?.key) throw localizedError({ key: "error.fileUnreadable", values: { label, path } });
    throw new Error(`Could not read ${label}: ${path}`);
  }
}

// 임시 파일에 쓴 뒤 이름을 바꿔 원자적으로 반영한다(도중에 죽어도 반쯤 쓴 파일이 남지 않는다).
// exclusive: 이미 있는 파일을 덮어쓰지 않는다(실행 산출물처럼 한 번만 써야 하는 파일).
export function writeFileAtomic(path, contents, { exclusive = false, flush = false } = {}) {
  if (exclusive) assert(!existsSync(path), `Output already exists: ${path}`);
  mkdirSync(dirname(path), { recursive: true, mode: 0o700 });
  const partial = `${path}.partial-${randomUUID()}`;
  try {
    writeFileSync(partial, contents, { encoding: "utf8", mode: 0o600, flag: "wx", flush });
    for (let attempt = 0; ; attempt++) {
      if (exclusive) assert(!existsSync(path), `Output already exists: ${path}`);
      try {
        renameSync(partial, path);
        break;
      } catch (error) {
        const delay = WINDOWS_RENAME_DELAYS[attempt];
        if (process.platform !== "win32" || error.code !== "EPERM" || delay === undefined) throw error;
        // 같은 임시 파일의 이름 변경만 재시도한다. 원격 변경은 반복하지 않는다.
        Atomics.wait(renameWait, 0, 0, delay);
      }
    }
  } catch (error) {
    try { unlinkSync(partial); } catch {}
    throw error;
  }
}

export { writeFileAtomic as writeTextAtomic };

export function writeJsonAtomic(path, value, options) {
  writeFileAtomic(path, JSON.stringify(value, null, 2), options);
}
