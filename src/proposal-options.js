import { existsSync } from "node:fs";
import { assert } from "./assert.js";
import { readJson } from "./fs-json.js";
import { message, translator } from "./i18n.js";
import { runFiles } from "./run-files.js";

export const DEFAULT_PROPOSAL_OPTIONS = Object.freeze({
  titlesOnly: false,
  existingProjectsOnly: true,
  noTrashSuggestions: false,
  minimalReply: true,
});

export function validateProposalOptions(value) {
  const keys = Object.keys(DEFAULT_PROPOSAL_OPTIONS);
  assert(value && keys.every((key) => typeof value[key] === "boolean"), message("error.proposalOptionsInvalid"));
  return Object.fromEntries(keys.map((key) => [key, value[key]]));
}

export function readProposalOptions(runDir) {
  const path = runFiles(runDir).proposalOptions;
  // 옵션이 늘기 전에 저장된 파일에는 새 키가 없으므로 기본값으로 채운다.
  return existsSync(path)
    ? validateProposalOptions({ ...DEFAULT_PROPOSAL_OPTIONS, ...readJson(path, message("file.proposalOptions")) })
    : null;
}

export function proposalOptionInstructions(options, locale) {
  if (!options) return [];
  const t = translator(locale);
  const reply = options.minimalReply ? [t("prompt.optionMinimalReply")] : [];
  if (options.titlesOnly) return [t("prompt.optionTitlesOnly"), ...reply];
  return [
    ...(options.existingProjectsOnly ? [t("prompt.optionExistingProjectsOnly")] : []),
    ...(options.noTrashSuggestions ? [t("prompt.optionNoTrashSuggestions")] : []),
    ...reply,
  ];
}
