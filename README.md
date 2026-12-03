# OpenGIS-Agent

面向地理信息空间分析与高水平专题地图制作、旨在替代传统 QGIS / ArcGIS 繁琐手动操作的开源 GIS Agent。

**简体中文** | [English](README.en.md) | [路线图与贡献指南](CONTRIBUTION_AND_NEXT_STEPS.md)

---

## 核心能力

- **空间分析与数据核验**：覆盖矢量叠加、路网服务区与 OD 分析、栅格波段统计、地形水文与空间统计；执行前自动核验坐标系、NoData、单位量纲与拓扑关系，只读保护原始输入，数据缺失时如实说明。
- **专题地图制作**：支持区位图、分级统计图、OD 流图及科研多联复合图排版，自动处理中国标准底图、比例尺、指北针与标签避让，同步导出高分辨率 PNG 与文字可编辑矢量 SVG/PDF。
- **多引擎协同运行**：内置 GeoPython 开源空间计算栈，支持按需调用本机 QGIS（PyQGIS / Processing）与 ArcGIS Pro（`arcpy`）完成重型分析任务。

---

## 已提供的使用方式

| 交付形态 | 适用场景 | 获取与接入位置 |
| :--- | :--- | :--- |
| **独立桌面客户端（Windows）** | 零环境配置，图形化地图工作台直接交互 | [GitHub Releases](https://github.com/zhishimian/OpenGIS-Agent/releases)（`setup.exe` / `portable.zip`） |
| **QGIS 桌面插件** | 在 QGIS 界面内联动图层树、画布范围与 Agent | [GitHub Releases](https://github.com/zhishimian/OpenGIS-Agent/releases)（`opengis_agent_qgis_plugin_*.zip`） |
| **AI 编程宿主插件** | 挂载至 Claude Code、Codex CLI、DeepSeek Harness (`dsh`) | `plugins/claude-code` / `plugins/codex` / `plugins/dsh` |
| **命令行终端与本地网页工作台** | 跨平台运行（Windows / macOS / Linux）及二次开发 | `opengis` / `opengis studio` |
| **标准 STDIO MCP Server** | 接入 Cursor、Windsurf、Cline 等标准 MCP 客户端 | `python -m gis_agent.adapters.harness_mcp` |

---

## 快速上手

> 兼容 DeepSeek、OpenAI 及各类 OpenAI-Compatible 模型接口。

### 1. 独立桌面端与 QGIS 插件
- **桌面端（Windows）**：从 [GitHub Releases](https://github.com/zhishimian/OpenGIS-Agent/releases) 下载 `OpenGIS-Studio-*-x64-setup.exe` 或便携压缩包，启动后在系统设置填入 API Key 即可加载 `.shp / .gpkg / .geojson / .tif` 使用。
- **QGIS 插件**：从 [GitHub Releases](https://github.com/zhishimian/OpenGIS-Agent/releases) 下载 `opengis_agent_qgis_plugin_*.zip`，在 QGIS **插件 → 管理并安装插件 → 从 ZIP 安装** 导入并启用即可。

### 2. 源码运行（CLI / Web 工作台，Windows / macOS / Linux）
需要 Python `3.11+` 与 [uv](https://docs.astral.sh/uv/)：

```bash
git clone https://github.com/zhishimian/OpenGIS-Agent.git && cd OpenGIS-Agent
uv sync --extra cli --extra geo --extra studio

uv run --no-sync opengis         # 启动命令行交互
uv run --no-sync opengis studio  # 启动本地网页工作台
```

<details>
<summary>环境变量配置（`.env`，选填）</summary>

```env
DEEPSEEK_API_KEY=your_api_key_here
# GIS_AGENT_BASE_URL=https://api.deepseek.com
# GIS_AGENT_MODEL=deepseek-chat
# GIS_AGENT_QGIS_DIR=E:/exe/qgis   # 指定本地 QGIS 目录；Windows 会自动探测本机 ArcGIS Pro
```

</details>

### 3. 挂载至 AI 编程宿主（Claude Code / Codex / DeepSeek Harness `dsh`）

```bash
uv run --no-sync python -m gis_agent.adapters.plugin_installer --host all --dry-run  # 预览目标路径
uv run --no-sync python -m gis_agent.adapters.plugin_installer --host claude         # 可选：claude / codex / dsh / all
```

<details>
<summary>标准 MCP 客户端（Cursor / Windsurf / Cline 等）配置示例</summary>

```json
{
  "mcpServers": {
    "opengis": {
      "command": "/path/to/gis-agent/.venv/bin/python",
      "args": ["-m", "gis_agent.adapters.harness_mcp", "--project", "/path/to/gis-agent"]
    }
  }
}
```
Windows 环境请将 `command` 替换为 `.venv\\Scripts\\python.exe`；各宿主独立说明参见 [Claude Code](plugins/claude-code/README.md) 与 [dsh](plugins/dsh/README.md)。

</details>

---

## 路线图与贡献

项目后续规划、跨平台打包进度及贡献规范详见 [路线图与贡献指南（CONTRIBUTION_AND_NEXT_STEPS.md）](CONTRIBUTION_AND_NEXT_STEPS.md)。
