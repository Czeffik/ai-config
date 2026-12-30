export const permissionProfile = "runner-role";

export function permissionConfig(
  directory: string,
  access: "read" | "write",
  writableFiles: readonly string[] = [],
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
          [directory]: access,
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

export function policyToml(
  directory: string,
  access: "read" | "write",
  loopbackResponses?: string,
) {
  const format = (key: string, value: unknown): string[] => {
    if (typeof value !== "object" || value === null)
      return [`${key} = ${JSON.stringify(value)}`];
    const entries = Object.entries(value);
    if (entries.length === 0) return [`${key} = {}`];
    return entries.flatMap(([part, nested]) =>
      format(
        key ? `${key}.${JSON.stringify(part)}` : JSON.stringify(part),
        nested,
      ),
    );
  };
  const isolated = permissionConfig(directory, access);
  const localProvider =
    loopbackResponses === undefined
      ? {}
      : {
          model_provider: "runner_fixture",
          model_providers: {
            runner_fixture: {
              name: "Synthetic loopback fixture",
              base_url: loopbackResponses,
              wire_api: "responses",
              request_max_retries: 0,
              stream_max_retries: 0,
              supports_websockets: false,
            },
          },
          analytics: { enabled: false },
          feedback: { enabled: false },
          check_for_update_on_startup: false,
        };
  return Object.entries({ ...isolated, ...localProvider })
    .flatMap(([key, value]) => format(key, value))
    .join("\n");
}
