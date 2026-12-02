// 표준 제목 형식 "주제 — 작업/결과". 규칙의 정본은 docs/CLASSIFICATION_WORKFLOW.md다.
export function isNormalizedTitle(title) {
  if (typeof title !== "string" || title !== title.trim()) return false;
  const parts = title.split(" — ");
  return parts.length === 2
    && parts.every((part) => part.length > 0 && part === part.trim() && !part.includes("—"));
}

export function isCodexTitle(title) {
  return isNormalizedTitle(title) && !/[\u0000-\u001f\u007f]/.test(title) && [...title].length <= 35;
}
