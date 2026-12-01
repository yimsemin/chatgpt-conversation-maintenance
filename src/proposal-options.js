import { existsSync } from "node:fs";
import { assert } from "./assert.js";
import { readJson } from "./fs-json.js";
import { message, translator } from "./i18n.js";
import { runFiles } from "./run-files.js";

export const DEFAULT_PROPOSAL_OPTIONS = Object.freeze({
  titlesOnly: false,
  existingProjectsOnly: true,
  noTrashSuggestions: false,
});

export function validateProposalOptions(value) {
  const keys = Object.keys(DEFAULT_PROPOSAL_OPTIONS);
  assert(value && keys.every((key) => typeof value[key] === "boolean"), message("error.proposalOptionsInvalid"));
  return Object.fromEntries(keys.map((key) => [key, value[key]]));
}

export function readProposalOptions(runDir) {
  const path = runFiles(runDir).proposalOptions;
  return existsSync(path) ? validateProposalOptions(readJson(path, message("file.proposalOptions"))) : null;
}

export function proposalOptionInstructions(options, locale) {
  if (!options) return [];
  const t = translator(locale);
  if (options.titlesOnly) return [t("prompt.optionTitlesOnly")];
  return [
    ...(options.existingProjectsOnly ? [t("prompt.optionExistingProjectsOnly")] : []),
    ...(options.noTrashSuggestions ? [t("prompt.optionNoTrashSuggestions")] : []),
  ];
}
