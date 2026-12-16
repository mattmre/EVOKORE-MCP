#!/usr/bin/env node
import fs from "node:fs";
import path from "node:path";
import dotenv from "dotenv";
import { resolveEvokoreHome } from "./evokoreHome";
import { ensurePrivate, mkdirPrivateSync } from "./privateStorage";

interface Options {
  action: "serve" | "init" | "help" | "version" | "workitem" | "traits";
  workItemFile?: string;
  traitsFile?: string;
  configDir?: string;
  transport?: "stdio" | "http";
}

export function parseCliOptions(args: string[]): Options {
  const options: Options = { action: "serve" };
  for (let i = 0; i < args.length; i++) {
    const arg = args[i];
    if (arg === "--config-dir") {
      const value = args[++i];
      if (!value || value.startsWith("--") || options.configDir !== undefined) throw new Error("--config-dir requires one directory");
      options.configDir = value;
    } else if (arg === "--traits-json") {
      if (options.action !== "serve") throw new Error("Choose one CLI action");
      const value = args[++i];
      if (!value || value.startsWith("--")) throw new Error("--traits-json requires FILE or -");
      options.action = "traits"; options.traitsFile = value;
    } else if (arg === "--work-item-json") {
      if (options.action !== "serve") throw new Error("Choose one CLI action");
      const value = args[++i];
      if (!value || value.startsWith("--")) throw new Error("--work-item-json requires FILE or -");
      options.action = "workitem"; options.workItemFile = value;
    } else if (arg === "--http" || arg === "--stdio") {
      if (options.transport) throw new Error("Choose one transport: --stdio or --http");
      options.transport = arg === "--http" ? "http" : "stdio";
    } else if (arg === "--init" || arg === "--help" || arg === "-h" || arg === "--version" || arg === "-v") {
      if (options.action !== "serve") throw new Error("Choose one action: --init, --help or --version");
      options.action = arg === "--init" ? "init" : arg === "--help" || arg === "-h" ? "help" : "version";
    } else throw new Error(`Unknown argument: ${arg}`);
  }
  if (options.action === "init" && options.transport) throw new Error("--init creates configuration and does not start a transport");
  if (options.action === "workitem" && options.transport) throw new Error("--work-item-json uses a private stdio connection; omit transport flags");
  if (options.action === "traits" && options.transport) throw new Error("--traits-json uses a private stdio connection; omit transport flags");
  return options;
}

export function initializeUserConfig(configDir: string): void {
  mkdirPrivateSync(configDir);
  mkdirPrivateSync(path.join(configDir, "plugins"));
  const shipped = JSON.parse(fs.readFileSync(path.resolve(__dirname, "../mcp.config.json"), "utf8"));
  const files: Record<string, string> = {
    "mcp.config.json": JSON.stringify({ discovery: shipped.discovery, skillRegistries: [], servers: {} }, null, 2) + "\n",
    "permissions.yml": fs.readFileSync(path.resolve(__dirname, "../permissions.yml"), "utf8"),
    ".env": "# User-owned EVOKORE configuration. Existing environment variables take precedence.\nEVOKORE_ROLE=developer\n",
  };
  for (const [name, contents] of Object.entries(files)) {
    const file = path.join(configDir, name);
    try { fs.writeFileSync(file, contents, { flag: "wx", mode: 0o600 }); }
    catch (error: any) { if (error.code !== "EEXIST") throw error; continue; }
    ensurePrivate(file, { verify: true }); // win32: mode is ignored, so owner-only is a protected DACL, re-read and checked (/grant:r keeps any stray explicit ACE); POSIX: 0o600
  }
}

