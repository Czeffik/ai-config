const permissionProfile = "runner-role";

export function permissionConfig(
  directory: string,
  writableFiles: readonly string[],
) {
  return {
    default_permissions: permissionProfile,
    permissions: {
      [permissionProfile]: {
        filesystem: {
          ":root": "deny",
          ":minimal": "read",
          ":slash_tmp": "deny",
          ":tmpdir": "deny",
          [directory]: "read",
          ...Object.fromEntries(writableFiles.map((path) => [path, "write"])),
        },
        network: { enabled: false },
      },
    },
    approval_policy: "never",
    web_search: "disabled",
    agents: { enabled: false },
    features: {
      apps: false,
      hooks: false,
      config_tools: false,
      request_permissions_tool: false,
      system_proxy_fallback: false,
      memories: false,
      multi_agent: false,
      multi_agent_v2: false,
      plugins: false,
    },
    mcp_servers: {},
    shell_environment_policy: {
      inherit: "none",
      set: { PATH: "/usr/bin:/bin" },
    },
    project_doc_max_bytes: 0,
    projects: { [directory]: { trust_level: "untrusted" } },
  };
}
