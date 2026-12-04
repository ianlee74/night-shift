import folder from "../connectors/folder.js";
import claudeCode from "../providers/claude-code.js";
import type { ModuleDef } from "../sdk/index.js";
import documentBuilder from "../workers/document-builder.js";
import fileOutlet from "../workers/file-outlet.js";
import genericTriage from "../workers/generic-triage.js";

/** Modules that ship with the app. Saved configs refer to these names, so they don't change. */
export const BUILTINS: ModuleDef[] = [claudeCode, folder, genericTriage, documentBuilder, fileOutlet];