export function configureUserRuntime(configDir: string): void {
  process.env.EVOKORE_CONFIG_DIR = configDir;
  // Load user settings before importing managers or deciding HTTP mode.
  const envFile = process.env.EVOKORE_ENV_FILE || path.join(configDir, ".env");
  process.env.EVOKORE_ENV_FILE = path.resolve(envFile);
  const loaded = dotenv.config({ path: process.env.EVOKORE_ENV_FILE, quiet: true });
  if (loaded.error && (loaded.error as NodeJS.ErrnoException).code !== "ENOENT") throw new Error("Cannot read the user .env file");
  const defaults: Record<string, string> = {
    EVOKORE_MCP_CONFIG_PATH: path.join(configDir, "mcp.config.json"),
    EVOKORE_PERMISSIONS_FILE: path.join(configDir, "permissions.yml"),
    EVOKORE_PLUGINS_DIR: path.join(configDir, "plugins"),
  };
  for (const [key, value] of Object.entries(defaults)) {
    if (!process.env[key]) process.env[key] = value;
  }
  for (const key of ["EVOKORE_MCP_CONFIG_PATH", "EVOKORE_PERMISSIONS_FILE"]) {
    const file = process.env[key]!;
    let regular = false;
    try { regular = fs.statSync(file).isFile(); } catch { /* Refuse missing user configuration. */ }
    if (!regular) throw new Error(`Missing user configuration ${file}; run evokore-mcp --init first`);
  }
}

export async function main(args = process.argv.slice(2)): Promise<void> {
  const options = parseCliOptions(args);
  if (options.action === "help") {
    console.log("Usage: evokore-mcp [--stdio | --http] [--config-dir DIRECTORY]\n       evokore-mcp --init [--config-dir DIRECTORY]\n       evokore-mcp --traits-json FILE [--config-dir DIRECTORY]\n       evokore-mcp --work-item-json FILE [--config-dir DIRECTORY]\n       evokore-mcp --help | --version\n\nConfiguration defaults to EVOKORE_CONFIG_DIR or <EVOKORE_HOME>/config (~/.evokore/config).\n--init creates private configuration files and preserves existing files.");
    return;
  }
  if (options.action === "version") {
    console.log(require("../package.json").version);
    return;
  }
  const configDir = path.resolve(options.configDir || process.env.EVOKORE_CONFIG_DIR || path.join(resolveEvokoreHome(), "config"));
  if (options.action === "init") {
    initializeUserConfig(configDir);
    console.log(`User configuration ready: ${configDir}`);
    return;
  }
  configureUserRuntime(configDir);
  if (options.action === "workitem" || options.action === "traits") {
    const requestFile = options.action === "traits" ? options.traitsFile : options.workItemFile;
    const fd = requestFile === "-" ? 0 : fs.openSync(path.resolve(requestFile!), "r");
    let bytes = Buffer.alloc(0);
    try {
      const chunk = Buffer.alloc(4096);
      for (;;) {
        const count = fs.readSync(fd, chunk, 0, chunk.length, null);
        if (!count) break;
        bytes = Buffer.concat([bytes, chunk.subarray(0, count)]);
        if (bytes.length > 32768) throw new Error("Work-item request exceeds 32KiB");
      }
    } finally { if (fd !== 0) fs.closeSync(fd); }
    const input = JSON.parse(bytes.toString("utf8"));
    const { Client } = require("@modelcontextprotocol/sdk/client/index.js");
    const { StdioClientTransport } = require("@modelcontextprotocol/sdk/client/stdio.js");
    const client = new Client({ name: "evokore-factory-cli", version: "1" });
    const environment = Object.fromEntries(Object.entries(process.env).filter(([, value]) => typeof value === "string"));
    environment.EVOKORE_HTTP_MODE = "false"; // This owned child is the CLI private stdio wire.
    const transport = new StdioClientTransport({ command: process.execPath, args: [path.join(__dirname, "index.js")],
      env: environment, stderr: "inherit" });
    try {
      await client.connect(transport);
      const response = await client.callTool({ name: options.action === "traits" ? "traits" : "factory_workitem", arguments: input });
      console.log(response.content[0]?.text || JSON.stringify(response));
      if (response.isError) process.exitCode = 1;
    } finally { await client.close(); }
    return;
  }
  const httpMode = options.transport ? options.transport === "http" : process.env.EVOKORE_HTTP_MODE === "true";
  const { startServer } = require("./index");
  await startServer(httpMode);
}

if (require.main === module) {
  main().catch(error => {
    console.error(`[EVOKORE] Startup failed: ${error.message}`);
    process.exit(1);
  });
}
