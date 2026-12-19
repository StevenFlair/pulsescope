'use strict';

/**
 * 串口连接与固件握手抽象层 (LightCarSerial)
 * 自动适配 Electron 直连串口 (window.LightCarDesktop) 与浏览器 Web Serial API。
 */
globalThis.LightCarSerial = (() => {
  const byId = id => document.getElementById(id);

  function createManager(ctx) {
    const { state, telemetry, terminal, desktopBridge, message, repaint, stopRemote, onLineSample, onResetScope, emit } = ctx;

    function command(link, verb, value, timeout = 220, logTx = true) {
      if (!link || link.closing) return Promise.resolve('CLOSED');
      state.sequence = (state.sequence + 1) & 0xffff;
      const sequence = state.sequence;
      const raw = `${verb},${sequence}${value === undefined ? '' : `,${value}`}`;
      if (logTx) terminal.append('tx', raw, 'cmd');
      const data = new TextEncoder().encode(`${raw}\n`);
      return new Promise(resolve => {
        const finish = code => {
          clearTimeout(timer);
          link.pending.delete(sequence);
          resolve(code);
        };
        const timer = setTimeout(() => finish('TIMEOUT'), timeout);
        link.pending.set(sequence, finish);
        link.writes = link.writes.then(async () => {
          if (!link.closing && link.pending.has(sequence)) await link.writer.write(data);
        }).catch(() => finish('WRITE'));
      });
    }

    function acceptLine(link, line) {
      if (state.link !== link || link.closing || !line) return;
      link.lastLine = line;
      if (line.startsWith('ros:')) link.sawRos = true;

      const reply = telemetry.parseReply(line);
      if (reply) {
        terminal.append('rx', line, 'cmd');
        link.pending.get(reply.sequence)?.(reply.code);
        if (terminal.state.open) repaint();
        return;
      }

      if (line === 'key:short') {
        terminal.append('rx', line, 'other');
        message('收到 USER 短按，查看板端目标和实际 PWM。');
      } else if (line === 'key:long') {
        terminal.append('rx', line, 'other');
        if (state.armed || state.arming) void stopRemote('USER 长按已结束网页控制。');
        else message('收到 USER 长按停车。');
      }

      const sample = telemetry.parsePiLine(line);
      if (!sample) {
        const imu = telemetry.parseImuLine?.(line);
        if (imu) {
          terminal.append('rx', line, 'other');
          ctx.onImuSample?.(imu);
          return;
        }
        if (line !== 'key:short' && line !== 'key:long') {
          terminal.append('rx', line, 'other');
          if (terminal.state.open) repaint();
        }
        return;
      }

      terminal.append('rx', line, 'pi');
      link.piFrames++;
      onLineSample(sample);
    }

    async function probeFirmware(link) {
      if (state.link !== link || link.closing || link.probing || state.supportedFirmware || performance.now() < link.nextProbe) return;
      link.probing = true;
      const reply = await command(link, 'HELLO', undefined, 500);
      if (state.link !== link || link.closing) return;
      if (reply === 'READY') {
        const caps = await command(link, 'CAPS', undefined, 500);
        if (state.link !== link || link.closing) return;
        state.pwmFirmware = caps === 'PWM';
        link.steering = state.pwmFirmware && (await command(link, 'STEER', undefined, 500)) === 'READY';
        if (state.link !== link || link.closing) return;
      }
      link.probing = false;
      link.nextProbe = performance.now() + 850;
      state.supportedFirmware = reply === 'READY';

      if (state.supportedFirmware) {
        message(
          !state.pwmFirmware ? '当前固件支持速度 PI。烧录新版后可使用 PWM 试转和极速标定。'
            : link.piFrames ? '串口和固件握手成功。架空车轮后可启用网页控制。' : '固件握手成功，等待轮速遥测。',
          'ok',
        );
      } else if (link.sawRos) {
        message('收到 ros: 日志。请切到按键 PI 模式后重新构建并烧录。', 'error');
      } else if (link.piFrames) {
        message('已收到 PI 数据，正在等网页控制握手。');
      } else if (link.rxBytes) {
        message('已收到串口字节，但还没读到完整 PI 帧。可展开下方串口监视器查看。');
      } else {
        message('串口已打开，板端还没发数据。确认连接 CH9102（COM7），保持电机失能并按一下板上的 RESET。');
      }
      repaint();
    }

    async function closeLink(link, status) {
      if (!link || link.closing) return;
      link.closing = true;
      ctx.resetControlOnClose();
      for (const finish of link.pending.values()) finish('CLOSED');

      if (link.isDesktop) {
        for (const unsub of link.unsubs || []) unsub();
        await desktopBridge.closePort().catch(() => {});
      } else {
        await link.reader.cancel().catch(() => {});
        link.reader.releaseLock();
        link.writer.releaseLock();
        await link.port.close().catch(() => {});
      }

      if (state.link === link) {
        state.link = null;
        state.supportedFirmware = false;
        state.pwmFirmware = false;
        terminal.append('sys', status, 'cmd');
        message(status);
        emit('disconnect', { status });
        repaint();
      }
    }

    async function readLoop(link) {
      const decoder = new TextDecoder();
      const onText = telemetry.createLineReader(line => acceptLine(link, line));
      try {
        while (!link.closing) {
          const { value, done } = await link.reader.read();
          if (done) break;
          link.rxBytes += value.byteLength;
          onText(decoder.decode(value, { stream: true }));
        }
      } catch {
        // 设备拔出时读流可能失败，统一由关闭流程释放资源。
      } finally {
        if (!link.closing) void closeLink(link, '串口连接丢失，固件会撤销网页目标。');
      }
    }

    async function refreshDesktopPorts(preferredPath) {
      if (!desktopBridge) return [];
      const ports = await desktopBridge.listPorts().catch(() => []);
      const select = byId('portSelect');
      select.innerHTML = '';
      if (!ports.length) {
        const opt = document.createElement('option');
        opt.value = '';
        opt.textContent = '未检测到串口设备';
        select.appendChild(opt);
        return ports;
      }
      let matchedPath = '';
      for (const p of ports) {
        const opt = document.createElement('option');
        opt.value = p.path;
        const label = [p.path, p.friendlyName || p.manufacturer].filter(Boolean).join(' · ');
        opt.textContent = label;
        select.appendChild(opt);
        if (preferredPath && p.path === preferredPath) matchedPath = p.path;
      }
      const isBtPort = p => /蓝牙|bluetooth/i.test(`${p.friendlyName || ''} ${p.manufacturer || ''}`);
      const isUsbUart = p => /ch9102|ch340|wch|cp210|ftdi|usb/i.test(`${p.friendlyName || ''} ${p.manufacturer || ''}`) && !isBtPort(p);
      if (!matchedPath) {
        const usbMatch = ports.find(isUsbUart) || ports.find(p => !isBtPort(p));
        matchedPath = usbMatch?.path || ports[0].path;
      }
      select.value = matchedPath;
      return ports;
    }

    async function connectDesktopPort(explicitPath) {
      let targetPath = explicitPath || byId('portSelect').value;
      if (!targetPath) {
        await refreshDesktopPorts();
        targetPath = byId('portSelect').value;
      }
      if (!targetPath) {
        message('未检测到可用串口，请插入 USB 后点击刷新。', 'error');
        return;
      }
      state.opening = true;
      repaint();
      try {
        const opened = await desktopBridge.openPort(targetPath, 115200);
        const usbId = opened.usbId || targetPath;
        const decoder = new TextDecoder();
        const link = {
          isDesktop: true, portPath: targetPath,
          writer: { write: data => desktopBridge.writePort(data) },
          writes: Promise.resolve(), pending: new Map(), closing: false, usbId,
          rxBytes: 0, piFrames: 0, lastLine: '', sawRos: false, probing: false, nextProbe: performance.now() + 200,
          unsubs: [],
        };
        const onText = telemetry.createLineReader(line => acceptLine(link, line));
        link.unsubs.push(
          desktopBridge.onData(chunk => {
            if (state.link !== link || link.closing) return;
            const bytes = chunk instanceof Uint8Array ? chunk : new Uint8Array(chunk);
            link.rxBytes += bytes.byteLength;
            onText(decoder.decode(bytes, { stream: true }));
          }),
          desktopBridge.onClosed(() => {
            if (!link.closing) void closeLink(link, '串口连接已断开，固件会撤销网页目标。');
          }),
          desktopBridge.onError(errMsg => {
            if (!link.closing) void closeLink(link, `串口异常：${errMsg || '连接中断'}`);
          }),
        );
        state.link = link;
        state.history = [];
        state.importName = '';
        state.latestAt = -Infinity;
        state.supportedFirmware = false;
        state.pwmFirmware = false;
        state.opening = false;
        onResetScope();
        void desktopBridge.setPrefs({ lastPortPath: targetPath });
        terminal.append('sys', `已直连 ${targetPath} (${usbId}, 115200 8N1)`, 'cmd');
        message(`已直连 ${targetPath}，正在等待板端数据和握手。`);
        emit('connect', { path: targetPath, usbId });
        repaint();
      } catch (error) {
        message(`无法打开 ${targetPath}：${error?.message || '端口可能被 SerialWeb / VOFA+ 占用'}`, 'error');
      } finally {
        state.opening = false;
        repaint();
      }
    }

    async function connect() {
      if (state.opening) return;
      if (state.link) {
        await stopRemote('网页控制已结束。');
        await closeLink(state.link, '串口已断开。');
        return;
      }
      if (desktopBridge) {
        await connectDesktopPort();
        return;
      }
      if (!navigator.serial) {
        message('当前环境不支持 Web Serial API。请用桌面版或 Chrome / Edge 打开。', 'error');
        return;
      }
      state.opening = true;
      repaint();
      let port;
      try {
        port = await navigator.serial.requestPort();
        await port.open({ baudRate: 115200, dataBits: 8, stopBits: 1, parity: 'none', flowControl: 'none' });
        if (typeof port.setSignals === 'function') {
          await port.setSignals({ dataTerminalReady: false, requestToSend: false, break: false }).catch(() => {});
        }
        const info = port.getInfo?.() ?? {};
        const usbId = info.usbVendorId && info.usbProductId
          ? `USB ${info.usbVendorId.toString(16).padStart(4, '0')}:${info.usbProductId.toString(16).padStart(4, '0')}`.toUpperCase() : '';
        const link = {
          port, reader: port.readable.getReader(), writer: port.writable.getWriter(),
          writes: Promise.resolve(), pending: new Map(), closing: false, usbId,
          rxBytes: 0, piFrames: 0, lastLine: '', sawRos: false, probing: false, nextProbe: performance.now() + 200,
        };
        state.link = link;
        state.history = [];
        state.importName = '';
        state.latestAt = -Infinity;
        state.supportedFirmware = false;
        state.pwmFirmware = false;
        state.opening = false;
        onResetScope();
        terminal.append('sys', `已打开 ${usbId || 'USB 串口'} (115200 8N1)`, 'cmd');
        message('串口已打开，正在等待板端数据和握手。');
        emit('connect', { usbId });
        repaint();
        void readLoop(link);
      } catch (error) {
        if (port) await port.close().catch(() => {});
        message(error.name === 'NotFoundError' ? '串口选择已取消。' : '连接失败。请释放 SerialWeb 或 VOFA+ 占用的串口。', 'error');
      } finally {
        state.opening = false;
        repaint();
      }
    }

    async function initDesktop() {
      if (!desktopBridge?.isDesktop) return;
      document.documentElement.classList.add('is-desktop');
      byId('desktopSerialBar').hidden = false;
      const prefs = await desktopBridge.getPrefs().catch(() => ({}));
      byId('autoConnectCheck').checked = Boolean(prefs.autoConnect);
      byId('refreshPorts').addEventListener('click', () => {
        void refreshDesktopPorts(byId('portSelect').value);
      });
      byId('portSelect').addEventListener('change', event => {
        void desktopBridge.setPrefs({ lastPortPath: event.target.value });
      });
      byId('autoConnectCheck').addEventListener('change', event => {
        void desktopBridge.setPrefs({ autoConnect: event.target.checked });
      });
      const ports = await refreshDesktopPorts(prefs.lastPortPath);
      const selectedPort = ports.find(p => p.path === byId('portSelect').value);
      const isSafeAutoTarget = selectedPort && (
        (prefs.lastPortPath && selectedPort.path === prefs.lastPortPath) ||
        (/ch9102|ch340|wch|cp210|ftdi/i.test(`${selectedPort.friendlyName || ''} ${selectedPort.manufacturer || ''}`) &&
          !/蓝牙|bluetooth/i.test(`${selectedPort.friendlyName || ''} ${selectedPort.manufacturer || ''}`))
      );
      if (prefs.autoConnect && isSafeAutoTarget) {
        setTimeout(() => {
          if (!state.link && !state.opening) void connectDesktopPort(selectedPort.path);
        }, 220);
      }
    }

    return { command, probeFirmware, connect, closeLink, initDesktop };
  }

  return { createManager };
})();
