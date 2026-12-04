import folder from "../connectors/folder.js";
import github from "../connectors/github.js";
import mcp from "../connectors/mcp.js";
import webSearch from "../connectors/web-search.js";
import webhook from "../connectors/webhook.js";
import claudeCode from "../providers/claude-code.js";
import type { ModuleDef } from "../sdk/index.js";
import codeBuilder from "../workers/code-builder.js";
import documentBuilder from "../workers/document-builder.js";
import fileOutlet from "../workers/file-outlet.js";
import genericTriage from "../workers/generic-triage.js";
import githubTriage from "../workers/github-triage.js";
import prMonitor from "../workers/pr-monitor.js";
import prOutlet from "../workers/pr-outlet.js";

/** Modules that ship with the app. Saved configs refer to these names, so they don't change. */
export const BUILTINS: ModuleDef[] = [claudeCode, folder, github, mcp, webSearch, webhook, genericTriage, documentBuilder, fileOutlet, githubTriage, codeBuilder, prOutlet, prMonitor];
