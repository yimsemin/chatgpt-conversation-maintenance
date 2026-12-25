// 삭제후보 목록: 삭제후보를 곧바로 지우지 않고 삭제후보 프로젝트에 모아 두고 사용자가 ChatGPT에서
// 직접 확인한 뒤 남길 것과 지울 것을 정한다. 어떤 대화가 왜 보관됐는지는 data/trash.json 에 남는다.
import { readFileSync } from "node:fs";
import { join } from "node:path";

import { writeJsonAtomic } from "./fs-json.js";
import { message, localizedError } from "./i18n.js";

const FILE = "trash.json";

function pathOf(dataDir) { return join(dataDir, FILE); }

export function readTrash(dataDir) {
  try {
    const data = JSON.parse(readFileSync(pathOf(dataDir), "utf8"));
    if (data?.version === 1 && Array.isArray(data.items)) return data;
  } catch {}
  return { version: 1, project: null, items: [] };
}

const write = (dataDir, value) => writeJsonAtomic(pathOf(dataDir), value);

// 삭제후보가 실제로 들어 있는 프로젝트. Work 대화는 따로 모으므로 항목마다 다를 수 있고, 항목에 기록이 없으면 기본 프로젝트다.
export const trashProjectOf = (trash, item) => item.project || trash.project;

export function trashProjects(trash) {
  return [...new Set(trash.items.map((item) => trashProjectOf(trash, item)))];
}

export function assertTrashProject(current, project) {
  if (current.items.length && current.project !== project) {
    throw localizedError(message("error.trashProjectConflict", { project: current.project }));
  }
}

// items: [{conversationId, title, project, fromProject, reason, intendedTarget, backupFile, backupSha256}]
export function addTrashed(dataDir, { project, items, now = () => new Date() }) {
  const current = readTrash(dataDir);
  if (items.length === 0) return current;
  assertTrashProject(current, project);
  const byId = new Map(current.items.map((item) => [item.conversationId, item]));
  for (const item of items) {
    byId.set(item.conversationId, { ...byId.get(item.conversationId), ...item, trashedAt: now().toISOString() });
  }
  const next = { version: 1, project, items: [...byId.values()] };
  write(dataDir, next);
  return next;
}

// 삭제후보 프로젝트의 지금 대화(id -> {title, project})에 목록을 맞춘다: 없어진 대화는 빼고, 바뀐 제목과 삭제후보 프로젝트 사이의 이동은 따라간다.
// checkedIds 를 주면 그 대화만 맞추고 나머지는 그대로 둔다.
export function refreshTrashed(dataDir, present, checkedIds = null) {
  const current = readTrash(dataDir);
  const checked = (item) => !checkedIds || checkedIds.has(item.conversationId);
  if (!current.items.some(checked)) return current;
  const items = current.items.filter((item) => !checked(item) || present.has(item.conversationId))
    .map((item) => {
      if (!checked(item)) return item;
      const { title, project } = present.get(item.conversationId);
      return { ...item, title: title || item.title, project };
    });
  const next = { ...current, items };
  write(dataDir, next);
  return next;
}
