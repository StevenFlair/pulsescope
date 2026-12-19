'use strict';

/**
 * LightCar Studio 主入口：状态汇总、控制面板交互、录制导出与插件 API (window.LightCarStudio)
 */
(() => {
  const telemetry = globalThis.LightCarTelemetry;
  const scopeMgr = globalThis.LightCarScope;
  const terminal = globalThis.LightCarTerminal;
  const demo = globalThis.LightCarDemo;
  const serialFactory = globalThis.LightCarSerial;
  const desktopBridge = globalThis.LightCarDesktop ?? null;

  const byId = id => document.getElementById(id);
  const speedButtons = [...document.querySelectorAll('[data-speed]')];
  const steerButtons = [...document.querySelectorAll('[data-steer]')];
  const modeButtons = [...document.querySelectorAll('.seg-btn[data-mode]')];
  const themeButtons = [...document.querySelectorAll('.theme-btn[data-theme-val]')];

  const defaultSpeedLimit = 331100;
  const calibrationKey = 'lightcar-speed-at-9500-v2';
  const themeKey = 'lightcar-theme-v1';

  const errors = {
    DISABLED: '电机使能关闭，打开使能后再启用网页控制。',
    FAULT: '编码器故障已锁存。检查轮子，再长按 USER 松手清除。',
    LOCAL: '本地按键正在控制电机。长按 USER 停车后再切换。',
    DISARMED: '板端已退出网页控制。确认停车后可重新启用。',
    RANGE: '目标超出板端允许范围。',
    STALE: '指令到达过晚。确认连接后重新启用。',
    INVALID: '板端拒绝了这条指令。',
  };
  const faultNames = ['正常', 'A 路故障', 'B 路故障', 'A/B 故障'];

  function readCalibration() {
    try {
      const saved = JSON.parse(localStorage.getItem(calibrationKey));
      if (Number.isInteger(saved?.top) && saved.top >= 50 && saved.top <= telemetry.measurableSpeedLimit) return saved;
    } catch { /* ignore */ }
    return null;
  }

  const state = {
    link: null, opening: false, supportedFirmware: false, armed: false, arming: false,
    stopping: false, controlVersion: 0, desired: 0, steering: 0, transmittedAt: -Infinity,
    sendingControl: false, sequence: Math.floor(Math.random() * 65536),
    latestAt: -Infinity, history: [], recording: null, saved: [], importName: '',
    pwmFirmware: false, mode: 'pwm', lastSent: null, calibration: readCalibration(),
    imu: null, imuAt: -Infinity,
  };

  let redrawPending = false;
  const studioListeners = new Map();

  function emitStudioEvent(event, payload) {
    const set = studioListeners.get(event);
    if (!set) return;
    for (const fn of set) {
      try { fn(payload); } catch { /* ignore plugin errors */ }
    }
  }

  function message(text, tone = 'info') {
    const el = byId('statusMessage');
    el.textContent = text;
    el.dataset.tone = tone;
  }

  function applyTheme(theme, persist = true) {
    document.documentElement.dataset.theme = theme;
    themeButtons.forEach(btn => {
      btn.setAttribute('aria-pressed', String(btn.dataset.themeVal === theme));
    });
    desktopBridge?.setThemeOverlay?.(theme);
    if (persist) {
      try { localStorage.setItem(themeKey, theme); } catch { /* ignore */ }
    }
    repaint();
  }

  function initTheme() {
    let saved = 'dark';
    try {
      const val = localStorage.getItem(themeKey);
      if (val === 'light' || val === 'dark') saved = val;
    } catch { /* ignore */ }
    applyTheme(saved, false);
  }

  function controlBounds() {
    return state.mode === 'pwm'
      ? { min: 6000, max: 10000, step: 100, unit: 'PWM' }
      : { min: 0, max: state.calibration?.top ?? defaultSpeedLimit, step: 50, unit: 'count/s' };
  }

  function updateSliderFill(slider) {
    const min = Number(slider.min) || 0;
    const max = Number(slider.max) || 100;
    const val = Number(slider.value) || min;
    const pct = max > min ? Math.max(0, Math.min(100, ((val - min) / (max - min)) * 100)) : 0;
    slider.style.setProperty('--pct', `${pct.toFixed(2)}%`);
  }

  function setDraft(value) {
    const { min, max, step } = controlBounds();
    const numeric = Number(value);
    if (!Number.isFinite(numeric)) return state.desired;
    const target = numeric === 0 ? 0 : Math.min(max, Math.max(min, Math.round(numeric / step) * step));
    const rangeEl = byId('speedRange');
    rangeEl.value = Math.max(min, target);
    updateSliderFill(rangeEl);
    byId('speedValue').value = target === 0 && min > 0 ? '' : target;
    return target;
  }

  function configureControls() {
    const { min, max, step, unit } = controlBounds();
    for (const id of ['speedRange', 'speedValue']) {
      const control = byId(id);
      control.min = min;
      control.max = max;
      control.step = step;
    }
    byId('speedValue').setAttribute('aria-label', `网页设定，${unit}`);
    byId('outputUnit').textContent = unit;
    byId('outputLabel').textContent = state.mode === 'pwm' ? '板端输出' : '板端目标';
    byId('rangeMin').textContent = min;
    byId('rangeMax').textContent = `${max} ${unit}`;
    const presets = state.mode === 'pwm' ? [6000, 9500, 10000] : [Math.min(60000, max), Math.min(150000, max), max];
    speedButtons.forEach((button, index) => {
      button.dataset.speed = presets[index];
      button.textContent = presets[index];
    });
    setDraft(state.desired);
  }

  function freshTelemetry() {
    return performance.now() - state.latestAt < 400;
  }

  function updateChassisIndicator(sample) {
    const deg = (state.steering / 100) * 24;
    const leftWheel = byId('frontWheelLeft');
    const rightWheel = byId('frontWheelRight');
    if (leftWheel && rightWheel) {
      leftWheel.setAttribute('transform', `translate(56, 12) rotate(${deg.toFixed(1)})`);
      rightWheel.setAttribute('transform', `translate(56, 32) rotate(${deg.toFixed(1)})`);
    }
    const rearA = document.querySelector('.chassis-wheel.rear-a');
    const rearB = document.querySelector('.chassis-wheel.rear-b');
    if (rearA && rearB) {
      rearA.classList.toggle('active', Boolean(sample && sample.pwm_a > 0));
      rearB.classList.toggle('active', Boolean(sample && sample.pwm_b > 0));
    }
  }

  function updateImuPanel(live) {
    const imu = state.imu;
    const fresh = imu && (live ? (performance.now() - state.imuAt < 1000) : true);
    const pill = byId('imuPill');
    const tabTag = byId('imuTabTag');
    const badge = byId('imuBadge');
    const needle = byId('imuNeedle');
    const chipNames = { 0: '未识别', 1: 'MPU6050', 2: 'ICM20602', 3: 'ICM42688' };

    byId('imuZero').disabled = !live || !state.supportedFirmware;

    if (!imu || !fresh) {
      pill.textContent = '—';
      tabTag.textContent = '—';
      badge.textContent = '等待数据';
      badge.dataset.state = 'off';
      byId('imuYaw').textContent = '—';
      byId('imuGz').textContent = '—';
      byId('imuAz').textContent = '—';
      byId('imuAxy').textContent = '—';
      byId('imuChip').textContent = '—';
      byId('imuOdom').textContent = '—';
      needle?.setAttribute('transform', 'rotate(0 22 22)');
      return;
    }

    const yawText = `${imu.yaw_deg.toFixed(1)}°`;
    pill.textContent = imu.online ? yawText : '离线';
    tabTag.textContent = imu.online ? yawText : '离线';
    badge.textContent = !imu.online ? '传感器离线' : imu.calibrated ? (live ? '已就绪' : '示例姿态') : '零偏标定中';
    badge.dataset.state = !imu.online ? 'err' : imu.calibrated ? 'ok' : 'cal';
    byId('imuYaw').textContent = yawText;
    byId('imuGz').textContent = `${imu.gz_dps.toFixed(1)} °/s`;
    byId('imuAz').textContent = `${imu.az_mps2.toFixed(2)} m/s²`;
    byId('imuAxy').textContent = `${imu.ax_mps2.toFixed(2)} / ${imu.ay_mps2.toFixed(2)}`;
    byId('imuChip').textContent = chipNames[imu.chip] ?? `ID:${imu.chip}`;
    byId('imuOdom').textContent = `${imu.odom_x_m.toFixed(2)}, ${imu.odom_y_m.toFixed(2)} m`;
    needle?.setAttribute('transform', `rotate(${(-imu.yaw_deg).toFixed(1)} 22 22)`);
  }

  function showSerialDiagnostics() {
    const link = state.link;
    byId('rxCount').textContent = link ? `${link.rxBytes} B · ${link.piFrames} 帧` : '0 B';
    byId('serialInfo').textContent = link
      ? `${link.usbId || 'USB 串口'} · 115200 8N1`
      : state.importName ? `离线回放 · ${state.importName}` : '未连接 · 115200 8N1';
    byId('handshakeInfo').textContent = link
      ? (state.supportedFirmware ? '握手成功' : '等待握手')
      : (state.history.length ? `${state.history.length} 帧就绪` : '等待连接');
    terminal.render();
  }

  function paint() {
    redrawPending = false;
    const live = !!state.link;
    const sample = state.history.at(-1);

    const connection = byId('connectionState');
    connection.dataset.state = live ? (freshTelemetry() ? 'live' : 'pending') : 'off';
    connection.textContent = live ? (freshTelemetry() ? '串口已连接' : '等待板端数据') : '串口未连接';

    byId('connect').disabled = state.opening;
    byId('connect').textContent = state.opening ? '正在连接…' : live ? '断开串口' : '连接串口';
    if (desktopBridge) {
      byId('portSelect').disabled = live || state.opening;
      byId('refreshPorts').disabled = live || state.opening;
    }

    byId('controlState').textContent = state.arming ? '等待确认'
      : state.armed ? '网页控制'
      : state.importName ? '回放分析' : '本地按键';

    const modeLocked = state.armed || state.arming || state.stopping;
    byId('driveMode').disabled = modeLocked;
    modeButtons.forEach(btn => {
      btn.disabled = modeLocked;
      const active = btn.dataset.mode === state.mode;
      btn.classList.toggle('active', active);
      btn.setAttribute('aria-pressed', String(active));
    });

    byId('arm').disabled = !live || !state.supportedFirmware || !freshTelemetry() ||
      (state.mode === 'pwm' && !state.pwmFirmware) || !sample?.enable || !!sample?.fault ||
      sample?.target_cps !== 0 || sample?.pwm_a !== 0 || sample?.pwm_b !== 0 || state.armed || state.arming || state.stopping;
    byId('stop').disabled = !live || (!state.armed && !state.arming);

    const canSteer = state.armed && state.link?.steering;
    byId('steerRange').disabled = !canSteer;
    byId('steerRange').value = state.steering;
    byId('steerValue').textContent = state.steering === 0 ? '0%' :
      `${state.steering < 0 ? '左' : '右'} ${Math.abs(state.steering)}%`;
    byId('steerRange').setAttribute('aria-valuetext', byId('steerValue').textContent);
    steerButtons.forEach(button => { button.disabled = !canSteer; });
    byId('steerUnsupported').hidden = !state.supportedFirmware || !!state.link?.steering;

    byId('speedRange').disabled = !state.armed;
    byId('speedValue').disabled = !state.armed;
    byId('speedDec').disabled = !state.armed;
    byId('speedInc').disabled = !state.armed;
    speedButtons.forEach(button => { button.disabled = !state.armed; });

    byId('demoLoad').disabled = live || state.opening || state.recording !== null;
    byId('openLog').disabled = live || state.opening || state.recording !== null;

    const recordBtn = byId('record');
    recordBtn.disabled = !live || !sample;
    recordBtn.textContent = state.recording ? '停止录制' : '开始录制';
    recordBtn.classList.toggle('recording', Boolean(state.recording));
    byId('recDot').hidden = !state.recording;

    const recorded = state.recording ?? state.saved;
    byId('export').disabled = !recorded.length;
    byId('recordCount').textContent = `${recorded.length} 帧`;
    byId('recordTime').textContent = recorded.length ? `${((recorded.at(-1).elapsed - recorded[0].elapsed) / 1000).toFixed(2)} s` : '—';

    byId('boardTarget').textContent = !sample ? '—' : state.mode === 'speed' ? sample.target_cps :
      sample.pwm_a === sample.pwm_b ? sample.pwm_a : '—';
    byId('miniWheelA').textContent = sample ? `${sample.speed_a_cps}` : '—';
    byId('miniWheelB').textContent = sample ? `${sample.speed_b_cps}` : '—';
    updateChassisIndicator(sample);

    const calibration = state.armed && state.mode === 'pwm' ? telemetry.calibrateAt9500(state.history) : null;
    byId('calibrate').disabled = !calibration || !freshTelemetry();
    byId('topSpeed').textContent = `${state.calibration?.top ?? defaultSpeedLimit} count/s`;
    byId('calibrationHint').textContent = calibration
      ? `9500 PWM 实测 · A ${calibration.a} / B ${calibration.b} count/s。`
      : state.calibration ? `已标定 · A ${state.calibration.a} / B ${state.calibration.b} count/s。`
      : '两轮实际输出 9500 PWM 持续 2 秒后可标定。';

    const fields = {
      legendTarget: 'target_cps', legendSpeedA: 'speed_a_cps', legendSpeedB: 'speed_b_cps',
      kpA: 'kp_a', kiA: 'ki_a', kpB: 'kp_b', kiB: 'ki_b', iA: 'i_a', iB: 'i_b',
      ffPwm: 'ff_pwm', maxPwm: 'pwm_max', legendPwmA: 'pwm_a', legendPwmB: 'pwm_b',
    };
    for (const [id, field] of Object.entries(fields)) {
      const value = sample?.[field];
      byId(id).textContent = value === undefined ? '—' : id.startsWith('legendPwm') ? `${(value / 100).toFixed(0)}%` : String(value);
    }

    byId('enableState').textContent = sample ? (sample.enable ? '已开启' : '关闭') : '—';
    byId('faultState').textContent = sample ? faultNames[sample.fault] : '—';
    byId('faultState').dataset.alert = Boolean(sample?.fault);
    byId('sampleState').textContent = sample ? (live && freshTelemetry() ? '实时' : live ? '暂停' : '离线分析') : '—';

    const canRawTx = live && !state.link?.closing;
    document.querySelectorAll('.quick-cmd[data-cmd]').forEach(btn => { btn.disabled = !canRawTx; });
    byId('rawCommandInput').disabled = !canRawTx;
    byId('sendRawCommand').disabled = !canRawTx;

    const pauseBtn = byId('pauseScope');
    pauseBtn.setAttribute('aria-pressed', String(scopeMgr.scope.paused));
    pauseBtn.querySelector('span').textContent = scopeMgr.scope.paused ? '已冻结' : '冻结';
    byId('resetView').hidden = !(scopeMgr.scope.paused || scopeMgr.scope.viewFirst !== null);

    updateImuPanel(live);
    showSerialDiagnostics();
    scopeMgr.drawAll(state.history);
  }

  function repaint() {
    if (!redrawPending) {
      redrawPending = true;
      requestAnimationFrame(paint);
    }
  }

  const serial = serialFactory.createManager({
    state,
    telemetry,
    terminal,
    desktopBridge,
    message,
    repaint,
    emit: emitStudioEvent,
    onResetScope: () => scopeMgr.resetView(repaint),
    resetControlOnClose: () => {
      state.controlVersion++;
      state.armed = false;
      state.arming = false;
      state.stopping = false;
      state.steering = 0;
      state.sendingControl = false;
      state.desired = setDraft(0);
      state.imu = null;
      state.imuAt = -Infinity;
      if (state.recording) finishRecording();
    },
    onImuSample: imu => {
      state.imu = imu;
      state.imuAt = performance.now();
      repaint();
    },
    onLineSample: sample => {
      if (state.history.length >= 18000) state.history.splice(0, 1000);
      const point = telemetry.appendSample(state.history, sample);
      state.latestAt = performance.now();
      if (state.recording) state.recording.push(point);
      emitStudioEvent('sample', point);
      if ((state.armed || state.arming) && (!sample.enable || sample.fault)) {
        void stopRemote(sample.fault ? errors.FAULT : errors.DISABLED);
      }
      repaint();
    },
    stopRemote: status => stopRemote(status),
  });

  async function arm() {
    if (byId('arm').disabled || !state.link) return;
    const version = ++state.controlVersion;
    state.arming = true;
    state.steering = 0;
    state.desired = setDraft(0);
    repaint();
    let reply = await serial.command(state.link, 'ARM');
    if (version !== state.controlVersion) return;
    if (reply === 'OK' && state.mode === 'speed' && state.pwmFirmware) {
      reply = await serial.command(state.link, 'LIMIT', controlBounds().max);
      if (version !== state.controlVersion) return;
      if (reply !== 'OK') {
        await stopRemote('板端未确认极速设置，网页控制已结束。');
        return;
      }
    }
    state.arming = false;
    state.armed = reply === 'OK';
    state.transmittedAt = -Infinity;
    state.lastSent = null;
    if (state.armed) {
      message('网页已接管控制。拖动滑块实时下发设定，按 Esc 可随时急停。', 'ok');
      void updateControl();
    } else {
      message(errors[reply] ?? '板端未确认网页控制。', 'error');
    }
    repaint();
  }

  async function stopRemote(status) {
    if (!state.armed && !state.arming) return;
    ++state.controlVersion;
    state.armed = false;
    state.arming = false;
    state.stopping = true;
    state.steering = 0;
    state.sendingControl = false;
    state.desired = setDraft(0);
    repaint();
    const reply = await serial.command(state.link, 'STOP');
    state.stopping = false;
    message(reply === 'OK' ? status : `${status} 停车回执未收到，请确认板端目标已归零。`, reply === 'OK' ? 'info' : 'error');
    repaint();
  }

  async function updateControl() {
    if (!state.armed || !state.link || state.sendingControl) return;
    if (!freshTelemetry()) {
      await stopRemote('遥测已中断，网页控制已结束。');
      return;
    }
    const target = state.link.steering ? `${state.desired},${state.steering}` : state.desired;
    const isRepeat = target === state.lastSent;
    const interval = isRepeat ? 90 : 50;
    if (performance.now() - state.transmittedAt < interval) return;
    state.transmittedAt = performance.now();
    state.sendingControl = true;
    const version = state.controlVersion;
    state.lastSent = target;
    const reply = await serial.command(state.link, state.mode === 'pwm' ? 'PWM' : 'SET', target, 220, !isRepeat);
    if (version !== state.controlVersion) return;
    state.sendingControl = false;
    if (reply !== 'OK') await stopRemote(errors[reply] ?? '轮速指令未获确认，网页控制已结束。');
  }

  function submitSteering(value) {
    if (!state.armed || !state.link?.steering) return;
    state.steering = Number(value);
    repaint();
    void updateControl();
  }

  function submitSpeed(value) {
    if (!state.armed) return;
    state.desired = setDraft(value);
    void updateControl();
  }

  function finishRecording() {
    state.saved = state.recording ?? state.saved;
    state.recording = null;
  }

  function toggleRecording() {
    if (state.recording) finishRecording();
    else if (state.link && state.history.length) state.recording = [state.history.at(-1)];
    repaint();
  }

  function exportCsv() {
    const rows = state.recording ?? state.saved;
    if (!rows.length) return;
    const url = URL.createObjectURL(new Blob([telemetry.makeCsv(rows)], { type: 'text/csv;charset=utf-8' }));
    const anchor = document.createElement('a');
    anchor.href = url;
    anchor.download = `lightcar-pi-${new Date().toISOString().slice(0, 19).replace(/:/g, '-')}.csv`;
    anchor.click();
    setTimeout(() => URL.revokeObjectURL(url), 1000);
  }

  function loadDemoWaveform() {
    if (state.link || state.opening || state.recording !== null) return;
    const points = demo.generateStepResponse(telemetry);
    state.history = points;
    state.saved = points;
    state.imu = demo.generateDemoImu();
    state.imuAt = performance.now();
    state.importName = '示例阶跃响应';
    scopeMgr.setWindowSelection('all');
    scopeMgr.resetView(repaint);
    terminal.append('sys', `已生成 ${points.length} 帧演示阶跃响应波形用于离线分析`, 'cmd');
    message('已加载离线示例波形与 IMU 姿态。可在右侧图表上悬停测读、滚轮缩放或拖动平移。', 'ok');
    repaint();
  }

  // 左侧检查器子页签切换 (PI 参数 / IMU 陀螺仪)
  document.querySelectorAll('[data-inspector-tab]').forEach(tabBtn => {
    tabBtn.addEventListener('click', () => {
      const target = tabBtn.dataset.inspectorTab;
      document.querySelectorAll('[data-inspector-tab]').forEach(btn => {
        const active = btn === tabBtn;
        btn.classList.toggle('active', active);
        btn.setAttribute('aria-selected', String(active));
      });
      document.querySelectorAll('[data-tab-pane]').forEach(pane => {
        const active = pane.dataset.tabPane === target;
        pane.classList.toggle('active', active);
        pane.hidden = !active;
      });
    });
  });

  byId('imuZero').addEventListener('click', async () => {
    if (!state.link || !state.supportedFirmware) return;
    const reply = await serial.command(state.link, 'ZERO', undefined, 500, true);
    message(reply === 'OK' ? '已下发 IMU 归零与里程计复位指令。' : 'IMU 归零指令未获确认。', reply === 'OK' ? 'ok' : 'error');
    repaint();
  });

  // 事件绑定
  byId('connect').addEventListener('click', () => { void serial.connect(); });
  byId('arm').addEventListener('click', () => { void arm(); });
  byId('stop').addEventListener('click', () => { void stopRemote('板端已确认急停指令，请看两轮实际轮速。'); });
  byId('demoLoad').addEventListener('click', loadDemoWaveform);

  themeButtons.forEach(btn => {
    btn.addEventListener('click', () => applyTheme(btn.dataset.themeVal, true));
  });

  modeButtons.forEach(btn => {
    btn.addEventListener('click', () => {
      if (state.armed || state.arming || state.stopping) return;
      const next = btn.dataset.mode;
      if (state.mode === next) return;
      state.mode = next;
      byId('driveMode').value = next;
      state.desired = 0;
      configureControls();
      repaint();
    });
  });

  byId('driveMode').addEventListener('change', event => {
    if (state.armed || state.arming || state.stopping) return;
    state.mode = event.target.value;
    state.desired = 0;
    configureControls();
    repaint();
  });

  byId('steerRange').addEventListener('input', event => submitSteering(event.target.value));
  steerButtons.forEach(button => button.addEventListener('click', () => submitSteering(button.dataset.steer)));
  byId('speedRange').addEventListener('input', event => submitSpeed(event.target.value));
  byId('speedValue').addEventListener('change', event => submitSpeed(event.target.value));
  byId('speedDec').addEventListener('click', () => {
    const { step, min } = controlBounds();
    submitSpeed(Math.max(0, state.desired === 0 ? min : state.desired - step));
  });
  byId('speedInc').addEventListener('click', () => {
    const { step, min, max } = controlBounds();
    submitSpeed(Math.min(max, state.desired === 0 ? min : state.desired + step));
  });
  speedButtons.forEach(button => button.addEventListener('click', () => submitSpeed(button.dataset.speed)));

  byId('calibrate').addEventListener('click', () => {
    if (!state.armed || state.mode !== 'pwm' || !freshTelemetry()) return;
    const calibration = telemetry.calibrateAt9500(state.history);
    if (!calibration) return;
    state.calibration = calibration;
    try { localStorage.setItem(calibrationKey, JSON.stringify(calibration)); } catch { /* ignore */ }
    message(`PI 极速已设为 ${calibration.top} count/s。停车后切到速度 PI 即可使用。`, 'ok');
    repaint();
  });

  byId('record').addEventListener('click', toggleRecording);
  byId('export').addEventListener('click', exportCsv);
  byId('openLog').addEventListener('click', () => byId('logFile').click());
  byId('logFile').addEventListener('change', async event => {
    const file = event.target.files[0];
    event.target.value = '';
    if (!file || state.link) return;
    try {
      const points = telemetry.importLog(await file.text());
      if (!points.length) { message('文件中没有读到完整的 PI 帧。', 'error'); return; }
      state.history = points;
      state.saved = points;
      state.importName = file.name;
      scopeMgr.setWindowSelection('all');
      message(`已导入 ${file.name}（共 ${points.length} 帧）。`, 'ok');
      repaint();
    } catch {
      message('无法读取该记录文件。', 'error');
    }
  });

  scopeMgr.bindControls({ getHistory: () => state.history, repaint });
  terminal.bindEvents({
    onSendCommand: async (verb, val) => {
      if (!state.link || state.link.closing) return;
      await serial.command(state.link, verb, val, 500, true);
      repaint();
    },
  });

  document.addEventListener('keydown', event => {
    if (event.key === 'Escape' && (state.armed || state.arming)) {
      event.preventDefault();
      void stopRemote('快捷键 Esc 已触发急停。');
      return;
    }
    const tag = document.activeElement?.tagName;
    if ((event.key === 'p' || event.key === 'P') && tag !== 'INPUT' && tag !== 'TEXTAREA') {
      byId('pauseScope').click();
    }
  });

  document.addEventListener('visibilitychange', () => {
    if (document.hidden) void stopRemote('页面切到后台，网页控制已结束。');
  });
  window.addEventListener('pagehide', () => { void stopRemote('页面已关闭。'); });
  window.addEventListener('resize', repaint);

  setInterval(() => { void updateControl(); }, 25);
  setInterval(() => {
    if (state.link) {
      void serial.probeFirmware(state.link);
      repaint();
    }
  }, 300);

  // 开放扩展接口，方便后续按需扩展或接入插件
  globalThis.LightCarStudio = {
    version: '2.0.0',
    isDesktop: Boolean(desktopBridge?.isDesktop),
    getState: () => ({
      connected: Boolean(state.link),
      armed: state.armed,
      mode: state.mode,
      desired: state.desired,
      steering: state.steering,
      supportedFirmware: state.supportedFirmware,
      pwmFirmware: state.pwmFirmware,
      latestSample: state.history.at(-1) ?? null,
      historyLength: state.history.length,
    }),
    getHistory: () => state.history,
    getPlotSpecs: () => scopeMgr.plotSpecs,
    sendCommand: (verb, value, timeout = 300) => serial.command(state.link, verb, value, timeout, true),
    stop: (reason = '外部接口触发急停。') => stopRemote(reason),
    setTheme: theme => applyTheme(theme, true),
    loadDemo: loadDemoWaveform,
    repaint,
    on(event, handler) {
      if (!studioListeners.has(event)) studioListeners.set(event, new Set());
      studioListeners.get(event).add(handler);
      return () => studioListeners.get(event)?.delete(handler);
    },
  };

  initTheme();
  configureControls();
  paint();
  void serial.initDesktop();
})();
