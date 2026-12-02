# OpenGIS-Agent for DeepSeek Harness (`dsh`)

通过 Cordis 插件体系把 OpenGIS 统一 MCP Server（`@deepseek-ai/dsh-mcp-client`）与全部专业 GIS Skills（`@deepseek-ai/dsh-skill` + `@deepseek-ai/dsh-skill-filesystem`）接入 DeepSeek Harness (`dsh`)：

```powershell
.venv\Scripts\python.exe -m gis_agent.adapters.plugin_installer --host dsh --dry-run
.venv\Scripts\python.exe -m gis_agent.adapters.plugin_installer --host dsh
```

> 注意：启动 `dsh` 时请使用标准/Code 模式（不要使用 Minimal 模式），以确保扩展 MCP 工具可见。
