'use strict';

globalThis.LightCarTelemetry = (() => {
  const fields = ['t_ms', 'target_cps', 'speed_a_cps', 'speed_b_cps', 'pwm_a', 'pwm_b',
    'i_a', 'i_b', 'kp_a', 'ki_a', 'kp_b', 'ki_b', 'ff_pwm', 'pwm_max', 'enable', 'fault'];
  const decimal = /^[+-]?\d+(?:\.\d+)?$/;
  const measurableSpeedLimit = 3276700; // 10 ms 内的最大正向 16 位计数差。
  const aliases = fields.map((_, index) => `${index >= 6 && index <= 11 ? 'float' : 'int'}${index}`);

  function toSample(columns) {
    if (columns.length !== fields.length || !columns.every(column => decimal.test(column))) return null;
    const values = columns.map(Number);
    if (!values.every(Number.isFinite) || !Number.isInteger(values[0]) ||
        values[0] < 0 || values[0] > 0xffffffff || ![0, 1].includes(values[14]) ||
        ![0, 1, 2, 3].includes(values[15])) return null;
    return Object.fromEntries(fields.map((field, index) => [field, values[index]]));
  }

  function parsePiLine(line) {
    return line.startsWith('pi:') ? toSample(line.slice(3).split(',')) : null;
  }

  function parseImuLine(line) {
    if (!line.startsWith('imu:')) return null;
    const cols = line.slice(4).split(',');
    if (cols.length !== 11 || !cols.every(column => decimal.test(column))) return null;
    const vals = cols.map(Number);
    if (!vals.every(Number.isFinite) || vals[0] < 0) return null;
    return {
      t_ms: vals[0],
      online: vals[1] === 1,
      calibrated: vals[2] === 1,
      chip: vals[3],
      yaw_deg: vals[4],
      gz_dps: vals[5],
      ax_mps2: vals[6],
      ay_mps2: vals[7],
      az_mps2: vals[8],
      odom_x_m: vals[9],
      odom_y_m: vals[10],
    };
  }

  function parseReply(line) {
    const match = /^bench:(\d{1,5}),([A-Z]+)$/.exec(line);
    return match ? { sequence: Number(match[1]), code: match[2] } : null;
  }

  function appendSample(points, sample) {
    const previous = points.at(-1);
    const delta = previous ? (sample.t_ms - previous.t_ms) >>> 0 : 0;
    const reset = delta > 0x7fffffff;
    const point = {
      ...sample,
      elapsed: previous ? previous.elapsed + (reset ? 20 : delta) : 0,
      segment: (previous?.segment ?? 0) + Number(reset),
    };
    points.push(point);
    return point;
  }

  function importLog(text) {
    const points = [];
    const rawPattern = /\bpi:([+-]?\d+(?:\.\d+)?(?:,[+-]?\d+(?:\.\d+)?){15})(?![\d.,])/g;
    for (const match of text.matchAll(rawPattern)) {
      const sample = toSample(match[1].split(','));
      if (sample) appendSample(points, sample);
    }
    if (points.length) return points;

    const [header, ...lines] = text.replace(/^\ufeff/, '').trim().split(/\r?\n/);
    const names = header.split(',').map(name => name.trim().replace(/^"|"$/g, '').replace(/^parsed\./, ''));
    const indexes = fields.map((field, index) => names.includes(field) ? names.indexOf(field) : names.indexOf(aliases[index]));
    if (indexes.includes(-1)) return points;
    for (const line of lines) {
      const columns = line.split(',').map(value => value.trim().replace(/^"|"$/g, ''));
      if (columns.length < names.length) continue;
      const sample = toSample(indexes.map(index => columns[index]));
      if (sample) appendSample(points, sample);
    }
    return points;
  }

  function makeCsv(points) {
    const firstElapsed = points[0]?.elapsed ?? 0;
    const columns = ['elapsed_ms', ...fields];
    const lines = points.map(point => [point.elapsed - firstElapsed, ...fields.map(field => point[field])].join(','));
    return '\ufeff' + [columns.join(','), ...lines].join('\r\n') + '\r\n';
  }

  function calibrateAt9500(points) {
    const last = points.at(-1);
    if (!last) return null;
    let from = points.length - 1;
    for (; from >= 0; from--) {
      const row = points[from];
      if (!row.enable || row.fault || row.segment !== last.segment || row.pwm_a !== 9500 || row.pwm_b !== 9500) return null;
      if (from + 1 < points.length && points[from + 1].elapsed - row.elapsed > 120) return null;
      if (last.elapsed - row.elapsed >= 2000) break;
    }
    if (from < 0) return null;

    // 使用最后一秒，剔除升到 9500 后的初始加速段。
    let sumA = 0, sumB = 0, duration = 0;
    for (let i = points.length - 1; i > from; i--) {
      const row = points[i];
      const previous = points[i - 1];
      const dt = row.elapsed - Math.max(previous.elapsed, last.elapsed - 1000);
      if (dt <= 0) break;
      sumA += row.speed_a_cps * dt;
      sumB += row.speed_b_cps * dt;
      duration += dt;
    }
    if (duration !== 1000) return null;
    const a = Math.round(sumA / duration), b = Math.round(sumB / duration);
    const top = Math.min(measurableSpeedLimit, Math.floor((a + b) / 100) * 50);
    return a > 0 && b > 0 && top >= 50 ? { a, b, top } : null;
  }

  function createLineReader(onLine) {
    let line = '';
    let overflow = false;
    return chunk => {
      for (const char of chunk) {
        if (char === '\n') {
          if (!overflow) onLine(line.trim());
          line = '';
          overflow = false;
        } else if (!overflow) {
          if (line.length < 256) line += char;
          else overflow = true;
        }
      }
    };
  }

  return { parsePiLine, parseImuLine, parseReply, appendSample, importLog, makeCsv, createLineReader, calibrateAt9500, measurableSpeedLimit };
})();
