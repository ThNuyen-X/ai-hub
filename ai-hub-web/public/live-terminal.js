(() => {
  let view = null;
  let assets;
  function loadScript(src) {
    return new Promise((resolve, reject) => { const script = document.createElement('script'); script.src = src; script.onload = resolve; script.onerror = () => { script.remove(); reject(new Error('Cannot load terminal assets')); }; document.head.appendChild(script); });
  }
  function loadAssets() {
    if (!assets) {
      const styles = new Promise((resolve, reject) => {
        if (document.getElementById('xtermStyles')?.sheet) { resolve(); return; }
        const link = document.createElement('link');
        link.id = 'xtermStyles';
        link.rel = 'stylesheet';
        link.href = '/terminal-assets/xterm.css';
        link.onload = resolve;
        link.onerror = () => { link.remove(); reject(new Error('Cannot load terminal styles')); };
        document.head.appendChild(link);
      });
      const scripts = (async () => {
        if (!window.Terminal) await loadScript('/terminal-assets/xterm.js');
        if (!window.FitAddon) await loadScript('/terminal-assets/fit.js');
      })();
      // Let both loads settle before allowing a retry, so they cannot overlap.
      assets = Promise.allSettled([styles, scripts]).then(results => {
        const failed = results.find(result => result.status === 'rejected');
        if (failed) { assets = null; throw failed.reason; }
      });
    }
    return assets;
  }
  function isAtBottom(term) {
    const buf = term?.buffer?.active;
    if (!buf) return true;
    return buf.viewportY >= buf.baseY - 1;
  }
  function extractText(term) {
    const buffer = term?.buffer?.active;
    if (!buffer) return '';
    const lines = [];
    for (let i = 0; i < buffer.length; i++) {
      const line = buffer.getLine(i);
      if (line) lines.push(line.translateToString(true));
    }
    while (lines.length > 1 && !lines[lines.length - 1]) lines.pop();
    return lines.join('\n');
  }
  function getText() {
    if (!view?.term) return null;
    return view.term.getSelection() || extractText(view.term);
  }
  function setAutoScroll(enabled) {
    if (!view?.term) return;
    view.followBottom = !!enabled;
    if (view.followBottom) view.term.scrollToBottom();
    view.syncScrollUi?.();
  }
  function close() {
    const old = view; view = null;
    if (!old) return;
    old.controller.abort(); old.stream?.close(); old.observer?.disconnect();
    cancelAnimationFrame(old.frame); cancelAnimationFrame(old.momentumFrame);
    old.term?.dispose(); old.host?.remove();
    if (old.hiddenFeed) document.getElementById('terminalLogsFeed')?.classList.remove('hidden');
  }
  async function open({ sessionId, command, show }) {
    close();
    const state = { controller: new AbortController(), frame: 0, momentumFrame: 0, followBottom: true, hasRenderedSnapshot: false, writing: false };
    view = state;
    try {
      const query = new URLSearchParams({ sessionId, ...(command ? { command } : {}) });
      const response = await fetch('/api/terminal/lookup?' + query, { signal: state.controller.signal });
      if (!response.ok) throw new Error('Live terminal unavailable');
      const data = await response.json();
      if (view !== state) return true;
      if (!data.terminalId) { view = null; return false; }
      await loadAssets();
      if (view !== state) return true;
      show();
      state.host = document.createElement('div');
      state.host.id = 'embeddedTerminal';
      state.host.style.cssText = 'flex:1;min-height:0;min-width:0;display:flex;flex-direction:column;background:#10151e;overflow:hidden';
      const toolbar = document.createElement('div');
      toolbar.style.cssText = 'display:flex;flex:none;gap:6px;align-items:center;background:#182230;color:#e2e8f0;font:12px Consolas,monospace;padding:6px 10px;border-bottom:1px solid #334155';
      const status = document.createElement('span'); status.style.cssText = 'flex:1;min-width:0;overflow:hidden;text-overflow:ellipsis;white-space:nowrap';
      status.textContent = 'PTY ' + data.pid + (data.running ? ' | Running' : ' | Exit ' + data.exitCode);
      status.title = data.command;
      const button = (label, color = '#e2e8f0', title = '') => {
        const el = document.createElement('button');
        el.type = 'button';
        el.textContent = label;
        if (title) el.title = title;
        el.style.cssText = `flex:none;min-height:26px;padding:2px 8px;border:1px solid #475569;border-radius:5px;background:#243244;color:${color};cursor:pointer`;
        return el;
      };
      const topBtn = button('↑ Top', '#cbd5e1', 'Cuộn lên đầu output (Home)');
      topBtn.onclick = () => {
        if (!state.term) return;
        cancelAnimationFrame(state.momentumFrame);
        state.followBottom = false;
        state.term.scrollToTop();
        state.syncScrollUi?.();
        window.syncTerminalAutoScrollButton?.(false);
      };
      const bottomBtn = button('↓ Bottom', '#34d399', 'Cuộn xuống cuối & bám theo log mới (End)');
      bottomBtn.onclick = () => {
        if (!state.term) return;
        cancelAnimationFrame(state.momentumFrame);
        state.followBottom = true;
        state.term.scrollToBottom();
        state.syncScrollUi?.();
        window.syncTerminalAutoScrollButton?.(true);
      };
      const copy = button('Copy', '#e2e8f0', 'Sao chép vùng chọn hoặc toàn bộ output'); copy.onclick = () => {
        navigator.clipboard.writeText(getText() || '').catch(() => {});
      };
      const stop = button('Stop', '#fda4af', 'Dừng tiến trình PTY đang chạy'); stop.disabled = !data.running;
      query.set('terminalId', data.terminalId);
      stop.onclick = async () => {
        if (stop.disabled || !confirm('Dung lenh dang chay? Thao tac nay co the ngat build/deploy.')) return;
        stop.disabled = true;
        try { const r = await fetch('/api/terminal/stop?' + query, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: '{}', signal: state.controller.signal }); if (!r.ok) throw new Error('Stop failed'); }
        catch (error) { if (view === state) { stop.disabled = false; status.textContent = error.message; } }
      };
      toolbar.append(status, topBtn, bottomBtn, copy, stop);
      const screen = document.createElement('div');
      screen.style.cssText = 'flex:1;min-height:0;min-width:0;overflow:hidden;margin:8px 10px;touch-action:none;overscroll-behavior:contain';
      state.host.append(toolbar, screen);
      document.getElementById('terminalLogsFeed').classList.add('hidden'); state.hiddenFeed = true;
      document.getElementById('terminalDrawer').appendChild(state.host);
      state.term = new Terminal({
        disableStdin: true, cursorBlink: false, scrollback: 10000, allowProposedApi: false,
        scrollSensitivity: 3.5, fastScrollSensitivity: 8,
        fontFamily: 'Consolas, "Liberation Mono", Menlo, monospace',
        fontSize: 13.5, lineHeight: 1.25, minimumContrastRatio: 4.5,
        theme: {
          background: '#10151e', foreground: '#e8edf5', selectionBackground: '#34557c',
          black: '#151d29', brightBlack: '#a0acc0', red: '#ff9a9e', green: '#8de4ad',
          yellow: '#f5d47a', blue: '#8abaff', magenta: '#e5a9f5', cyan: '#8bdcdd', white: '#dbe4f1'
        }
      });
      state.syncScrollUi = () => {
        const buf = state.term?.buffer?.active;
        if (!buf) return;
        const atBottom = isAtBottom(state.term);
        bottomBtn.style.color = (state.followBottom && atBottom) ? '#34d399' : '#fbbf24';
        bottomBtn.textContent = (!atBottom && buf.baseY > 0) ? `↓ Bottom (-${Math.max(1, buf.baseY - buf.viewportY)})` : '↓ Bottom';
      };
      const fit = new FitAddon.FitAddon(); state.term.loadAddon(fit); state.term.open(screen);
      // Establish the viewport dimensions before the first snapshot is rendered.
      if (screen.clientWidth && screen.clientHeight) fit.fit();
      state.term.onScroll(() => {
        if (view !== state || state.writing) return;
        const atBottom = isAtBottom(state.term);
        if (state.followBottom !== atBottom) {
          state.followBottom = atBottom;
          window.syncTerminalAutoScrollButton?.(atBottom);
        }
        state.syncScrollUi();
      });
      screen.addEventListener('wheel', (e) => {
        if (view !== state || !state.term) return;
        cancelAnimationFrame(state.momentumFrame);
        if (e.deltaY < 0 && state.followBottom) {
          state.followBottom = false;
          window.syncTerminalAutoScrollButton?.(false);
          state.syncScrollUi();
        } else if (e.deltaY > 0) {
          requestAnimationFrame(() => {
            if (view !== state || !state.term) return;
            if (isAtBottom(state.term) && !state.followBottom) {
              state.followBottom = true;
              window.syncTerminalAutoScrollButton?.(true);
            }
            state.syncScrollUi();
          });
        }
      }, { passive: true, capture: true });

      // Mobile / touchscreen swipe scrolling with momentum for xterm.js v6
      let touchActive = false;
      let touchLastY = 0;
      let touchLastTime = 0;
      let touchResidualY = 0;
      let touchVelocityY = 0;
      const getRowHeight = () => {
        const rowsEl = screen.querySelector('.xterm-rows');
        const count = state.term?.rows || 1;
        const h = rowsEl ? rowsEl.getBoundingClientRect().height / count : 0;
        return (h && Number.isFinite(h) && h > 4) ? h : 18;
      };
      const applyTouchDeltaPx = (deltaPx) => {
        if (!state.term) return false;
        touchResidualY += deltaPx;
        const rowH = getRowHeight();
        const lines = Math.trunc(touchResidualY / rowH);
        if (lines === 0) return false;
        touchResidualY -= lines * rowH;
        if (lines < 0 && state.followBottom) {
          state.followBottom = false;
          window.syncTerminalAutoScrollButton?.(false);
        }
        state.term.scrollLines(lines);
        const atBottom = isAtBottom(state.term);
        if (lines > 0 && atBottom && !state.followBottom) {
          state.followBottom = true;
          window.syncTerminalAutoScrollButton?.(true);
        }
        state.syncScrollUi();
        return true;
      };
      screen.addEventListener('touchstart', (e) => {
        if (view !== state || !state.term || !e.touches || e.touches.length !== 1) return;
        cancelAnimationFrame(state.momentumFrame);
        touchActive = true;
        touchLastY = e.touches[0].clientY;
        touchLastTime = performance.now();
        touchResidualY = 0;
        touchVelocityY = 0;
      }, { passive: true });
      screen.addEventListener('touchmove', (e) => {
        if (!touchActive || view !== state || !state.term || !e.touches || e.touches.length !== 1) return;
        const y = e.touches[0].clientY;
        const now = performance.now();
        const dy = touchLastY - y; // finger up (y decreases) -> dy > 0 -> scroll down; finger down -> dy < 0 -> scroll up
        const dt = Math.max(1, now - touchLastTime);
        touchLastY = y;
        touchLastTime = now;
        const instVel = dy / dt; // px per ms
        touchVelocityY = touchVelocityY * 0.6 + instVel * 0.4;
        applyTouchDeltaPx(dy);
        if (e.cancelable) e.preventDefault();
      }, { passive: false });
      const finishTouch = () => {
        if (!touchActive) return;
        touchActive = false;
        if (view !== state || !state.term || Math.abs(touchVelocityY) < 0.15) return;
        let lastFrameTime = performance.now();
        const step = (now) => {
          if (view !== state || !state.term || touchActive) return;
          const dt = Math.min(48, Math.max(1, now - lastFrameTime));
          lastFrameTime = now;
          const deltaPx = touchVelocityY * dt;
          applyTouchDeltaPx(deltaPx);
          touchVelocityY *= Math.pow(0.94, dt / 16);
          const buf = state.term.buffer?.active;
          const hitEdge = buf && ((touchVelocityY < 0 && buf.viewportY <= 0) || (touchVelocityY > 0 && buf.viewportY >= buf.baseY));
          if (Math.abs(touchVelocityY) >= 0.08 && !hitEdge) {
            state.momentumFrame = requestAnimationFrame(step);
          }
        };
        state.momentumFrame = requestAnimationFrame(step);
      };
      screen.addEventListener('touchend', finishTouch, { passive: true });
      screen.addEventListener('touchcancel', finishTouch, { passive: true });

      const writePreservingViewport = (text, isReset = false) => {
        if (!state.term) return;
        const buf = state.term.buffer.active;
        const shouldFollow = state.followBottom && (!state.hasRenderedSnapshot || isAtBottom(state.term));
        const savedY = buf ? buf.viewportY : 0;
        state.writing = true;
        if (isReset) state.term.reset();
        state.term.write(text, () => {
          state.writing = false;
          if (view !== state || !state.term) return;
          state.hasRenderedSnapshot = true;
          if (shouldFollow) {
            state.term.scrollToBottom();
          } else {
            const maxLine = state.term.buffer.active?.baseY ?? 0;
            state.term.scrollToLine(Math.min(savedY, maxLine));
          }
          state.syncScrollUi();
        });
      };
      state.observer = new ResizeObserver(() => {
        cancelAnimationFrame(state.frame);
        state.frame = requestAnimationFrame(() => {
          if (view !== state || !screen.clientWidth || !screen.clientHeight) return;
          const buf = state.term?.buffer?.active;
          const shouldFollow = state.followBottom && isAtBottom(state.term);
          const savedY = buf ? buf.viewportY : 0;
          fit.fit();
          if (shouldFollow) state.term.scrollToBottom();
          else state.term.scrollToLine(Math.min(savedY, state.term.buffer.active?.baseY ?? 0));
          state.syncScrollUi();
        });
      });
      state.term.onResize(size => {
        if (!stop.disabled && view === state) fetch('/api/terminal/resize?' + query, { method: 'POST', headers: { 'Content-Type': 'application/json' }, body: JSON.stringify(size), signal: state.controller.signal }).catch(() => {});
      });
      state.observer.observe(screen);
      state.stream = new EventSource('/api/terminal/stream?' + query);
      state.stream.addEventListener('snapshot', e => {
        if (view !== state) return;
        const snapshot = JSON.parse(e.data);
        writePreservingViewport(snapshot.text, true);
        status.textContent = 'PTY ' + snapshot.pid + (snapshot.running ? ' | Running | View only' : ' | Exit ' + snapshot.exitCode);
        stop.disabled = !snapshot.running;
        if (!snapshot.running) state.stream.close();
      });
      state.stream.addEventListener('data', e => {
        if (view === state) writePreservingViewport(JSON.parse(e.data).text, false);
      });
      state.stream.addEventListener('exit', e => {
        if (view !== state) return;
        const exit = JSON.parse(e.data); status.textContent = 'PTY ' + data.pid + ' | Exit ' + exit.exitCode + (exit.reason ? ' | ' + exit.reason : '');
        stop.disabled = true; state.stream.close();
      });
      state.stream.onerror = () => { if (view === state) status.textContent = 'Reconnecting to PTY ' + data.pid + '...'; };
      return true;
    } catch (error) {
      const current = view === state;
      if (current) close();
      if (current && error.name !== 'AbortError') {
        console.warn('[Terminal]', error.message);
        show();
        const message = document.createElement('div');
        message.style.cssText = 'padding:12px;color:#fb7185';
        message.textContent = 'Cannot attach live terminal: ' + error.message + '. Close and reopen to retry.';
        document.getElementById('terminalDrawer').appendChild(message);
        view = { controller: new AbortController(), host: message };
      }
      return true;
    }
  }
  window.HubLiveTerminal = { open, close, getText, setAutoScroll };
  window.addEventListener('pagehide', close);
})();
