import folder from "../connectors/folder.js";
import freshdesk from "../connectors/freshdesk.js";
import mcp from "../connectors/mcp.js";
import slack from "../connectors/slack.js";
import webSearch from "../connectors/web-search.js";
import webhook from "../connectors/webhook.js";
import claudeCode from "../providers/claude-code.js";
import openai from "../providers/openai.js";
import typesafe from "../providers/typesafe.js";
import type { ModuleDef } from "../sdk/index.js";
import documentBuilder from "../workers/document-builder.js";
import fileOutlet from "../workers/file-outlet.js";
import genericTriage from "../workers/generic-triage.js";
import replyBuilder from "../workers/reply-builder.js";
import replyOutlet from "../workers/reply-outlet.js";
import ticketMonitor from "../workers/ticket-monitor.js";

/** Modules that ship with the app. Saved configs refer to these names, so they don't change. */
export const BUILTINS: ModuleDef[] = [claudeCode, openai, typesafe, folder, mcp, webSearch, webhook, freshdesk, slack, genericTriage, documentBuilder, fileOutlet, replyBuilder, replyOutlet, ticketMonitor];
