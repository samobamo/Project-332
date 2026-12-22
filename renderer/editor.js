/**
 * JSONTreeEditor: a lightweight, schema-less visual JSON tree editor.
 * Renders a mutable JS value (object/array/primitive) as an editable tree,
 * with undo/redo, add/remove/rename/reorder, and search/filter support.
 */
class JSONTreeEditor {
  constructor(container, { onChange, getSchemaErrors, onSelect } = {}) {
    this.container = container;
    this.onChange = onChange || (() => {});
    this.onSelect = onSelect || (() => {});
    this.selectedPath = null;
    this.getSchemaErrors = getSchemaErrors || (() => new Map());
    this.schemaErrors = new Map();

    this.data = {};
    this.expanded = new Set();
    this.searchTerm = '';
    this.pendingFocusPath = null;

    this.undoStack = [];
    this.redoStack = [];
    this.maxHistory = 200;

    this._dragFromPath = null;

    this.container.addEventListener('dragover', (e) => e.preventDefault());
  }

  // ---------- Public API ----------

  setData(data, { resetHistory = true, recordHistory = false, render = true } = {}) {
    if (recordHistory) {
      this.undoStack.push(this._clone(this.data));
      if (this.undoStack.length > this.maxHistory) this.undoStack.shift();
      this.redoStack = [];
    }
    this.data = data;
    if (resetHistory) {
      this.undoStack = [];
      this.redoStack = [];
      this.selectedPath = null;
    }
    this.expanded = new Set();
    this._expandAllInto(this.data, [], this.expanded, 4); // auto-expand a few levels
    if (render) this.render();
  }

  getData() {
    return this.data;
  }

  canUndo() { return this.undoStack.length > 0; }
  canRedo() { return this.redoStack.length > 0; }

  getHistory() {
    return {
      undo: this.undoStack.map((value) => this._clone(value)),
      redo: this.redoStack.map((value) => this._clone(value))
    };
  }

  setHistory({ undo = [], redo = [] } = {}) {
    this.undoStack = undo.map((value) => this._clone(value));
    this.redoStack = redo.map((value) => this._clone(value));
  }

  checkpointHistory() {
    this.undoStack.push(this._clone(this.data));
    if (this.undoStack.length > this.maxHistory) this.undoStack.shift();
    this.redoStack = [];
  }

  undo() {
    if (!this.canUndo()) return;
    this.redoStack.push(this._clone(this.data));
    this.data = this.undoStack.pop();
    this.render();
    this.onChange();
  }

  redo() {
    if (!this.canRedo()) return;
    this.undoStack.push(this._clone(this.data));
    this.data = this.redoStack.pop();
    this.render();
    this.onChange();
  }

  expandAll() {
    this.expanded = new Set();
    this._expandAllInto(this.data, [], this.expanded, Infinity);
    this.render();
  }

  collapseAll() {
    this.expanded = new Set();
    this.render();
  }

  setSearchTerm(term) {
    this.searchTerm = term || '';
    this.render();
  }

  countNodes() {
    let count = 0;
    const walk = (v) => {
      count++;
      if (this._typeOf(v) === 'object') Object.values(v).forEach(walk);
      else if (this._typeOf(v) === 'array') v.forEach(walk);
    };
    walk(this.data);
    return count;
  }

  // ---------- Internal helpers ----------

  _clone(v) {
    return typeof structuredClone === 'function' ? structuredClone(v) : JSON.parse(JSON.stringify(v));
  }

  _typeOf(v) {
    if (v === null) return 'null';
    if (Array.isArray(v)) return 'array';
    return typeof v; // 'object', 'string', 'number', 'boolean'
  }

  _pathKey(path) {
    return JSON.stringify(path);
  }

