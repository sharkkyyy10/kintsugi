// Thin client: runs the bundled language server inside VS Code's own Node runtime.
const path = require("node:path");
const vscode = require("vscode");
const { LanguageClient, TransportKind } = require("vscode-languageclient/node");

let client = null;

function serverOptions(context) {
  const module = context.asAbsolutePath(path.join("server", "bin", "kintsugi.mjs"));
  const run = { module, args: ["lsp"], transport: TransportKind.stdio };
  return { run, debug: run };
}

async function start(context) {
  if (!vscode.workspace.getConfiguration("kintsugi").get("enable", true)) return;
  client = new LanguageClient("kintsugi", "Kintsugi", serverOptions(context), {
    documentSelector: [{ scheme: "file" }],
    synchronize: { fileEvents: vscode.workspace.createFileSystemWatcher("**/*") },
  });
  await client.start();
}

async function activate(context) {
  context.subscriptions.push(vscode.commands.registerCommand("kintsugi.restart", async () => {
    if (client) await client.stop();
    client = null;
    await start(context);
  }));
  await start(context);
}

async function deactivate() {
  if (client) await client.stop();
}

module.exports = { activate, deactivate, serverOptions };
