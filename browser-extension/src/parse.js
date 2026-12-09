// Finding tool calls in an AI reply, and formatting results to send back.
// Pure functions: shared by the page panel and the popup, and unit-tested in Node.
(() => {
  const T = (globalThis.Tether = globalThis.Tether || {});

  const DEFAULT_TOOLS = [
    'read_file', 'write_file', 'edit_file', 'list_files', 'find_files', 'search',
    'run_command', 'open_file', 'get_diagnostics', 'get_editor_state',
  ];

  function hash(str) {
    let h = 0x811c9dc5;
    for (let i = 0; i < str.length; i++) {
      h ^= str.charCodeAt(i);
      h = Math.imul(h, 0x01000193);
    }
    return (h >>> 0).toString(16);
  }

  // Index of the brace closing the object that opens at `start`, or -1.
  function closingBrace(text, start) {
    let depth = 0;
    let inString = false;
    let escaped = false;
    for (let i = start; i < text.length; i++) {
      const c = text[i];
      if (inString) {
        if (escaped) escaped = false;
        else if (c === '\\') escaped = true;
        else if (c === '"') inString = false;
      } else if (c === '"') inString = true;
      else if (c === '{') depth++;
      else if (c === '}' && --depth === 0) return i;
    }
    return -1;
  }

  // Top-level {...} spans in free text, ignoring braces inside JSON strings.
  function scanObjects(text) {
    const found = [];
    let i = text.indexOf('{');
    while (i !== -1) {
      const end = closingBrace(text, i);
      if (end === -1) {
        i = text.indexOf('{', i + 1);
        continue;
      }
      found.push(text.slice(i, end + 1));
      i = text.indexOf('{', end + 1);
    }
    return found;
  }

  // Models often put real newlines or tabs inside long JSON strings; escape them.
  function repairJson(raw) {
    let out = '';
    let inString = false;
    let escaped = false;
    for (const c of raw) {
      if (!inString) {
        if (c === '"') inString = true;
        out += c;
        continue;
      }
      if (escaped) escaped = false;
      else if (c === '\\') escaped = true;
      else if (c === '"') inString = false;
      else if (c === '\n') { out += '\\n'; continue; }
      else if (c === '\r') { out += '\\r'; continue; }
      else if (c === '\t') { out += '\\t'; continue; }
      out += c;
    }
    return out;
  }

  function parseObject(raw) {
    try {
      return JSON.parse(raw);
    } catch (first) {
      try {
        return JSON.parse(repairJson(raw));
      } catch {
        throw first;
      }
    }
  }

  // Accept the documented shape plus common variants models drift into.
  function toCall(obj, known) {
    if (!obj || typeof obj !== 'object' || Array.isArray(obj)) return null;
    const name = obj.name ?? obj.tool ?? obj.tool_name ?? obj.function;
    if (typeof name !== 'string' || !known.has(name)) return null;
    let args = obj.arguments ?? obj.args ?? obj.parameters ?? obj.input ?? obj.params ?? {};
    if (typeof args === 'string') {
      try {
        args = JSON.parse(args);
      } catch {
        return { name, error: `The arguments of your ${name} call were a string that is not valid JSON.` };
      }
    }
    if (!args || typeof args !== 'object' || Array.isArray(args)) {
      return { name, error: `The arguments of your ${name} call must be a JSON object.` };
    }
    return { name, arguments: args };
  }

  // `texts`: code-block contents (or a whole reply). Returns calls in order:
  // {name, arguments, raw} or {name, raw, error} for a call that isn't valid JSON.
  function extractCalls(texts, known) {
    const names = known instanceof Set && known.size ? known : new Set(DEFAULT_TOOLS);
    const calls = [];
    for (const text of texts) {
      for (const raw of scanObjects(text)) {
        let obj;
        try {
          obj = parseObject(raw);
        } catch (e) {
          const m = raw.match(/"(?:name|tool)"\s*:\s*"([A-Za-z_]+)"/);
          if (m && names.has(m[1])) {
            calls.push({
              name: m[1],
              raw,
              error: `Your ${m[1]} call was not valid JSON (${e.message}). Send it again as valid JSON: escape newlines as \\n and double quotes as \\".`,
            });
          }
          continue;
        }
        const call = toCall(obj, names);
        if (call) calls.push({ ...call, raw });
      }
    }
    return calls;
  }

  function label(name, args) {
    const a = args || {};
    const v = String(a.command ?? a.path ?? a.pattern ?? '').split('\n')[0];
    return v.length > 80 ? `${v.slice(0, 79)}…` : v;
  }

  function fenceFor(text) {
    let longest = 0;
    for (const m of text.matchAll(/`+/g)) longest = Math.max(longest, m[0].length);
    return '`'.repeat(Math.max(3, longest + 1));
  }

  // Share `total` characters between results: small ones keep everything,
  // big ones split what is left.
  function budgets(sizes, total) {
    const out = sizes.map(() => 0);
    let left = total;
    let open = sizes.map((_, i) => i);
    while (open.length && left > 0) {
      const share = Math.floor(left / open.length);
      const still = [];
      for (const i of open) {
        const need = sizes[i] - out[i];
        if (need <= share) {
          out[i] += need;
          left -= need;
        } else still.push(i);
      }
      if (still.length === open.length) {
        for (const i of still) out[i] += share;
        break;
      }
      open = still;
    }
    return out;
  }

  // results: [{name, arguments, ok, text}]
  function formatResults(results, maxChars = 30000) {
    const n = results.length;
    const head = `[tether] ${n} tool result${n === 1 ? '' : 's'}`;
    const tail = 'Continue: make more tool calls if needed, or reply with a short summary when the task is done.';
    const room = Math.max(400 * n, maxChars - head.length - tail.length - 160 * n);
    const texts = results.map((r) => r.text || '(no output)');
    const sizes = budgets(texts.map((t) => t.length), room);
    const parts = results.map((r, i) => {
      let body = texts[i];
      if (body.length > sizes[i]) {
        body = `${body.slice(0, sizes[i])}\n… [${body.length - sizes[i]} characters cut to fit the chat box]`;
      }
      const fence = fenceFor(body);
      const what = label(r.name, r.arguments);
      return `### ${i + 1}. ${r.name}${what ? ` ${what}` : ''} → ${r.ok ? 'ok' : 'ERROR'}\n${fence}\n${body}\n${fence}`;
    });
    return [head, ...parts, tail].join('\n\n');
  }

  T.parse = { DEFAULT_TOOLS, hash, scanObjects, repairJson, extractCalls, label, fenceFor, budgets, formatResults };
  if (typeof module !== 'undefined') module.exports = T.parse;
})();
