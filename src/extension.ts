import * as vscode from 'vscode';
import * as path from 'path';

/**
 * Matches common TS/JS diagnostics like:
 *  - Cannot find module './utils/api'
 *  - Cannot find module "./utils/api"
 *  - Cannot find file './utils/api'
 */
const DIAG_PATTERNS = [
  /Cannot find module '([^']+)'/i,
  /Cannot find module "([^"]+)"/i,
  /Cannot find file '([^']+)'/i,
];

class CreateMissingFileAction extends vscode.CodeAction {
  constructor(
    title: string,
    commandArgs: { targetUri: vscode.Uri; choices?: { label: string; uri: vscode.Uri }[] },
  ) {
    super(title, vscode.CodeActionKind.QuickFix);
    this.command = {
      command: 'quickCreateMissingFile.create',
      title,
      arguments: [commandArgs],
    };
  }
}

export function activate(context: vscode.ExtensionContext) {
  const provider: vscode.CodeActionProvider = {
    provideCodeActions(document, _range, ctx) {
      const actions: vscode.CodeAction[] = [];

      // Only consider relevant diagnostics
      const diagnostics = ctx.diagnostics.filter(d =>
        DIAG_PATTERNS.some(p => p.test(d.message))
      );
      if (diagnostics.length === 0) return;

      // Read settings
      const config = vscode.workspace.getConfiguration('quickCreateMissingFile');
      const defaultExtensions: string[] =
        config.get('defaultExtensions') ?? ['.ts', '.tsx', '.js', '.jsx'];
      const createIndexForDirs: boolean =
        config.get('createIndexForDirs') ?? true;
      const indexBasename: string =
        config.get('indexBasename') ?? 'index';

      for (const diag of diagnostics) {
        const match = DIAG_PATTERNS
          .map(p => diag.message.match(p))
          .find(Boolean) as RegExpMatchArray | undefined;
        if (!match) continue;

        const importText = match[1];
        // Safety: only support relative paths for now
        if (!importText.startsWith('./') && !importText.startsWith('../')) continue;

        const currentDir = path.dirname(document.uri.fsPath);
        const hasExt = !!path.extname(importText);
        const baseFs = path.resolve(currentDir, importText);

        const candidates: { label: string; uri: vscode.Uri }[] = [];

        if (hasExt) {
          // Import includes extension → propose that exact file
          candidates.push({
            label: toWorkspaceRelative(baseFs),
            uri: vscode.Uri.file(baseFs),
          });
        } else {
          // Try default extensions as files
          for (const ext of defaultExtensions) {
            candidates.push({
              label: toWorkspaceRelative(baseFs + ext),
              uri: vscode.Uri.file(baseFs + ext),
            });
          }
          // Optionally treat it as a directory import → index file
          if (createIndexForDirs) {
            const idx = path.join(baseFs, `${indexBasename}${defaultExtensions[0] ?? '.ts'}`);
            candidates.push({
              label: toWorkspaceRelative(idx),
              uri: vscode.Uri.file(idx),
            });
          }
        }

        if (candidates.length === 0) continue;

        if (candidates.length === 1) {
          actions.push(
            new CreateMissingFileAction(
              `Create ${candidates[0].label}`,
              { targetUri: candidates[0].uri }
            )
          );
        } else {
          actions.push(
            new CreateMissingFileAction(
              `Create file for "${importText}"…`,
              { targetUri: vscode.Uri.parse('quickCreate:prompt'), choices: candidates }
            )
          );
        }

        // Attach to this diagnostic so it shows as a Quick Fix for that error
        actions.forEach(a => (a.diagnostics = [diag]));
      }

      return actions;
    },
  };

  // Register provider (declare QuickFix kind in options)
  context.subscriptions.push(
    vscode.languages.registerCodeActionsProvider(
      [
        { language: 'typescript', scheme: 'file' },
        { language: 'typescriptreact', scheme: 'file' },
        { language: 'javascript', scheme: 'file' },
        { language: 'javascriptreact', scheme: 'file' },
      ],
      provider,
      { providedCodeActionKinds: [vscode.CodeActionKind.QuickFix] }
    )
  );

  // Command that actually creates the file
  context.subscriptions.push(
    vscode.commands.registerCommand('quickCreateMissingFile.create', async (args?: any) => {
      try {
        // If multiple candidates were offered, prompt the user
        if (args?.targetUri?.scheme === 'quickCreate' && args?.choices?.length) {
          const picked = await vscode.window.showQuickPick(
            args.choices.map((c: any) => c.label),
            { placeHolder: 'Select a file to create' }
          );
          if (!picked) return;
          const chosen = args.choices.find((c: any) => c.label === picked)!;
          await createFileAndOpen(chosen.uri);
          return;
        }

        // Single target case
        const targetUri: vscode.Uri | undefined = args?.targetUri;
        if (!targetUri) return;

        await createFileAndOpen(targetUri);
      } catch (err: any) {
        vscode.window.showErrorMessage(`Create file failed: ${err?.message ?? String(err)}`);
      }
    })
  );
}

export function deactivate() {}

/* ---------------- helpers ---------------- */

function toWorkspaceRelative(absPath: string): string {
  const ws = vscode.workspace.workspaceFolders?.[0];
  if (!ws) return absPath;
  const rel = path.relative(ws.uri.fsPath, absPath);
  return rel.startsWith('..') ? absPath : rel;
}

async function createFileAndOpen(targetUri: vscode.Uri) {
  // Ensure parent directory exists
  const dir = vscode.Uri.file(path.dirname(targetUri.fsPath));
  await vscode.workspace.fs.createDirectory(dir);

  // Create empty file if it doesn't exist
  try {
    await vscode.workspace.fs.stat(targetUri);
    // If it exists, just open it
  } catch {
    await vscode.workspace.fs.writeFile(targetUri, new Uint8Array());
  }

  const doc = await vscode.workspace.openTextDocument(targetUri);
  await vscode.window.showTextDocument(doc);
}