  _expandAllInto(value, path, set, depthLeft) {
    const t = this._typeOf(value);
    if (t !== 'object' && t !== 'array') return;
    set.add(this._pathKey(path));
    if (depthLeft <= 0) return;
    const entries = t === 'array' ? value.map((v, i) => [i, v]) : Object.entries(value);
    for (const [k, v] of entries) {
      this._expandAllInto(v, [...path, k], set, depthLeft - 1);
    }
  }

  getAtPath(path) {
    let node = this.data;
    for (const key of path) node = node[key];
    return node;
  }

  _getParentAndKey(path) {
    const parentPath = path.slice(0, -1);
    const key = path[path.length - 1];
    return { parent: this.getAtPath(parentPath), key };
  }

  /** Runs `fn` (a mutation on this.data), snapshotting history and re-rendering. */
  mutate(fn) {
    this.undoStack.push(this._clone(this.data));
    if (this.undoStack.length > this.maxHistory) this.undoStack.shift();
    this.redoStack = [];
    fn();
    this.render();
    this.onChange();
  }

  // ---------- Mutations ----------

  setValue(path, value) {
    this.mutate(() => {
      if (path.length === 0) {
        this.data = value;
      } else {
        const { parent, key } = this._getParentAndKey(path);
        parent[key] = value;
      }
    });
  }

  changeType(path, newType) {
    const current = path.length === 0 ? this.data : this.getAtPath(path);
    const defaults = {
      string: () => (typeof current === 'string' ? current : this._typeOf(current) === 'number' || this._typeOf(current) === 'boolean' ? String(current) : ''),
      number: () => {
        const n = Number(current);
        return Number.isFinite(n) ? n : 0;
      },
      boolean: () => current === true || current === 'true',
      null: () => null,
      object: () => ({}),
      array: () => [],
    };
    const newValue = (defaults[newType] || (() => null))();
    this.setValue(path, newValue);
    if (newType === 'object' || newType === 'array') {
      this.expanded.add(this._pathKey(path));
    }
  }

  renameKey(path, newKey) {
    const oldKey = path[path.length - 1];
    if (newKey === oldKey) return;
    const parentPath = path.slice(0, -1);
    this.mutate(() => {
      const parent = this.getAtPath(parentPath);
      let finalKey = newKey || 'key';
      let suffix = 1;
      while (Object.prototype.hasOwnProperty.call(parent, finalKey) && finalKey !== oldKey) {
        finalKey = `${newKey || 'key'}_${suffix++}`;
      }
      const rebuilt = {};
      for (const k of Object.keys(parent)) {
        rebuilt[k === oldKey ? finalKey : k] = parent[k];
      }
      for (const k of Object.keys(parent)) delete parent[k];
      Object.assign(parent, rebuilt);
      const newPath = [...parentPath, finalKey];
      this.expanded = this._remapExpandedKey(oldKey, finalKey, parentPath);
      this.pendingFocusPath = newPath;
    });
  }

  _remapExpandedKey(oldKey, newKey, parentPath) {
    const remapped = new Set();
    const oldPrefix = this._pathKey([...parentPath, oldKey]);
    for (const k of this.expanded) {
      if (k === oldPrefix) {
        remapped.add(this._pathKey([...parentPath, newKey]));
      } else {
        remapped.add(k);
      }
    }
    return remapped;
  }

  addChild(path) {
    const node = path.length === 0 ? this.data : this.getAtPath(path);
    this.mutate(() => {
      if (Array.isArray(node)) {
        node.push('');
        this.pendingFocusPath = [...path, node.length - 1];
      } else {
        let key = 'newKey';
        let suffix = 1;
        while (Object.prototype.hasOwnProperty.call(node, key)) key = `newKey_${suffix++}`;
        node[key] = '';
        this.pendingFocusPath = [...path, key];
      }
      this.expanded.add(this._pathKey(path));
    });
  }

  deleteNode(path) {
    if (path.length === 0) return;
    const { parent, key } = this._getParentAndKey(path);
    this.mutate(() => {
      if (Array.isArray(parent)) {
        parent.splice(key, 1);
      } else {
        delete parent[key];
      }
      this.expanded.delete(this._pathKey(path));
    });
  }

