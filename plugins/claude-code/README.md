# OpenGIS-Agent for Claude Code

将本仓库的 8 个专业 GIS Skills 与统一 MCP Server（GeoPython 隔离沙箱 + V9.2 出版级制图 + 本机 QGIS / ArcGIS Pro 原生工具）挂载到 Claude Code：

```powershell
# 一键预览（不写入）
.venv\Scripts\python.exe -m gis_agent.adapters.plugin_installer --host claude --dry-run

# 直接链接安装到本机 Claude Code 用户目录（零拷贝，修改仓库立即生效）
.venv\Scripts\python.exe -m gis_agent.adapters.plugin_installer --host claude
```
