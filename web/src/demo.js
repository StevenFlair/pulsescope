'use strict';

/**
 * 离线示例阶跃响应波形生成器 (LightCarDemo)
 * 便于不接硬件时预览示波器游标、缩放、通道开关与超调指标。
 */
globalThis.LightCarDemo = (() => {
  function generateStepResponse(telemetry) {
    const points = [];
    let speedA = 0;
    let speedB = 0;
    let integralA = 0;
    let integralB = 0;
    const totalFrames = 400; // 8 秒 (20ms 间隔)

    for (let i = 0; i < totalFrames; i++) {
      const tMs = i * 20;
      const target = i < 40 ? 0 : i < 200 ? 150000 : i < 340 ? 245000 : 0;
      const ff = target > 0 ? Math.round(6000 + (target / 331100) * 3500) : 0;
      const errA = target - speedA;
      const errB = target - speedB;
      integralA = target > 0 ? Math.max(-800, Math.min(1800, integralA + errA * 0.0045)) : 0;
      integralB = target > 0 ? Math.max(-800, Math.min(1800, integralB + errB * 0.0048)) : 0;
      const pwmA = target > 0 ? Math.max(6000, Math.min(10000, Math.round(ff + errA * 0.032 + integralA))) : 0;
      const pwmB = target > 0 ? Math.max(6000, Math.min(10000, Math.round(ff + errB * 0.032 + integralB + 60))) : 0;

      const targetReachA = pwmA > 0 ? (pwmA - 5600) * 78 : 0;
      const targetReachB = pwmB > 0 ? (pwmB - 5630) * 77.5 : 0;
      speedA += (targetReachA - speedA) * 0.16 + Math.sin(i * 0.35) * 950;
      speedB += (targetReachB - speedB) * 0.15 + Math.cos(i * 0.28) * 1050;
      speedA = Math.max(0, Math.round(speedA));
      speedB = Math.max(0, Math.round(speedB));

      telemetry.appendSample(points, {
        t_ms: tMs, target_cps: target, speed_a_cps: speedA, speed_b_cps: speedB,
        pwm_a: pwmA, pwm_b: pwmB, i_a: Number(integralA.toFixed(1)), i_b: Number(integralB.toFixed(1)),
        kp_a: 0.06, ki_a: 0.06, kp_b: 0.06, ki_b: 0.06, ff_pwm: ff, pwm_max: 10000, enable: 1, fault: 0,
      });
    }
    return points;
  }

  function generateDemoImu() {
    return {
      t_ms: 7980,
      online: true,
      calibrated: true,
      chip: 1,
      yaw_deg: 14.6,
      gz_dps: 0.4,
      ax_mps2: 0.12,
      ay_mps2: -0.05,
      az_mps2: 9.81,
      odom_x_m: 1.42,
      odom_y_m: 0.18,
    };
  }

  return { generateStepResponse, generateDemoImu };
})();
