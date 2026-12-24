import azureDevOps from "../connectors/azure-devops.js";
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
import codex from "../providers/codex.js";
import gemini from "../providers/gemini.js";
import openai from "../providers/openai.js";
import typesafe from "../providers/typesafe.js";
import type { ModuleDef } from "../sdk/index.js";

/** Modules that ship with the app. Saved configs refer to these names, so they don't change. */
export const BUILTINS: ModuleDef[] = [
  claudeCode, codex, anthropic, openai, gemini, typesafe,
  folder, github, azureDevOps, mcp, webSearch, webhook, discord, email, freshdesk, slack, script,
];
