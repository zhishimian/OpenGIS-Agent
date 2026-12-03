import path from "node:path";

export const name = "opengis";

export const Config = {
  pythonCommand: {
    type: "string",
    description: "Path to the Python interpreter where gis_agent and spatial packages are installed.",
    default: "python",
  },
  projectDir: {
    type: "string",
    description: "Workspace directory passed to gis_agent.adapters.harness_mcp --project.",
    default: ".",
  },
  skillsDir: {
    type: "string",
    description: "Local directory containing synced OpenGIS SKILL.md folders.",
    default: "~/.dsh/skills",
  },
};

/**
 * Build Cordis patch entries to mount OpenGIS STDIO MCP and GIS skill directories.
 */
export function buildCordisPatch({
  pythonCommand = "python",
  projectDir = ".",
  skillsDir = "~/.dsh/skills",
} = {}) {
  return [
    {
      insert: [
        {
          id: "opengis-mcp",
          name: "@deepseek-ai/dsh-mcp-client",
          config: {
            serverName: "opengis",
            transport: "stdio",
            command: pythonCommand,
            args: [
              "-m",
              "gis_agent.adapters.harness_mcp",
              "--project",
              path.resolve(projectDir),
            ],
          },
        },
        {
          id: "opengis-skills-fs",
          name: "@deepseek-ai/dsh-skill-filesystem",
          config: {
            path: skillsDir,
          },
        },
      ],
    },
  ];
}

/**
 * Cordis plugin entrypoint for DeepSeek Harness profiles.
 */
export function apply(ctx, config = {}) {
  const logger = ctx?.logger?.("opengis") ?? console;
  const entries = buildCordisPatch(config)[0].insert;
  if (typeof ctx?.plugin === "function") {
    logger.info?.("OpenGIS plugin initialized; MCP client & skills metadata prepared.");
  }
  return { name, entries };
}

export default { name, Config, buildCordisPatch, apply };