  /** Duplicates the node at `path`, deep-cloning its value (nested objects/arrays included). */
  duplicateNode(path) {
    if (path.length === 0) return;
    const { parent, key } = this._getParentAndKey(path);
    const clonedValue = this._clone(parent[key]);
    this.mutate(() => {
      if (Array.isArray(parent)) {
        parent.splice(Number(key) + 1, 0, clonedValue);
        this._reexpandClonedChildren(clonedValue, [...path.slice(0, -1), Number(key) + 1], path);
        this.pendingFocusPath = [...path.slice(0, -1), Number(key) + 1];
      } else {
        let newKey = `${key}_copy`;
        let suffix = 1;
        while (Object.prototype.hasOwnProperty.call(parent, newKey)) newKey = `${key}_copy_${suffix++}`;
        const entries = Object.entries(parent);
        const idx = entries.findIndex(([k]) => k === key);
        entries.splice(idx + 1, 0, [newKey, clonedValue]);
        for (const k of Object.keys(parent)) delete parent[k];
        for (const [k, v] of entries) parent[k] = v;
        const newPath = [...path.slice(0, -1), newKey];
        this._reexpandClonedChildren(clonedValue, newPath, path);
        this.pendingFocusPath = newPath;
      }
    });
  }

  /** Preserves the expanded/collapsed state of the original subtree on its duplicate. */
  _reexpandClonedChildren(value, newPath, oldPath) {
    const type = this._typeOf(value);
    if (type !== 'object' && type !== 'array') return;
    if (this.expanded.has(this._pathKey(oldPath))) this.expanded.add(this._pathKey(newPath));
    const entries = type === 'array' ? value.map((v, i) => [i, v]) : Object.entries(value);
    for (const [k, v] of entries) {
      this._reexpandClonedChildren(v, [...newPath, k], [...oldPath, k]);
    }
  }

  /** Reorders `fromKey` relative to `toKey` within the same parent container. */
  moveChild(parentPath, fromKey, toKey, before) {
    if (fromKey === toKey) return;
    this.mutate(() => {
      const parent = this.getAtPath(parentPath);
      if (Array.isArray(parent)) {
        const fromIdx = Number(fromKey);
        let toIdx = Number(toKey);
        const [item] = parent.splice(fromIdx, 1);
        if (fromIdx < toIdx) toIdx -= 1;
        const insertAt = before ? toIdx : toIdx + 1;
        parent.splice(insertAt, 0, item);
      } else {
        const entries = Object.entries(parent);
        const fromIdx = entries.findIndex(([k]) => k === fromKey);
        if (fromIdx === -1) return;
        const [entry] = entries.splice(fromIdx, 1);
        let toIdx = entries.findIndex(([k]) => k === toKey);
        if (toIdx === -1) toIdx = entries.length - 1;
        const insertAt = before ? toIdx : toIdx + 1;
        entries.splice(insertAt, 0, entry);
        for (const k of Object.keys(parent)) delete parent[k];
        for (const [k, v] of entries) parent[k] = v;
      }
    });
  }

  toggleExpand(path) {
    const key = this._pathKey(path);
    if (this.expanded.has(key)) this.expanded.delete(key);
    else this.expanded.add(key);
    this.render();
  }

  // ---------- Search ----------

