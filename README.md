# PulseScope

一个兼顾 **Apple Pro Studio 界面质感** 与 **VOFA+ 实用性** 的嵌入式串口示波器与闭环调参工作台，支持 **Electron 桌面直连串口**（免浏览器弹窗、自动记忆端口）与 **浏览器 Web Serial API** 双模式运行。

---

## 核心特性

- **双主题桌面工作台**：内置深空灰黑（Dark Studio）与瓷白玻璃（Porcelain Light）双主题，支持无边框桌面窗口与状态胶囊概览。
- **VOFA+ 级双通道同步示波器**：
  - 鼠标悬停同步十字游标 + 浮动磨砂读数 HUD（时间戳、目标、A/B 实测值、差值、PWM 占空比）；
  - 支持**冻结分析（快捷键 `P`）**、**滚轮缩放时间轴**、**拖拽平移历史波形**、双击复位跟随；
  - 实时统计当前窗口**双轮差值**、**峰值**与**阶跃超调量**，支持点击图例开关任意通道。
- **可折叠串口监视器抽屉**：实时查看 RX/TX 报文流，按类型过滤（指令/回执、PI 原始帧、按键/ROS），支持快捷指令与自定义命令发送。
- **实验记录与离线分析**：支持实时录制、CSV 导出、日志文件导入回放，以及内置「示例波形」一键离线预览。
- **桌面直连与安全控制**：
  - Electron 模式下自动识别 CH9102/CH340 等 USB 转串口设备并支持启动自动直连；
  - 内置 `Esc` 一键急停、页面切后台/关闭自动停车等安全保护。
- **模块化架构，易于二次开发**：前后端高度解耦，内置 `AGENT.md` 索引与 `window.LightCarStudio` / `window.LightCarDesktop` 扩展接口。

---

## 快速开始

### 方式 1：作为独立桌面应用运行（推荐，支持串口自动直连）

需要本机已安装 [Node.js](https://nodejs.org/)：

```bash
npm install
npm start
```

在 Windows 上，安装依赖后也可直接双击根目录的 `启动调参台.vbs` 无黑框启动。

### 方式 2：直接在浏览器中打开

无需安装任何依赖，直接用 Chrome 或 Edge 打开 [`web/index.html`](web/index.html)（或使用任意静态服务器托管 `web/` 目录），通过 Web Serial API 连接串口。

---

## 目录结构

```text
pulsescope/
├── AGENT.md             # 面向开发者与 AI Agent 的架构索引和扩展指南
├── 启动调参台.vbs        # Windows 无黑框桌面启动脚本
├── desktop/             # Electron 主进程与串口 IPC 服务
│   ├── main.js
│   └── preload.js
└── web/                 # 前端工作台（桌面端与浏览器共用）
    ├── index.html
    ├── style.css
    └── src/
        ├── telemetry.js # 串口协议解析、CSV 导出与极速标定
        ├── scope.js     # 双通道 Canvas 示波器与交互引擎
        ├── terminal.js  # 串口监视器抽屉
        ├── serial.js    # 串口连接抽象层 (Electron / Web Serial)
        ├── demo.js      # 离线阶跃响应示例生成器
        └── main.js      # 主控制器与开放插件接口
```

---

## 串口文本协议约定（115200 / 8N1）

- **上行遥测帧**：`pi:t_ms,target_cps,speed_a_cps,speed_b_cps,pwm_a,pwm_b,i_a,i_b,kp_a,ki_a,kp_b,ki_b,ff_pwm,pwm_max,enable,fault`
- **下行控制指令**：`HELLO`、`CAPS`、`STEER`、`ARM`、`LIMIT`、`PWM`、`SET`、`STOP`（详细格式见 [`AGENT.md`](AGENT.md)）。

---

## 开源协议

本项目基于 [MIT License](LICENSE) 开源。
