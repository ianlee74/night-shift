import discord from "../connectors/discord.js";
import email from "../connectors/email.js";
import folder from "../connectors/folder.js";
import freshdesk from "../connectors/freshdesk.js";
import github from "../connectors/github.js";
import mcp from "../connectors/mcp.js";
import script from "../connectors/script.js";
import slack from "../connectors/slack.js";
import webSearch from "../connectors/web-search.js";
import webhook from "../connectors/webhook.js";
import anthropic from "../providers/anthropic.js";
import claudeCode from "../providers/claude-code.js";
import openai from "../providers/openai.js";
import typesafe from "../providers/typesafe.js";
import type { ModuleDef } from "../sdk/index.js";
import codeBuilder from "../workers/code-builder.js";
import documentBuilder from "../workers/document-builder.js";
import fileOutlet from "../workers/file-outlet.js";
import genericTriage from "../workers/generic-triage.js";
import githubTriage from "../workers/github-triage.js";
import prMonitor from "../workers/pr-monitor.js";
import prOutlet from "../workers/pr-outlet.js";
import replyBuilder from "../workers/reply-builder.js";
import replyOutlet from "../workers/reply-outlet.js";
import ticketMonitor from "../workers/ticket-monitor.js";

/** Modules that ship with the app. Saved configs refer to these names, so they don't change. */
export const BUILTINS: ModuleDef[] = [
  claudeCode, anthropic, openai, typesafe,
  folder, github, mcp, webSearch, webhook, discord, email, freshdesk, slack, script,
  genericTriage, documentBuilder, fileOutlet,
  githubTriage, codeBuilder, prOutlet, prMonitor,
  replyBuilder, replyOutlet, ticketMonitor,
];