  _computeSearchVisibility() {
    if (!this.searchTerm) return null;
    const term = this.searchTerm.toLowerCase();
    const matched = new Set();
    const visible = new Set();

    const isMatch = (key, value) => {
      if (key !== null && String(key).toLowerCase().includes(term)) return true;
      const t = this._typeOf(value);
      if (t !== 'object' && t !== 'array') {
        return String(value).toLowerCase().includes(term);
      }
      return false;
    };

    const markAncestors = (path) => {
      for (let i = 0; i <= path.length; i++) {
        visible.add(this._pathKey(path.slice(0, i)));
      }
    };
    const markDescendants = (value, path) => {
      visible.add(this._pathKey(path));
      const t = this._typeOf(value);
      if (t === 'object') Object.entries(value).forEach(([k, v]) => markDescendants(v, [...path, k]));
      else if (t === 'array') value.forEach((v, i) => markDescendants(v, [...path, i]));
    };

    const walk = (key, value, path) => {
      if (isMatch(key, value)) {
        matched.add(this._pathKey(path));
        markAncestors(path);
        markDescendants(value, path);
      }
      const t = this._typeOf(value);
      if (t === 'object') Object.entries(value).forEach(([k, v]) => walk(k, v, [...path, k]));
      else if (t === 'array') value.forEach((v, i) => walk(i, v, [...path, i]));
    };
    walk(null, this.data, []);
    return { matched, visible };
  }

  _select(path, row) {
    const key = this._pathKey(path);
    if (key === this._selectedKey) {
      this.onSelect(path);
      return;
    }
    this.container.querySelector('.node-row.selected')?.classList.remove('selected');
    row.classList.add('selected');
    this.selectedPath = path;
    this._selectedKey = key;
    this.onSelect(path);
  }

  /** Selects, scrolls to and flashes the row at `path` without moving focus or firing onSelect. */
  revealPath(path) {
    let changed = false;
    for (let i = 0; i < path.length; i++) {
      const k = this._pathKey(path.slice(0, i));
      if (!this.expanded.has(k)) {
        this.expanded.add(k);
        changed = true;
      }
    }
    const key = this._pathKey(path);
    this.selectedPath = path;
    if (changed) this.render();
    const row = this.container.querySelector(`.node-row[data-path='${CSS.escape(key)}']`);
    if (!row) return;
    this.container.querySelector('.node-row.selected')?.classList.remove('selected');
    row.classList.add('selected');
    this._selectedKey = key;
    row.scrollIntoView({ block: 'nearest' });
    row.classList.remove('synced');
    void row.offsetWidth;
    row.classList.add('synced');
    row.addEventListener('animationend', () => row.classList.remove('synced'), { once: true });
  }

  // ---------- Rendering ----------

  render() {
    this.container.innerHTML = '';
    this.schemaErrors = this.getSchemaErrors(this.data);
    this._selectedKey = this.selectedPath ? this._pathKey(this.selectedPath) : null;
    const search = this._computeSearchVisibility();
    const rootEl = this._renderNode(null, this.data, [], null, search);
    this.container.appendChild(rootEl);

    if (this.pendingFocusPath) {
      const el = this.container.querySelector(`[data-focus-path='${CSS.escape(this._pathKey(this.pendingFocusPath))}']`);
      if (el) {
        el.focus();
        if (el.select) el.select();
      }
      this.pendingFocusPath = null;
    }
  }

