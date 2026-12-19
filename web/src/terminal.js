'use strict';

/**
 * VOFA+ 底部可折叠串口监视器模块 (LightCarTerminal)
 */
globalThis.LightCarTerminal = (() => {
  const byId = id => document.getElementById(id);

  const state = {
    open: false,
    filter: 'all',
    autoScroll: true,
    entries: [],
    dirty: false,
    maxEntries: 240,
  };

  function append(dir, text, kind = 'other') {
    const now = new Date();
    const ts = `${String(now.getHours()).padStart(2, '0')}:${String(now.getMinutes()).padStart(2, '0')}:${String(now.getSeconds()).padStart(2, '0')}.${String(now.getMilliseconds()).padStart(3, '0')}`;
    state.entries.push({ ts, dir, kind, text });
    if (state.entries.length > state.maxEntries) {
      state.entries.splice(0, state.entries.length - state.maxEntries);
    }
    state.dirty = true;
  }

  function render() {
    if (!state.open || !state.dirty) return;
    state.dirty = false;
    const container = byId('terminalLog');
    const filtered = state.entries.filter(item => state.filter === 'all' || item.kind === state.filter);
    if (!filtered.length) {
      container.innerHTML = '<div class="terminal-empty">当前过滤条件下暂无串口报文…</div>';
      return;
    }
    const frag = document.createDocumentFragment();
    for (const item of filtered) {
      const row = document.createElement('div');
      row.className = 'log-line';
      row.dataset.dir = item.dir;
      const tsSpan = document.createElement('span');
      tsSpan.className = 'log-ts';
      tsSpan.textContent = item.ts;
      const dirSpan = document.createElement('span');
      dirSpan.className = 'log-dir';
      dirSpan.textContent = item.dir === 'tx' ? 'TX →' : item.dir === 'rx' ? 'RX ←' : 'SYS';
      const txtSpan = document.createElement('span');
      txtSpan.className = 'log-text';
      txtSpan.textContent = item.text;
      row.append(tsSpan, dirSpan, txtSpan);
      frag.appendChild(row);
    }
    container.replaceChildren(frag);
    if (state.autoScroll) {
      container.scrollTop = container.scrollHeight;
    }
  }

  function bindEvents({ onSendCommand }) {
    const filterButtons = [...document.querySelectorAll('.filter-btn[data-filter]')];
    const quickCmdButtons = [...document.querySelectorAll('.quick-cmd[data-cmd]')];

    byId('toggleDrawer').addEventListener('click', () => {
      state.open = !state.open;
      byId('serialDrawer').dataset.open = String(state.open);
      byId('toggleDrawer').setAttribute('aria-expanded', String(state.open));
      if (state.open) {
        state.dirty = true;
        render();
      }
    });

    filterButtons.forEach(btn => {
      btn.addEventListener('click', () => {
        state.filter = btn.dataset.filter;
        filterButtons.forEach(b => b.classList.toggle('active', b === btn));
        state.dirty = true;
        render();
      });
    });

    byId('terminalAutoScroll').addEventListener('click', () => {
      state.autoScroll = !state.autoScroll;
      byId('terminalAutoScroll').classList.toggle('active', state.autoScroll);
      byId('terminalAutoScroll').setAttribute('aria-pressed', String(state.autoScroll));
    });

    byId('terminalClear').addEventListener('click', () => {
      state.entries = [];
      state.dirty = true;
      render();
    });

    quickCmdButtons.forEach(btn => {
      btn.addEventListener('click', () => onSendCommand(btn.dataset.cmd));
    });

    byId('terminalForm').addEventListener('submit', event => {
      event.preventDefault();
      const input = byId('rawCommandInput');
      const raw = input.value.trim();
      if (!raw) return;
      input.value = '';
      const parts = raw.split(',').map(s => s.trim());
      const verb = parts[0];
      const val = parts.length > 1 ? parts.slice(1).join(',') : undefined;
      onSendCommand(verb, val);
    });
  }

  return { state, append, render, bindEvents };
})();
