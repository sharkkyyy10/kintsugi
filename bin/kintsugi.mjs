#!/usr/bin/env node
import { main } from "../node/cli.mjs";

const code = await main(process.argv.slice(2));
if (!["lsp", "mcp"].includes(process.argv[2])) process.exitCode = code;
