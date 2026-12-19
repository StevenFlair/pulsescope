# LightCar Studio · Agent 维护与扩展指南

这是一个**单目录、无打包构建步骤、前后端一体化**的 STM32 串口调参工作台。
修改代码后无需编译或同步，直接运行 `npm start`（或双击 `启动调参台.vbs`）即可看到最新效果；直接用浏览器打开 `web/index.html` 也同样可用。

---

## 目录导航（按职责模块化拆分）

```text
tuning-studio/
├── AGENT.md             ← 本索引文件（Agent 先读此文件即可定位所有改动点）
├── 启动调参台.vbs        ← Windows 无黑框双击启动桌面端
├── package.json         ← 仅含 electron + serialport 两个核心依赖
├── desktop/
│   ├── main.js          ← Electron 主进程：无边框窗口、serialport 串口读写、配置持久化
│   └── preload.js       ← 通过 contextBridge 暴露 window.LightCarDesktop
└── web/
    ├── index.html       ← 界面结构与矢量图标
    ├── style.css        ← 深色/浅色双主题 CSS 变量与精密控件样式
    └── src/
        ├── telemetry.js ← STM32 串口帧解析、日志导入导出、9500 PWM 极速标定
        ├── scope.js     ← VOFA+ 双通道示波器（画布绘制、悬停游标 HUD、缩放平移、超调指标）
        ├── terminal.js  ← 底部可折叠串口监视器抽屉（日志过滤、快捷指令）
        ├── serial.js    ← 串口连接抽象层（自动适配 Electron 直连 / Web Serial API）
        ├── demo.js      ← 离线示例阶跃响应生成器
        └── main.js      ← 界面状态汇总、事件绑定与 window.LightCarStudio 插件接口
```

---

## STM32 串口协议速查（115200 / 8N1）

- **上行遥测帧 (`pi:`)**，16 列逗号分隔：
  `pi:t_ms,target_cps,speed_a_cps,speed_b_cps,pwm_a,pwm_b,i_a,i_b,kp_a,ki_a,kp_b,ki_b,ff_pwm,pwm_max,enable,fault`
- **按键事件**：`key:short`、`key:long`；若固件处于 ROS 模式会输出 `ros:...`
- **下行控制指令**（格式 `VERB,<seq>[,<value>]\n`，板端回复 `bench:<seq>,<CODE>`）：
  - `HELLO` -> `READY`
  - `CAPS` -> `PWM`（表示支持 PWM 试转与极速设定）
  - `STEER` -> `READY`（表示支持前轮转向附加参数）
  - `ARM` / `STOP` / `LIMIT,<top>` / `PWM,<val>[,<steer>]` / `SET,<cps>[,<steer>]`

---

## 常见扩展改法

1. **新增示波器曲线或图表**：修改 `web/src/scope.js` 中的 `plotSpecs`（及 `web/index.html` 对应图例胶囊），若需新字段先在 `web/src/telemetry.js` 的 `fields` 中追加列名。
2. **新增下发指令 / 在线修改 PI 参数控件**：在 `web/index.html` 添加控件，在 `web/src/main.js` 调用 `LightCarStudio.sendCommand(verb, value)`。
3. **新增系统级原生能力（如固件一键烧录、原生文件弹窗）**：在 `desktop/main.js` 新增 `ipcMain.handle(...)`，并在 `desktop/preload.js` 暴露给 `window.LightCarDesktop`。
4. **外部脚本或插件监听**：使用全局 `window.LightCarStudio`：
   - `LightCarStudio.getState()` / `LightCarStudio.getHistory()`
   - `LightCarStudio.on('sample' | 'connect' | 'disconnect', fn)`
   - `LightCarStudio.sendCommand(verb, value)` / `LightCarStudio.stop(reason)`
