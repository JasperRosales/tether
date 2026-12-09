// Requests from the tether server: approvals (with a diff for file changes),
// opening files, diagnostics and editor state.
const path = require('path');
const vscode = require('vscode');

const SCHEME = 'tether-proposed';
const SEVERITY = ['error', 'warning', 'info', 'hint'];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

class Handlers {
  constructor({ log, onPending }) {
    this.log = log;
    this.onPending = onPending;
    this.docs = new Map();
    this.pending = new Map();
    this.seq = 0;
    this.provider = vscode.workspace.registerTextDocumentContentProvider(SCHEME, {
      provideTextDocumentContent: (uri) => this.docs.get(uri.path) ?? '',
    });
  }

  dispose() {
    for (const p of this.pending.values()) p.resolve({ decision: 'deny', reason: 'VS Code window closed' });
    this.provider.dispose();
  }

  handle(method, params) {
    switch (method) {
      case 'approve':
        return this.approve(params);
      case 'openFile':
        return this.openFile(params);
      case 'diagnostics':
        return this.diagnostics(params);
      case 'editorState':
        return this.editorState();
      default:
        throw new Error(`unknown request ${method}`);
    }
  }

  // ---- approvals ---------------------------------------------------------

  async approve(p) {
    const id = ++this.seq;
    const name = p.path ? path.basename(p.path) : 'command';
    let right = null;
    if (p.after != null) {
      const left = vscode.Uri.from({ scheme: SCHEME, path: `/${id}/before/${name}` });
      right = vscode.Uri.from({ scheme: SCHEME, path: `/${id}/proposed/${name}` });
      this.docs.set(left.path, p.before ?? '');
      this.docs.set(right.path, p.after);
      await vscode.commands.executeCommand('vscode.diff', left, right, `${p.title} · proposed by AI`, { preview: true });
    }
    this.log(`approval needed: ${p.title}`);
    const answer = await new Promise((resolve) => {
      this.pending.set(id, { resolve, right, title: p.command ? `Run ${p.command}` : p.title });
      this.updateContext();
      const always = `Always allow ${p.tool}`;
      const where = p.cwd && p.cwd !== '.' ? ` (in ${p.cwd})` : '';
      const text = p.command ? `AI wants to run: ${p.command}${where}` : `AI wants to ${p.title.toLowerCase()}`;
      const show = p.command ? vscode.window.showWarningMessage : vscode.window.showInformationMessage;
      show(text, 'Allow', always, 'Deny').then((pick) => {
        if (pick === 'Allow') resolve({ decision: 'allow' });
        else if (pick === always) resolve({ decision: 'always' });
        else resolve({ decision: 'deny', ask: pick === 'Deny' });
      });
    });
    this.pending.delete(id);
    this.updateContext();
    await this.closeDiff(right);
    this.docs.delete(`/${id}/before/${name}`);
    this.docs.delete(`/${id}/proposed/${name}`);
    if (answer.decision === 'deny' && answer.ask) {
      answer.reason = await vscode.window.showInputBox({
        title: 'Tell the AI why (optional)',
        prompt: 'Sent back to the chat with the refusal, e.g. “use the existing helper in utils.ts”.',
      });
    }
    this.log(`${answer.decision}: ${p.title}`);
    return { decision: answer.decision, reason: answer.reason || '' };
  }

  // From the ✓ / ✕ buttons on the diff editor, the sidebar, or the command palette.
  settle(decision) {
    const active = vscode.window.activeTextEditor?.document.uri.toString();
    const entries = [...this.pending.values()];
    const target = entries.find((p) => p.right && p.right.toString() === active) || entries[entries.length - 1];
    if (!target) return;
    target.resolve(decision === 'allow' ? { decision: 'allow' } : { decision: 'deny', ask: true });
    // Answered here, not in the pop-up: tuck that pop-up away (it stays in the notification list).
    vscode.commands.executeCommand('notifications.hideToasts');
  }

  updateContext() {
    const on = this.pending.size > 0;
    vscode.commands.executeCommand('setContext', 'tether.approvalPending', on);
    this.onPending(on, [...this.pending.values()].map((p) => p.title));
  }

  async closeDiff(right) {
    if (!right) return;
    const tabs = vscode.window.tabGroups.all
      .flatMap((g) => g.tabs)
      .filter((t) => t.input instanceof vscode.TabInputTextDiff && t.input.modified.toString() === right.toString());
    if (tabs.length) await vscode.window.tabGroups.close(tabs);
  }

  // ---- editor tools --------------------------------------------------------

  async openFile(p) {
    const doc = await vscode.workspace.openTextDocument(vscode.Uri.file(p.path));
    const editor = await vscode.window.showTextDocument(doc, { preview: false });
    if (p.line) {
      const line = Math.max(0, Math.min(doc.lineCount - 1, p.line - 1));
      const pos = new vscode.Position(line, 0);
      editor.selection = new vscode.Selection(pos, pos);
      editor.revealRange(new vscode.Range(pos, pos), vscode.TextEditorRevealType.InCenter);
    }
    return { opened: true };
  }

  async diagnostics(p) {
    let entries;
    if (p.path) {
      const uri = vscode.Uri.file(p.path);
      let list = vscode.languages.getDiagnostics(uri);
      if (!list.length) {
        // Language servers only check files they know about: open it and wait a moment.
        await vscode.workspace.openTextDocument(uri);
        await sleep(2500);
        list = vscode.languages.getDiagnostics(uri);
      }
      entries = [[uri, list]];
    } else {
      entries = vscode.languages.getDiagnostics();
    }
    const out = [];
    for (const [uri, list] of entries) {
      if (uri.scheme !== 'file') continue;
      for (const d of list) {
        if (d.severity === vscode.DiagnosticSeverity.Hint) continue;
        out.push({
          path: uri.fsPath,
          line: d.range.start.line + 1,
          col: d.range.start.character + 1,
          severity: SEVERITY[d.severity] || 'info',
          message: d.message,
          source: d.source || '',
        });
      }
    }
    out.sort((a, b) => SEVERITY.indexOf(a.severity) - SEVERITY.indexOf(b.severity));
    return out.slice(0, 300);
  }

  editorState() {
    const ed = vscode.window.activeTextEditor;
    const file = (uri) => (uri && uri.scheme === 'file' ? uri.fsPath : null);
    const tabs = new Set();
    for (const t of vscode.window.tabGroups.all.flatMap((g) => g.tabs)) {
      const f = file(t.input?.uri ?? t.input?.modified);
      if (f) tabs.add(f);
    }
    const onFile = ed && ed.document.uri.scheme === 'file';
    return {
      active: onFile
        ? {
            path: ed.document.uri.fsPath,
            line: ed.selection.active.line + 1,
            col: ed.selection.active.character + 1,
            dirty: ed.document.isDirty,
          }
        : null,
      selection:
        onFile && !ed.selection.isEmpty
          ? {
              startLine: ed.selection.start.line + 1,
              endLine: ed.selection.end.line + 1,
              text: ed.document.getText(ed.selection).slice(0, 8000),
            }
          : null,
      tabs: [...tabs],
      dirty: vscode.workspace.textDocuments.filter((d) => d.isDirty && d.uri.scheme === 'file').map((d) => d.uri.fsPath),
    };
  }
}

module.exports = { Handlers };
