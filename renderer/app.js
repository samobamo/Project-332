(() => {
  'use strict';

  const api = window.api;
  const defaultData = {};

  const state = {
    filePath: null,
    dirty: false,
    rawMode: false,
    theme: localStorage.getItem('json-editor-theme') || 'light',
    autoFormat: localStorage.getItem('json-editor-auto-format') !== 'false',
    rawText: '',
    foldedLines: new Set(),
    rawWhitespaceOnlyEdit: false,
    cleanContent: JSON.stringify(defaultData),
    paneWidth: Number(localStorage.getItem('json-editor-pane-width')) || 0,
    previewHidden: localStorage.getItem('json-editor-preview-hidden') === 'true',
    tabs: [],
    activeTabId: null,
    nextTabId: 1,
    rawError: null,
    schemaErrorCount: 0,
    schemaSummary: []
  };

  let editor;
  let prettyPrintTimer = null;
  let treeRenderTimer = null;
  let searchTimer = null;
  let rawHistoryTimer = null;
  let rawHistoryOpen = false;
  const elements = {};

  function setStatus(message, details = '') {
    elements.statusMessage.textContent = message;
    elements.statusDetails.textContent = details;
  }

  function activeTab() {
    return state.tabs.find((tab) => tab.id === state.activeTabId);
  }

  function captureActiveTab() {
    const tab = activeTab();
    if (!tab || !editor) return;
    tab.data = structuredClone(editor.getData());
    tab.filePath = state.filePath;
    tab.dirty = state.dirty;
    tab.cleanContent = state.cleanContent;
    tab.rawMode = state.rawMode;
    tab.rawText = state.foldedLines.size ? state.rawText : elements.rawEditor.value;
    tab.foldedLines = [...state.foldedLines];
    tab.rawWhitespaceOnlyEdit = state.rawWhitespaceOnlyEdit;
    tab.history = editor.getHistory();
  }

  function renderTabs() {
    elements.tabs.replaceChildren();
    for (const tab of state.tabs) {
      const button = document.createElement('button');
      button.className = `tab${tab.id === state.activeTabId ? ' active' : ''}`;
      button.type = 'button';
      button.role = 'tab';
      button.ariaSelected = String(tab.id === state.activeTabId);
      button.addEventListener('click', () => activateTab(tab.id));
      const label = document.createElement('span');
      label.className = 'tab-label';
      label.textContent = `${tab.pendingExternal ? '! ' : ''}${tab.dirty ? '* ' : ''}${tab.filePath ? tab.filePath.split(/[\\/]/).pop() : 'Untitled'}`;
      button.appendChild(label);
      const close = document.createElement('span');
      close.className = 'tab-close';
      close.textContent = '×';
      close.title = 'Close tab';
      close.addEventListener('click', (event) => {
        event.stopPropagation();
        closeTab(tab.id);
      });
      button.appendChild(close);
      elements.tabs.appendChild(button);
    }
  }

  function createTab(data = {}, filePath = null, extra = {}) {
    const tab = {
      id: state.nextTabId++,
      data: structuredClone(data),
      filePath,
      dirty: false,
      cleanContent: JSON.stringify(data),
      rawMode: false,
      rawText: JSON.stringify(data, null, 2),
      foldedLines: [],
      rawWhitespaceOnlyEdit: false,
      history: { undo: [], redo: [] },
      schema: null,
      schemaName: null,
      pendingExternal: null,
      ...extra
    };
    state.tabs.push(tab);
    activateTab(tab.id);
  }

  function canReuseBlankTab() {
    return state.tabs.length === 1 &&
      state.activeTabId === state.tabs[0].id &&
      !state.tabs[0].filePath &&
      !state.tabs[0].dirty &&
      JSON.stringify(editor.getData()) === JSON.stringify(defaultData);
  }

  function loadIntoCurrentTab(data, filePath) {
    const tab = activeTab();
    tab.data = structuredClone(data);
    tab.filePath = filePath;
    tab.dirty = false;
    tab.cleanContent = JSON.stringify(data);
    tab.rawMode = false;
    tab.rawText = JSON.stringify(data, null, 2);
    tab.foldedLines = [];
    tab.rawWhitespaceOnlyEdit = false;
    tab.history = { undo: [], redo: [] };
    state.filePath = filePath;
    state.cleanContent = tab.cleanContent;
    state.dirty = false;
    state.rawMode = false;
    state.rawText = tab.rawText;
    state.foldedLines = new Set();
    editor.setData(structuredClone(data));
    syncRawFromTree();
    setRawMode(false);
    renderTabs();
    updateStatus('Opened');
  }

  function activateTab(tabId) {
    if (state.activeTabId === tabId) return;
    captureActiveTab();
    const tab = state.tabs.find((item) => item.id === tabId);
    if (!tab) return;
    state.activeTabId = tab.id;
    state.filePath = tab.filePath;
    state.dirty = tab.dirty;
    state.cleanContent = tab.cleanContent;
    state.rawMode = tab.rawMode;
    state.rawText = tab.rawText;
    state.foldedLines = new Set(tab.foldedLines);
    state.rawWhitespaceOnlyEdit = tab.rawWhitespaceOnlyEdit;
    editor.setData(structuredClone(tab.data));
    editor.setHistory(tab.history);
    elements.rawEditor.value = state.rawText;
    elements.rawEditor.readOnly = state.foldedLines.size > 0;
    elements.rawState.textContent = state.foldedLines.size ? 'folded preview' : state.rawMode ? 'editing' : 'preview';
    updateLineNumbers();
    validateRaw();
    renderTabs();
    updateStatus();
    if (tab.pendingExternal) {
      const status = tab.pendingExternal;
      tab.pendingExternal = null;
      handleExternalChange(tab.filePath, status);
    }
  }

  async function closeTab(tabId) {
    const tab = state.tabs.find((item) => item.id === tabId);
    if (!tab) return;
    if (tab.id === state.activeTabId) captureActiveTab();
    if (tab.dirty) {
      const decision = await api.requestCloseConfirmation(tabDisplayName(tab));
      if (decision === 2) return;
      if (decision === 0) {
        if (tab.id !== state.activeTabId) activateTab(tab.id);
        await doSave();
        if (state.dirty) return;
      }
    }
    const index = state.tabs.findIndex((item) => item.id === tabId);
    state.tabs.splice(index, 1);
    if (state.tabs.length === 0) createTab();
    else if (tabId === state.activeTabId) activateTab(state.tabs[Math.max(0, index - 1)].id);
    else renderTabs();
  }

  function formatPath(path) {
    return path.reduce((text, part) => {
      if (typeof part === 'number') return `${text}[${part}]`;
      return /^[A-Za-z_$][\w$]*$/.test(part) ? `${text}.${part}` : `${text}[${JSON.stringify(part)}]`;
    }, '$');
  }

  function formatBytes(bytes) {
    if (bytes < 1024) return `${bytes} B`;
    if (bytes < 1024 * 1024) return `${(bytes / 1024).toFixed(1)} KB`;
    return `${(bytes / (1024 * 1024)).toFixed(1)} MB`;
  }

  function buildStatusDetails() {
    if (!editor) return '';
    const parts = [];
    if (editor.selectedPath) {
      try {
        const value = editor.selectedPath.length ? editor.getAtPath(editor.selectedPath) : editor.getData();
        if (value !== undefined) parts.push(`${formatPath(editor.selectedPath)} (${editor._typeOf(value)})`);
      } catch {
        // Selected node no longer exists.
      }
    }
    parts.push(formatBytes(new TextEncoder().encode(getEditorContent()).length));
    parts.push(`${editor.countNodes()} nodes`);
    parts.push(state.filePath || 'Untitled');
    return parts.join(' | ');
  }

  function updateStatus(message = state.dirty ? 'Modified' : 'Ready') {
    const filename = state.filePath ? state.filePath.split(/[\\/]/).pop() : 'Untitled';
    const displayName = `${state.dirty ? '* ' : ''}${filename}`;
    elements.documentTitle.textContent = displayName;
    document.title = `${displayName} - JSON Config Editor`;
    if (editor && elements.treeState) {
      const data = editor.getData();
      const type = Array.isArray(data) ? 'Array' : data === null ? 'Null' : typeof data;
      const size = data && typeof data === 'object' ? Object.keys(data).length : '';
      elements.treeState.textContent = `${type}${size === '' ? '' : ` [${size}]`}`;
    }
    setStatus(message, buildStatusDetails());
    updateTreeToggleButton();
    if (elements.undoButton) elements.undoButton.disabled = !editor.canUndo();
    if (elements.redoButton) elements.redoButton.disabled = !editor.canRedo();
  }

  function updateTreeToggleButton() {
    if (!elements.toggleTreeButton || !editor) return;
    const containers = [];
    const collect = (value, path) => {
      if (!value || typeof value !== 'object') return;
      containers.push(path);
      const entries = Array.isArray(value) ? value.entries() : Object.entries(value);
      for (const [key, child] of entries) collect(child, [...path, key]);
    };
    collect(editor.getData(), []);
    const fullyExpanded = containers.length > 1 && containers.every((path) => editor.expanded.has(editor._pathKey(path)));
    elements.toggleTreeButton.textContent = fullyExpanded ? 'Collapse all' : 'Expand all';
    elements.toggleTreeButton.title = fullyExpanded ? 'Collapse all objects and arrays' : 'Expand all objects and arrays';
  }

  function expandTree() {
    editor.expandAll();
    updateTreeToggleButton();
  }

  function collapseTree() {
    editor.collapseAll();
    updateTreeToggleButton();
  }

  function markDirty(syncRaw = true, updateUi = true) {
    if (syncRaw) {
      state.rawMode = false;
      elements.rawState.textContent = 'preview';
      syncRawFromTree();
    }
    state.dirty = getCurrentContent() !== state.cleanContent;
    const tab = activeTab();
    if (tab) tab.dirty = state.dirty;
    if (updateUi) {
      renderTabs();
      updateStatus();
    }
  }

  function getCurrentContent() {
    if (state.rawMode) {
      const source = state.foldedLines.size ? state.rawText : elements.rawEditor.value;
      try {
        return JSON.stringify(JSON.parse(source));
      } catch {
        return source;
      }
    }
    return JSON.stringify(editor.getData());
  }

  function getEditorContent() {
    return state.rawMode ? (state.foldedLines.size ? state.rawText : elements.rawEditor.value) : JSON.stringify(editor.getData(), null, 2);
  }

  function renderValidation() {
    const element = elements.validation;
    element.title = '';
    if (state.rawError) {
      const { line, column, message } = state.rawError;
      const location = line ? ` (line ${line}, column ${column})` : '';
      element.textContent = `Invalid JSON${location}: ${message}`;
      element.className = `validation invalid${line ? ' jumpable' : ''}`;
      if (line) element.title = 'Click to jump to the error';
      return;
    }
    const tab = activeTab();
    let text = 'Valid JSON';
    let className = 'validation valid';
    if (tab?.schema) {
      if (state.schemaErrorCount > 0) {
        text += ` | Schema ${tab.schemaName}: ${state.schemaErrorCount} problem${state.schemaErrorCount === 1 ? '' : 's'}`;
        className = 'validation warning';
        element.title = state.schemaSummary.slice(0, 15).join('\n');
      } else {
        text += ` | Schema ${tab.schemaName}: OK`;
      }
    }
    element.textContent = text;
    element.className = className;
  }

  function computeSchemaErrors(data) {
    const tab = activeTab();
    const byPath = new Map();
    const summary = [];
    let count = 0;
    if (tab?.schema) {
      for (const { path, message } of validateJsonSchema(tab.schema, data)) {
        const key = JSON.stringify(path);
        if (!byPath.has(key)) byPath.set(key, []);
        byPath.get(key).push(message);
        summary.push(`${path.length ? path.join('.') : '(root)'}: ${message}`);
        count += 1;
      }
    }
    state.schemaErrorCount = count;
    state.schemaSummary = summary;
    if (elements.validation) renderValidation();
    return byPath;
  }

  function jumpToRawError() {
    const error = state.rawError;
    if (!error || error.offset === undefined || state.foldedLines.size) return;
    const raw = elements.rawEditor;
    raw.focus();
    raw.setSelectionRange(error.offset, Math.min(error.offset + 1, raw.value.length));
    const lineCount = raw.value.split('\n').length;
    raw.scrollTop = Math.max(0, (error.line - 1) * (raw.scrollHeight / lineCount) - raw.clientHeight / 2);
  }

  async function loadSchema() {
    const result = await api.openSchemaDialog();
    if (!result) return;
    try {
      if (!result.ok) throw new Error(result.error);
      const schema = JSON.parse(result.content);
      if (schema === null || (typeof schema !== 'object' && typeof schema !== 'boolean')) throw new Error('A schema must be an object');
      const tab = activeTab();
      tab.schema = schema;
      tab.schemaName = result.filePath.split(/[\\/]/).pop();
      editor.render();
      updateStatus(`Schema loaded: ${tab.schemaName}`);
    } catch (error) {
      updateStatus(`Could not load schema: ${error.message}`);
    }
  }

  function clearSchema() {
    const tab = activeTab();
    if (!tab.schema) return;
    tab.schema = null;
    tab.schemaName = null;
    editor.render();
    updateStatus('Schema cleared');
  }

  function validateRaw(showStatus = true) {
    const source = state.foldedLines.size ? state.rawText : elements.rawEditor.value;
    try {
      const value = JSON.parse(source);
      if (showStatus) {
        state.rawError = null;
        renderValidation();
      }
      return { valid: true, value };
    } catch (error) {
      if (showStatus) {
        state.rawError = findJsonError(source) || { message: error.message };
        renderValidation();
      }
      return { valid: false, error };
    }
  }

  function syncRawFromTree() {
    state.rawText = JSON.stringify(editor.getData(), null, 2);
    state.foldedLines.clear();
    state.rawWhitespaceOnlyEdit = false;
    elements.rawEditor.readOnly = false;
    elements.rawEditor.value = state.rawText;
    updateLineNumbers();
    validateRaw();
  }

  const RAW_LINE_HEIGHT = 20.8;
  const RAW_PADDING_TOP = 14;
  let rawMarkLine = null;
  let pathIndexCache = { text: null, index: null };

  // Maps JSON paths to source offsets; returns null when the text is not valid JSON.
  function getPathIndex(text) {
    if (pathIndexCache.text === text) return pathIndexCache.index;
    let index = null;
    try {
      JSON.parse(text);
      index = buildPathIndex(text);
    } catch {
      index = null;
    }
    pathIndexCache = { text, index };
    return index;
  }

  function buildPathIndex(text) {
    const entries = [];
    const lineStarts = [0];
    for (let i = 0; i < text.length; i += 1) if (text[i] === '\n') lineStarts.push(i + 1);
    const lineAt = (offset) => {
      let low = 0;
      let high = lineStarts.length - 1;
      while (low < high) {
        const mid = (low + high + 1) >> 1;
        if (lineStarts[mid] <= offset) low = mid;
        else high = mid - 1;
      }
      return low;
    };
    let i = 0;
    const skipWs = () => { while (i < text.length && /\s/.test(text[i])) i += 1; };
    const scanString = () => {
      const begin = i;
      i += 1;
      while (text[i] !== '"') i += text[i] === '\\' ? 2 : 1;
      i += 1;
      return text.slice(begin, i);
    };
    const parseValue = (path, entryStart) => {
      skipWs();
      const c = text[i];
      if (c === '{' || c === '[') {
        const close = c === '{' ? '}' : ']';
        let n = 0;
        i += 1;
        skipWs();
        while (text[i] !== close) {
          const childStart = i;
          let key = n;
          if (c === '{') {
            key = JSON.parse(scanString());
            skipWs();
            i += 1;
          }
          parseValue([...path, key], childStart);
          n += 1;
          skipWs();
          if (text[i] === ',') i += 1;
          skipWs();
        }
        i += 1;
      } else if (c === '"') {
        scanString();
      } else {
        while (i < text.length && !/[,\]}\s]/.test(text[i])) i += 1;
      }
      entries.push({ path, startLine: lineAt(entryStart), endLine: lineAt(i - 1), start: entryStart, end: i });
    };
    skipWs();
    parseValue([], i);
    const byKey = new Map(entries.map((entry) => [JSON.stringify(entry.path), entry]));
    return { entries, byKey };
  }

  function pathForLine(index, line) {
    let best = null;
    for (const entry of index.entries) {
      if (entry.startLine !== line) continue;
      if (!best || entry.start < best.start || (entry.start === best.start && entry.end > best.end)) best = entry;
    }
    if (best) return best.path;
    for (const entry of index.entries) {
      if (entry.startLine > line || entry.endLine < line) continue;
      if (!best || entry.end - entry.start < best.end - best.start) best = entry;
    }
    return best ? best.path : null;
  }

  function positionRawLineMark() {
    const mark = elements.rawLineMark;
    if (rawMarkLine === null) {
      mark.style.display = 'none';
      return;
    }
    mark.style.display = 'block';
    mark.style.top = `${RAW_PADDING_TOP + rawMarkLine * RAW_LINE_HEIGHT - elements.rawEditor.scrollTop}px`;
  }

  function syncTreeToCursor() {
    if (state.foldedLines.size) return;
    rawMarkLine = null;
    positionRawLineMark();
    const raw = elements.rawEditor;
    const index = getPathIndex(raw.value);
    if (!index) return;
    const line = raw.value.slice(0, raw.selectionStart).split('\n').length - 1;
    const path = pathForLine(index, line);
    if (!path) return;
    editor.revealPath(path);
    elements.statusDetails.textContent = buildStatusDetails();
  }

  function syncRawToPath(path) {
    if (state.foldedLines.size) return;
    const raw = elements.rawEditor;
    const entry = getPathIndex(raw.value)?.byKey.get(JSON.stringify(path));
    if (!entry) return;
    rawMarkLine = entry.startLine;
    const top = rawMarkLine * RAW_LINE_HEIGHT;
    if (top < raw.scrollTop || top + RAW_LINE_HEIGHT + RAW_PADDING_TOP * 2 > raw.scrollTop + raw.clientHeight) {
      raw.scrollTop = Math.max(0, top - raw.clientHeight / 2);
    }
    positionRawLineMark();
  }

  function getFoldRanges(text) {
    const lines = text.split('\n');
    const stack = [];
    const ranges = new Map();
    lines.forEach((line, index) => {
      const content = line.replace(/"(?:\\.|[^"\\])*"/g, '');
      if (/[\[{]\s*$/.test(content)) stack.push(index);
      if (/^[\s]*[\]}]/.test(content) && stack.length) {
        const start = stack.pop();
        if (index > start + 1) ranges.set(start, index);
      }
    });
    return ranges;
  }

  function getVisibleRawLines() {
    const lines = state.rawText.split('\n');
    const ranges = getFoldRanges(state.rawText);
    const hidden = new Set();
    for (const line of state.foldedLines) {
      const end = ranges.get(line);
      if (end !== undefined) {
        for (let index = line + 1; index < end; index += 1) hidden.add(index);
      }
    }
    return lines.map((text, index) => ({
      sourceLine: index,
      text: hidden.has(index) ? null : text,
      folded: state.foldedLines.has(index),
      end: ranges.get(index)
    })).filter((line) => line.text !== null);
  }

  function updateRawHighlight() {
    const text = elements.rawEditor.value;
    // Very large documents fall back to plain text to keep typing responsive.
    const enabled = text.length <= 400000;
    elements.rawStack.classList.toggle('highlighted', enabled);
    if (!enabled) return;
    elements.rawHighlight.innerHTML = `${highlightJson(text)}\n`;
    elements.rawHighlight.scrollTop = elements.rawEditor.scrollTop;
    elements.rawHighlight.scrollLeft = elements.rawEditor.scrollLeft;
  }

  function updateLineNumbers() {
    rawMarkLine = null;
    positionRawLineMark();
    updateRawHighlight();
    const visibleLines = getVisibleRawLines();
    elements.lineNumbers.replaceChildren();
    visibleLines.forEach((line) => {
      const number = document.createElement('div');
      number.className = 'line-number';
      number.textContent = String(line.sourceLine + 1);
      if (line.end !== undefined) {
        const handle = document.createElement('button');
        handle.className = 'fold-handle';
        handle.type = 'button';
        handle.textContent = line.folded ? '▶' : '▼';
        handle.title = line.folded ? 'Expand section' : 'Collapse section';
        handle.dataset.foldLine = String(line.sourceLine);
        number.appendChild(handle);
      }
      elements.lineNumbers.appendChild(number);
    });
  }

  function renderFoldedRaw() {
    const visibleLines = getVisibleRawLines();
    elements.rawEditor.value = visibleLines.map((line) => line.folded ? `${line.text}  …` : line.text).join('\n');
    elements.rawEditor.readOnly = state.foldedLines.size > 0;
    elements.rawState.textContent = state.foldedLines.size > 0 ? 'folded preview' : 'editable';
    updateLineNumbers();
  }

  function compactJsonOffset(text, offset) {
    let compactLength = 0;
    let inString = false;
    let escaped = false;
    for (let index = 0; index < offset; index += 1) {
      const character = text[index];
      if (escaped) {
        escaped = false;
        compactLength += 1;
      } else if (character === '\\' && inString) {
        escaped = true;
        compactLength += 1;
      } else if (character === '"') {
        inString = !inString;
        compactLength += 1;
      } else if (inString || !/\s/.test(character)) {
        compactLength += 1;
      }
    }
    return compactLength;
  }

  function formattedJsonOffset(text, compactOffset) {
    if (compactOffset === 0) return 0;
    let compactLength = 0;
    let inString = false;
    let escaped = false;
    for (let index = 0; index < text.length; index += 1) {
      const character = text[index];
      const counts = escaped || inString || !/\s/.test(character);
      if (counts) compactLength += 1;
      if (compactLength >= compactOffset) return index + 1;
      if (escaped) escaped = false;
      else if (character === '\\' && inString) escaped = true;
      else if (character === '"') inString = !inString;
    }
    return text.length;
  }

  function formatJsonText(text) {
    let output = '';
    let indent = 0;
    let inString = false;
    let escaped = false;
    const indentation = () => '  '.repeat(indent);
    const nextNonWhitespace = (start) => {
      for (let index = start; index < text.length; index += 1) {
        if (!/\s/.test(text[index])) return text[index];
      }
      return '';
    };

    for (let index = 0; index < text.length; index += 1) {
      const character = text[index];
      if (inString) {
        output += character;
        if (escaped) escaped = false;
        else if (character === '\\') escaped = true;
        else if (character === '"') inString = false;
        continue;
      }
      if (character === '"') {
        inString = true;
        output += character;
      } else if (/\s/.test(character)) {
        continue;
      } else if (character === '{' || character === '[') {
        output += character;
        indent += 1;
        if (nextNonWhitespace(index + 1) !== (character === '{' ? '}' : ']')) output += '\n' + indentation();
      } else if (character === '}' || character === ']') {
        indent = Math.max(0, indent - 1);
        if (output.endsWith('\n' + indentation())) output = output.slice(0, -indentation().length);
        if (!output.endsWith(character === '}' ? '{' : '[')) output += '\n' + indentation();
        output += character;
      } else if (character === ',') {
        output += ',\n' + indentation();
      } else if (character === ':') {
        output += ': ';
      } else {
        output += character;
      }
    }
    return output;
  }

  function setFormattedRawValue(value, sourceText = state.rawText || elements.rawEditor.value) {
    const rawEditor = elements.rawEditor;
    const selectionStart = rawEditor.selectionStart;
    const selectionEnd = rawEditor.selectionEnd;
    const startOffset = compactJsonOffset(rawEditor.value, selectionStart);
    const endOffset = compactJsonOffset(rawEditor.value, selectionEnd);
    state.rawText = formatJsonText(sourceText);
    state.foldedLines.clear();
    state.rawWhitespaceOnlyEdit = false;
    rawEditor.readOnly = false;
    rawEditor.value = state.rawText;
    rawEditor.setSelectionRange(
      formattedJsonOffset(rawEditor.value, startOffset),
      formattedJsonOffset(rawEditor.value, endOffset)
    );
  }

  function schedulePrettyPrint(value, sourceText) {
    clearTimeout(prettyPrintTimer);
    prettyPrintTimer = setTimeout(() => {
      if (document.activeElement === elements.rawEditor) {
        setFormattedRawValue(value, sourceText);
        updateLineNumbers();
      }
    }, 400);
  }

  function scheduleTreeRender() {
    clearTimeout(treeRenderTimer);
    treeRenderTimer = setTimeout(() => {
      editor.render();
      renderTabs();
      updateStatus();
    }, 100);
  }

  function checkpointRawHistory() {
    if (!rawHistoryOpen) {
      editor.checkpointHistory();
      rawHistoryOpen = true;
    }
    clearTimeout(rawHistoryTimer);
    rawHistoryTimer = setTimeout(() => {
      rawHistoryOpen = false;
    }, 500);
  }

  function resetRawHistoryGroup() {
    rawHistoryOpen = false;
    clearTimeout(rawHistoryTimer);
  }

  function undoEditor() {
    resetRawHistoryGroup();
    editor.undo();
  }

  function redoEditor() {
    resetRawHistoryGroup();
    editor.redo();
  }

  function setRawMode(enabled) {
    state.rawMode = enabled;
    elements.rawState.textContent = enabled ? 'editing' : 'preview';
    if (enabled) syncRawFromTree();
    updateStatus();
  }

  function applyPreviewVisibility() {
    elements.workspace.classList.toggle('preview-hidden', state.previewHidden);
    elements.togglePreviewButton.textContent = state.previewHidden ? 'Show preview' : 'Hide preview';
  }

  function togglePreview() {
    state.previewHidden = !state.previewHidden;
    localStorage.setItem('json-editor-preview-hidden', String(state.previewHidden));
    applyPreviewVisibility();
  }

  function formatJson() {
    if (state.rawMode) {
      const result = validateRaw();
      if (!result.valid) return;
      setFormattedRawValue(result.value);
      updateLineNumbers();
      markDirty();
      return;
    }
    editor.render();
    updateStatus('Formatted');
  }

  function applyRawJson() {
    const result = validateRaw();
    if (!result.valid) return false;
    editor.setData(result.value, { resetHistory: false });
    markDirty();
    return true;
  }

  async function confirmDiscardIfDirty() {
    return !state.dirty || window.confirm('Discard unsaved changes?');
  }

  async function doNew() {
    if (!(await confirmDiscardIfDirty())) return;
    createTab(defaultData);
  }

  async function doOpen() {
    if (!(await confirmDiscardIfDirty())) return;
    const result = await api.openFileDialog();
    await openResult(result);
  }

  async function openResult(result) {
    if (!result) return;
    if (!result.ok) {
      window.alert(`Error opening file: ${result.error}`);
      return;
    }
    try {
      const data = JSON.parse(result.content);
      if (canReuseBlankTab()) loadIntoCurrentTab(data, result.filePath);
      else createTab(data, result.filePath);
      refreshRecentFiles();
    } catch (error) {
      window.alert(`Invalid JSON: ${error.message}`);
    }
  }

  async function doOpenPath(filePath) {
    if (!(await confirmDiscardIfDirty())) return;
    await openResult(await api.openPath(filePath));
  }

  async function refreshRecentFiles() {
    const recentFiles = document.getElementById('recent-files');
    if (!recentFiles) return;
    recentFiles.replaceChildren();
    const paths = (await api.listRecent()).slice(0, 10);
    for (const filePath of paths) {
      const button = document.createElement('button');
      button.type = 'button';
      button.textContent = filePath;
      button.title = filePath;
      button.addEventListener('click', () => doOpenPath(filePath));
      recentFiles.appendChild(button);
    }
    const submenuItem = recentFiles.closest('.menu-submenu-item');
    const trigger = submenuItem?.querySelector('.menu-submenu-trigger');
    if (trigger) {
      trigger.disabled = paths.length === 0;
      trigger.title = paths.length === 0 ? 'No recent files' : `${paths.length} recent file${paths.length === 1 ? '' : 's'}`;
    }
  }

  let checkingExternalChange = false;

  async function checkExternalChange() {
    captureActiveTab();
    const filePaths = [...new Set(state.tabs.map((tab) => tab.filePath).filter(Boolean))];
    const changes = await Promise.all(filePaths.map(async (filePath) => [filePath, await api.checkExternalChange(filePath)]));
    // Active tab last so its prompt does not delay marking the others.
    changes.sort(([a], [b]) => (a === state.filePath) - (b === state.filePath));
    for (const [filePath, status] of changes) await handleExternalChange(filePath, status);
  }

  async function handleExternalChange(filePath, status) {
    if (status === 'unchanged') return;
    const tab = state.tabs.find((item) => item.filePath === filePath);
    if (!tab) return;
    if (tab.id !== state.activeTabId) {
      tab.pendingExternal = status;
      renderTabs();
      return;
    }
    if (checkingExternalChange) return;
    checkingExternalChange = true;
    try {
      if (status === 'deleted') {
        // Mark dirty so Save recreates the file.
        state.dirty = true;
        state.cleanContent = '';
        captureActiveTab();
        renderTabs();
        updateStatus('File was deleted on disk; save to recreate it');
        return;
      }
      const reload = await api.confirm({
        title: 'File changed',
        message: state.dirty
          ? `"${filePath}" was modified outside the editor. Reload and discard your unsaved changes?`
          : `"${filePath}" was modified outside the editor. Reload it?`,
        yes: 'Reload',
        no: 'Keep my version'
      });
      if (state.filePath !== filePath) return;
      if (!reload) {
        updateStatus('File changed on disk');
        return;
      }
      const result = await api.openPath(filePath);
      if (!result.ok) throw new Error(result.error);
      loadIntoCurrentTab(JSON.parse(result.content), result.filePath);
    } catch (error) {
      updateStatus(`Error reloading file: ${error.message}`);
    } finally {
      checkingExternalChange = false;
    }
  }

  let lastRecoveryKey = '[]';

  async function saveRecovery() {
    if (!state.dirty && !state.tabs.some((tab) => tab.dirty)) {
      if (lastRecoveryKey !== '[]') {
        lastRecoveryKey = '[]';
        await api.saveRecovery([]);
      }
      return;
    }
    captureActiveTab();
    const snapshot = state.tabs.filter((tab) => tab.dirty).map((tab) => ({
      filePath: tab.filePath,
      content: tab.rawMode ? tab.rawText : JSON.stringify(tab.data, null, 2)
    }));
    const key = JSON.stringify(snapshot);
    if (key === lastRecoveryKey) return;
    lastRecoveryKey = key;
    await api.saveRecovery(snapshot);
  }

  async function restoreRecovery() {
    const saved = await api.loadRecovery();
    if (saved.length === 0) return;
    const restore = await api.confirm({
      title: 'Recover unsaved changes',
      message: `The editor did not close cleanly. Restore ${saved.length} document${saved.length === 1 ? '' : 's'} with unsaved changes?`,
      yes: 'Restore',
      no: 'Discard'
    });
    if (!restore) {
      await api.saveRecovery([]);
      return;
    }
    const blankTabId = canReuseBlankTab() ? state.tabs[0].id : null;
    for (const item of saved) {
      let data;
      try {
        data = JSON.parse(item.content);
      } catch {
        continue;
      }
      let filePath = null;
      let cleanContent = JSON.stringify(defaultData);
      if (item.filePath) {
        const onDisk = await api.openPath(item.filePath);
        if (onDisk.ok) {
          filePath = onDisk.filePath;
          try {
            cleanContent = JSON.stringify(JSON.parse(onDisk.content));
          } catch {
            cleanContent = '';
          }
        }
      }
      createTab(data, filePath, { dirty: true, cleanContent });
    }
    if (blankTabId !== null && state.tabs.length > 1) {
      state.tabs = state.tabs.filter((tab) => tab.id !== blankTabId);
      renderTabs();
    }
    updateStatus('Restored unsaved changes');
  }

  async function doSave() {
    if (state.rawMode && !applyRawJson()) return;
    if (!state.dirty && state.filePath) return;
    if (!state.filePath) return doSaveAs();
    try {
      const result = await api.saveFile(state.filePath, getEditorContent());
      if (!result.ok) throw new Error(result.error);
      state.dirty = false;
      state.cleanContent = JSON.stringify(editor.getData());
      captureActiveTab();
      renderTabs();
      updateStatus('Saved');
      refreshRecentFiles();
    } catch (error) {
      window.alert(`Error saving file: ${error.message}`);
    }
  }

  async function doSaveAs() {
    if (state.rawMode && !applyRawJson()) return;
    try {
      const filePath = await api.saveFileAs(getEditorContent());
      if (!filePath) return;
      state.filePath = filePath;
      state.dirty = false;
      state.cleanContent = JSON.stringify(editor.getData());
      captureActiveTab();
      renderTabs();
      updateStatus('Saved');
      refreshRecentFiles();
    } catch (error) {
      window.alert(`Error saving file: ${error.message}`);
    }
  }

  function tabDisplayName(tab) {
    return tab.filePath ? tab.filePath.split(/[\\/]/).pop() : 'Untitled';
  }

  let closeInProgress = false;

  // Asks about every tab with unsaved changes. Resolves true when none was cancelled or failed to save.
  async function resolveUnsavedTabs() {
    captureActiveTab();
    for (const tab of state.tabs.filter((item) => item.dirty)) {
      if (!state.tabs.includes(tab) || !tab.dirty) continue;
      if (tab.id !== state.activeTabId) activateTab(tab.id);
      const decision = await api.requestCloseConfirmation(tabDisplayName(tab));
      if (decision === 2) return false;
      if (decision === 0) {
        await doSave();
        if (state.dirty) return false;
      }
    }
    return true;
  }

  /** Runs `action` once every unsaved tab has been saved or discarded; one at a time. */
  async function closeAfterResolvingTabs(action) {
    if (closeInProgress) return;
    closeInProgress = true;
    try {
      if (await resolveUnsavedTabs()) action();
    } finally {
      closeInProgress = false;
    }
  }

  async function handleCloseRequest() {
    // Tell the main process the renderer is responsive before doing any slow work.
    api.acknowledgeCloseRequest();
    await closeAfterResolvingTabs(api.approveClose);
  }

  function showUpdateNotice(version) {
    if (!version) return;
    elements.updateText.textContent = `Version ${version} is ready and installs when you close the app.`;
    elements.updateNotice.hidden = false;
  }

  function restartToUpdate() {
    return closeAfterResolvingTabs(api.installUpdate);
  }

  function bindEvents() {
    document.querySelectorAll('.menu-trigger').forEach((trigger) => {
      trigger.addEventListener('click', (event) => {
        event.stopPropagation();
        const item = trigger.closest('.menu-item');
        const shouldOpen = !item.classList.contains('open');
        document.querySelectorAll('.menu-item.open').forEach((openItem) => openItem.classList.remove('open'));
        item.classList.toggle('open', shouldOpen);
        trigger.setAttribute('aria-expanded', String(shouldOpen));
      });
    });
    document.querySelectorAll('.menu-submenu-trigger').forEach((trigger) => {
      trigger.addEventListener('click', (event) => {
        event.stopPropagation();
        const item = trigger.closest('.menu-submenu-item');
        const shouldOpen = !item.classList.contains('open');
        document.querySelectorAll('.menu-submenu-item.open').forEach((openItem) => openItem.classList.remove('open'));
        item.classList.toggle('open', shouldOpen);
        trigger.setAttribute('aria-expanded', String(shouldOpen));
      });
    });
    document.querySelectorAll('[data-menu-action]').forEach((action) => {
      action.addEventListener('click', () => {
        const actions = {
          new: doNew,
          open: doOpen,
          save: doSave,
          'save-as': doSaveAs,
          'load-schema': loadSchema,
          'clear-schema': clearSchema,
          undo: undoEditor,
          redo: redoEditor,
          find: () => elements.search.focus(),
          expand: expandTree,
          collapse: collapseTree,
          format: formatJson,
          'toggle-preview': togglePreview,
          theme: () => elements.themeButton.click()
        };
        actions[action.dataset.menuAction]?.();
        document.querySelectorAll('.menu-item.open').forEach((item) => item.classList.remove('open'));
      });
    });
    document.addEventListener('click', () => {
      document.querySelectorAll('.menu-item.open').forEach((item) => item.classList.remove('open'));
      document.querySelectorAll('.menu-submenu-item.open').forEach((item) => item.classList.remove('open'));
    });
    elements.newButton.addEventListener('click', doNew);
    elements.openButton.addEventListener('click', doOpen);
    elements.saveButton.addEventListener('click', doSave);
    elements.saveAsButton.addEventListener('click', doSaveAs);
    elements.undoButton.addEventListener('click', undoEditor);
    elements.redoButton.addEventListener('click', redoEditor);
    elements.toggleTreeButton.addEventListener('click', () => {
      if (elements.toggleTreeButton.textContent === 'Collapse all') editor.collapseAll();
      else editor.expandAll();
      updateTreeToggleButton();
    });
    elements.formatButton.addEventListener('click', formatJson);
    elements.togglePreviewButton.addEventListener('click', togglePreview);
    elements.autoFormat.addEventListener('change', () => {
      state.autoFormat = elements.autoFormat.checked;
      localStorage.setItem('json-editor-auto-format', String(state.autoFormat));
      elements.formatButton.hidden = state.autoFormat;
      if (state.autoFormat && state.rawMode) {
        const result = validateRaw(false);
        if (result.valid) {
          setFormattedRawValue(result.value);
          updateLineNumbers();
        }
      }
    });
    elements.themeButton.addEventListener('click', () => {
      state.theme = state.theme === 'dark' ? 'light' : 'dark';
      document.documentElement.dataset.theme = state.theme;
      localStorage.setItem('json-editor-theme', state.theme);
      elements.themeButton.textContent = state.theme === 'dark' ? 'Light mode' : 'Dark mode';
      api.setTheme(state.theme);
    });
    elements.search.addEventListener('input', (event) => {
      clearTimeout(searchTimer);
      searchTimer = setTimeout(() => editor.setSearchTerm(event.target.value), 100);
    });
    elements.rawEditor.addEventListener('input', () => {
      state.rawMode = true;
      const previousRawText = state.rawText;
      const currentRawText = elements.rawEditor.value;
      const whitespaceOnlyEdit = previousRawText &&
        compactJsonOffset(previousRawText, previousRawText.length) ===
        compactJsonOffset(currentRawText, currentRawText.length);
      state.rawWhitespaceOnlyEdit = Boolean(whitespaceOnlyEdit);
      state.rawText = currentRawText;
      state.foldedLines.clear();
      elements.rawEditor.readOnly = false;
      elements.rawState.textContent = 'editing';
      updateLineNumbers();
      const result = validateRaw();
      if (result.valid) {
        if (!whitespaceOnlyEdit) checkpointRawHistory();
        editor.setData(result.value, {
          resetHistory: false,
          render: false
        });
        markDirty(false, false);
        scheduleTreeRender();
        if (state.autoFormat && !whitespaceOnlyEdit) schedulePrettyPrint(result.value, currentRawText);
        else clearTimeout(prettyPrintTimer);
      } else {
        clearTimeout(prettyPrintTimer);
        clearTimeout(treeRenderTimer);
        markDirty(false);
      }
    });
    elements.rawEditor.addEventListener('blur', () => {
      clearTimeout(prettyPrintTimer);
      const result = validateRaw(false);
      if (state.autoFormat && result.valid && !state.rawWhitespaceOnlyEdit) {
        setFormattedRawValue(result.value);
        updateLineNumbers();
      }
      // Clicking a tree row blurs the editor; the reformat above clears the line mark.
      setTimeout(() => {
        if (rawMarkLine === null && editor.selectedPath && elements.treeContainer.contains(document.activeElement)) {
          syncRawToPath(editor.selectedPath);
        }
      }, 0);
    });
    elements.rawEditor.addEventListener('click', syncTreeToCursor);
    elements.rawEditor.addEventListener('keyup', (event) => {
      if (/^(Arrow|Home$|End$|Page)/.test(event.key)) syncTreeToCursor();
    });
    elements.rawEditor.addEventListener('focus', () => {
      state.rawMode = true;
      elements.rawState.textContent = 'editing';
      elements.rawView.classList.add('active-pane');
      elements.treeView.classList.remove('active-pane');
    });
    elements.lineNumbers.addEventListener('click', (event) => {
      const handle = event.target.closest('[data-fold-line]');
      if (!handle) return;
      event.preventDefault();
      const line = Number(handle.dataset.foldLine);
      if (state.foldedLines.has(line)) state.foldedLines.delete(line);
      else state.foldedLines.add(line);
      renderFoldedRaw();
    });
    elements.treeContainer.addEventListener('pointerdown', () => {
      rawHistoryOpen = false;
      clearTimeout(rawHistoryTimer);
      state.rawMode = false;
      elements.rawState.textContent = 'preview';
      elements.rawView.classList.remove('active-pane');
      elements.treeView.classList.add('active-pane');
      setTimeout(updateTreeToggleButton, 0);
    });
    document.addEventListener('keydown', (event) => {
      if (!event.ctrlKey && !event.metaKey) return;
      const key = event.key.toLowerCase();
      if (key === 'n') {
        event.preventDefault();
        doNew();
      } else if (key === 'o') {
        event.preventDefault();
        doOpen();
      } else if (key === 's') {
        event.preventDefault();
        event.shiftKey ? doSaveAs() : doSave();
      } else if (key === 'z') {
        event.preventDefault();
        undoEditor();
      } else if (key === 'y') {
        event.preventDefault();
        redoEditor();
      } else if (key === 'f') {
        event.preventDefault();
        elements.search.focus();
      } else if (key === 'w') {
        event.preventDefault();
        closeTab(state.activeTabId);
      }
    });
    elements.rawEditor.addEventListener('scroll', () => {
      positionRawLineMark();
      elements.lineNumbers.scrollTop = elements.rawEditor.scrollTop;
      elements.rawHighlight.scrollTop = elements.rawEditor.scrollTop;
      elements.rawHighlight.scrollLeft = elements.rawEditor.scrollLeft;
    });
    let dragDepth = 0;
    elements.workspace.addEventListener('dragenter', (event) => {
      if (!event.dataTransfer?.files?.length) return;
      event.preventDefault();
      dragDepth += 1;
      elements.workspace.classList.add('file-drag-over');
    });
    elements.workspace.addEventListener('dragover', (event) => {
      if (!event.dataTransfer?.files?.length) return;
      event.preventDefault();
      event.dataTransfer.dropEffect = 'copy';
    });
    elements.workspace.addEventListener('dragleave', (event) => {
      if (!event.dataTransfer?.files?.length) return;
      dragDepth = Math.max(0, dragDepth - 1);
      if (dragDepth === 0) elements.workspace.classList.remove('file-drag-over');
    });
    elements.workspace.addEventListener('drop', async (event) => {
      if (!event.dataTransfer?.files?.length) return;
      event.preventDefault();
      dragDepth = 0;
      elements.workspace.classList.remove('file-drag-over');
      const file = event.dataTransfer.files[0];
      const filePath = api.getPathForFile(file);
      if (filePath) await doOpenPath(filePath);
    });
    let resizingPanes = false;
    elements.paneDivider.addEventListener('pointerdown', (event) => {
      if (window.matchMedia('(max-width: 720px)').matches) return;
      resizingPanes = true;
      elements.paneDivider.setPointerCapture(event.pointerId);
      document.body.classList.add('resizing-panes');
      event.preventDefault();
    });
    elements.paneDivider.addEventListener('pointermove', (event) => {
      if (!resizingPanes) return;
      const workspaceRect = elements.workspace.getBoundingClientRect();
      const minRawWidth = 240;
      const minTreeWidth = 300;
      const dividerWidth = elements.paneDivider.getBoundingClientRect().width;
      const rawWidth = Math.max(minRawWidth, Math.min(
        event.clientX - workspaceRect.left,
        workspaceRect.width - minTreeWidth - dividerWidth
      ));
      elements.rawView.style.flexBasis = `${rawWidth}px`;
      localStorage.setItem('json-editor-pane-width', String(Math.round(rawWidth)));
    });
    const stopResizing = () => {
      resizingPanes = false;
      document.body.classList.remove('resizing-panes');
    };
    elements.paneDivider.addEventListener('pointerup', stopResizing);
    elements.paneDivider.addEventListener('pointercancel', stopResizing);
    elements.paneDivider.addEventListener('keydown', (event) => {
      if (event.key !== 'ArrowLeft' && event.key !== 'ArrowRight') return;
      const currentWidth = elements.rawView.getBoundingClientRect().width;
      const change = event.key === 'ArrowLeft' ? -20 : 20;
      elements.rawView.style.flexBasis = `${Math.max(240, currentWidth + change)}px`;
      event.preventDefault();
    });

    api.onMenu('menu:new', doNew);
    api.onMenu('menu:open', doOpen);
    api.onMenu('menu:open-path', doOpenPath);
    api.onMenu('menu:save', doSave);
    api.onMenu('menu:save-as', doSaveAs);
    api.onMenu('menu:undo', undoEditor);
    api.onMenu('menu:redo', redoEditor);
    api.onMenu('menu:find', () => {
      const query = window.prompt('Find:');
      if (query !== null) {
        elements.search.value = query;
        editor.setSearchTerm(query);
      }
    });
    api.onCloseRequest(handleCloseRequest);
    api.onUpdateReady(showUpdateNotice);
    api.getPendingUpdate().then(showUpdateNotice).catch(() => {});
    elements.installUpdateButton.addEventListener('click', restartToUpdate);
    window.addEventListener('focus', checkExternalChange);
    elements.validation.addEventListener('click', jumpToRawError);
    refreshRecentFiles();
  }

  function init() {
    Object.assign(elements, {
      treeView: document.getElementById('tree-view'),
      rawView: document.getElementById('raw-view'),
      workspace: document.querySelector('.workspace'),
      paneDivider: document.getElementById('pane-divider'),
      treeContainer: document.getElementById('tree-container'),
      rawEditor: document.getElementById('raw-editor'),
      rawHighlight: document.getElementById('raw-highlight'),
      rawStack: document.querySelector('.raw-editor-stack'),
      rawLineMark: document.getElementById('raw-line-mark'),
      lineNumbers: document.querySelector('.line-numbers'),
      validation: document.getElementById('validation'),
      search: document.getElementById('search-box'),
      statusMessage: document.getElementById('status-message'),
      statusDetails: document.getElementById('status-details'),
      documentTitle: document.getElementById('document-title'),
      newButton: document.getElementById('btn-new'),
      openButton: document.getElementById('btn-open'),
      saveButton: document.getElementById('btn-save'),
      saveAsButton: document.getElementById('btn-save-as'),
      undoButton: document.getElementById('btn-undo'),
      redoButton: document.getElementById('btn-redo'),
      toggleTreeButton: document.getElementById('btn-toggle-tree'),
      formatButton: document.getElementById('btn-format'),
      togglePreviewButton: document.getElementById('btn-toggle-preview'),
      autoFormat: document.getElementById('auto-format'),
      themeButton: document.getElementById('btn-theme'),
      rawState: document.getElementById('raw-state'),
      treeState: document.getElementById('tree-state'),
      tabs: document.getElementById('tabs'),
      updateNotice: document.getElementById('update-notice'),
      updateText: document.getElementById('update-text'),
      installUpdateButton: document.getElementById('btn-install-update')
    });
    if (state.paneWidth >= 240 && state.paneWidth <= elements.workspace.clientWidth - 306) {
      elements.rawView.style.flexBasis = `${state.paneWidth}px`;
    }
    document.documentElement.dataset.theme = state.theme;
    elements.themeButton.textContent = state.theme === 'dark' ? 'Light mode' : 'Dark mode';
    elements.autoFormat.checked = state.autoFormat;
    elements.formatButton.hidden = state.autoFormat;
    applyPreviewVisibility();
    api.setTheme(state.theme);
    editor = new JSONTreeEditor(elements.treeContainer, { onChange: markDirty, getSchemaErrors: computeSchemaErrors, onSelect: (path) => { elements.statusDetails.textContent = buildStatusDetails(); syncRawToPath(path); } });
    bindEvents();
    createTab(defaultData);
    elements.treeView.classList.add('active-pane');
    updateStatus();
    restoreRecovery().finally(() => setInterval(() => saveRecovery().catch(() => {}), 5000));
  }

  document.addEventListener('DOMContentLoaded', init);
})();