  _renderNode(key, value, path, parentType, search) {
    const pathKey = this._pathKey(path);
    if (search && !search.visible.has(pathKey)) {
      const empty = document.createElement('div');
      return empty;
    }

    const wrapper = document.createElement('div');
    wrapper.className = 'node';

    const type = this._typeOf(value);
    const isContainer = type === 'object' || type === 'array';
    const isExpanded = search ? true : this.expanded.has(pathKey);

    const row = document.createElement('div');
    row.className = 'node-row';
    if (search && search.matched.has(pathKey)) row.classList.add('match');
    const schemaMessages = this.schemaErrors.get(pathKey);
    if (schemaMessages) {
      row.classList.add('schema-error');
      row.title = schemaMessages.join('\n');
    }
    row.dataset.path = pathKey;
    if (pathKey === this._selectedKey) row.classList.add('selected');
    row.addEventListener('pointerdown', () => this._select(path, row));
    row.addEventListener('focusin', () => this._select(path, row));

    // Toggle arrow
    const toggle = document.createElement('span');
    toggle.className = isContainer ? 'toggle' : 'toggle leaf';
    toggle.textContent = isContainer ? (isExpanded ? '\u25BE' : '\u25B8') : '';
    if (isContainer) {
      toggle.addEventListener('click', () => this.toggleExpand(path));
    }
    row.appendChild(toggle);

    // Drag handle (not for root)
    if (path.length > 0) {
      const handle = document.createElement('span');
      handle.className = 'drag-handle';
      handle.textContent = '\u22EE\u22EE';
      handle.draggable = true;
      handle.title = 'Drag to reorder';
      handle.addEventListener('dragstart', (e) => {
        this._dragFromPath = path;
        row.classList.add('dragging');
        e.dataTransfer.effectAllowed = 'move';
        e.dataTransfer.setData('text/plain', pathKey);
      });
      handle.addEventListener('dragend', () => {
        row.classList.remove('dragging');
        this._dragFromPath = null;
      });
      row.appendChild(handle);

      row.addEventListener('dragover', (e) => {
        if (!this._dragFromPath) return;
        const fromParent = this._pathKey(this._dragFromPath.slice(0, -1));
        const toParent = this._pathKey(path.slice(0, -1));
        if (fromParent !== toParent) return;
        e.preventDefault();
        const rect = row.getBoundingClientRect();
        const before = e.clientY - rect.top < rect.height / 2;
        row.classList.toggle('drag-over-before', before);
        row.classList.toggle('drag-over-after', !before);
      });
      row.addEventListener('dragleave', () => {
        row.classList.remove('drag-over-before', 'drag-over-after');
      });
      row.addEventListener('drop', (e) => {
        e.preventDefault();
        const before = row.classList.contains('drag-over-before');
        row.classList.remove('drag-over-before', 'drag-over-after');
        if (!this._dragFromPath) return;
        const fromKey = this._dragFromPath[this._dragFromPath.length - 1];
        const toKey = path[path.length - 1];
        const parentPath = path.slice(0, -1);
        this.moveChild(parentPath, fromKey, toKey, before);
        this._dragFromPath = null;
      });
    }

    // Key / index label
    if (parentType === 'array') {
      const idx = document.createElement('span');
      idx.className = 'index-label';
      idx.textContent = String(key);
      row.appendChild(idx);
    } else if (parentType === 'object') {
      const keyCell = document.createElement('div');
      keyCell.className = 'key-input key-cell';
      keyCell.textContent = key;
      keyCell.contentEditable = 'true';
      keyCell.setAttribute('role', 'textbox');
      keyCell.setAttribute('aria-label', `Property name ${key}`);
      keyCell.dataset.focusPath = pathKey;
      keyCell.spellcheck = false;
      keyCell.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          keyCell.blur();
        }
      });
      keyCell.addEventListener('blur', () => this.renameKey(path, keyCell.textContent.trim()));
      row.appendChild(keyCell);
    } else {
      const rootLabel = document.createElement('span');
      rootLabel.className = 'index-label';
      rootLabel.textContent = '(root)';
      row.appendChild(rootLabel);
    }

    const colon = document.createElement('span');
    colon.className = 'colon';
    colon.textContent = ':';
    row.appendChild(colon);

    // Type selector
    const typeSelect = document.createElement('select');
    typeSelect.className = 'type-select';
    ['string', 'number', 'boolean', 'null', 'object', 'array'].forEach((t) => {
      const opt = document.createElement('option');
      opt.value = t;
      opt.textContent = t;
      if (t === type) opt.selected = true;
      typeSelect.appendChild(opt);
    });
    typeSelect.addEventListener('change', () => this.changeType(path, typeSelect.value));
    row.appendChild(typeSelect);

    // Value editor / container summary
    if (isContainer) {
      const summary = document.createElement('span');
      summary.className = 'container-summary';
      const count = type === 'array' ? value.length : Object.keys(value).length;
      summary.textContent = type === 'array' ? `[${count}]` : `{${count}}`;
      row.appendChild(summary);
    } else if (type === 'boolean') {
      const boolSelect = document.createElement('div');
      boolSelect.className = 'value-select type-boolean';
      boolSelect.dataset.focusPath = pathKey;
      boolSelect.innerHTML = `<span class="boolean-box">${value ? '☑' : '☐'}</span><span>${value}</span>`;
      boolSelect.title = 'Click to toggle';
      boolSelect.addEventListener('click', () => this.setValue(path, !value));
      row.appendChild(boolSelect);
    } else if (type === 'null') {
      const nullSpan = document.createElement('div');
      nullSpan.className = 'value-input type-null';
      nullSpan.textContent = 'null';
      row.appendChild(nullSpan);
    } else {
      const valueInput = document.createElement('div');
      valueInput.className = `value-input type-${type}`;
      valueInput.dataset.focusPath = pathKey;
      valueInput.contentEditable = 'true';
      valueInput.setAttribute('role', 'textbox');
      valueInput.setAttribute('aria-label', `Value for ${key ?? 'root'}`);
      valueInput.spellcheck = false;
      valueInput.textContent = value;
      const hint = ValueHints.timestamp(value);
      if (hint) valueInput.title = `${hint.local}\n${hint.iso} (${hint.source})`;
      const color = ValueHints.hexColor(value);
      if (color) {
        const swatch = document.createElement('span');
        swatch.className = 'color-swatch';
        swatch.style.backgroundColor = color;
        row.appendChild(swatch);
      }
      valueInput.addEventListener('keydown', (e) => {
        if (e.key === 'Enter') {
          e.preventDefault();
          valueInput.blur();
        }
      });
      valueInput.addEventListener('blur', () => {
        let v = valueInput.textContent;
        if (type === 'number') {
          v = v === '' ? 0 : Number(v);
          if (Number.isNaN(v)) v = 0;
        }
        this.setValue(path, v);
      });
      row.appendChild(valueInput);
      const url = ValueHints.httpUrl(value);
      if (url) {
        const link = document.createElement('a');
        link.className = 'value-link';
        link.href = url;
        link.target = '_blank';
        link.rel = 'noopener noreferrer';
        link.textContent = '\u2197';
        link.title = `Open ${url}`;
        row.appendChild(link);
      }
    }

    // Row actions
    const actions = document.createElement('span');
    actions.className = 'row-actions';
    if (isContainer) {
      const addBtn = document.createElement('button');
      addBtn.textContent = '+ Add';
      addBtn.title = type === 'array' ? 'Add item' : 'Add property';
      addBtn.addEventListener('click', () => this.addChild(path));
      actions.appendChild(addBtn);
    }
    if (path.length > 0) {
      const dupBtn = document.createElement('button');
      dupBtn.className = 'duplicate-btn';
      dupBtn.textContent = '\u2398';
      dupBtn.title = 'Duplicate';
      dupBtn.addEventListener('click', () => this.duplicateNode(path));
      actions.appendChild(dupBtn);

      const delBtn = document.createElement('button');
      delBtn.className = 'delete-btn';
      delBtn.textContent = '\u2715';
      delBtn.title = 'Delete';
      delBtn.addEventListener('click', () => this.deleteNode(path));
      actions.appendChild(delBtn);
    }
    row.appendChild(actions);

    wrapper.appendChild(row);

    // Children
    if (isContainer && isExpanded) {
      const childrenEl = document.createElement('div');
      childrenEl.className = 'children';
      const entries = type === 'array' ? value.map((v, i) => [i, v]) : Object.entries(value);
      for (const [k, v] of entries) {
        childrenEl.appendChild(this._renderNode(k, v, [...path, k], type, search));
      }
      wrapper.appendChild(childrenEl);
    }

    return wrapper;
  }
}
