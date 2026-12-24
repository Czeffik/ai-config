module.exports = {
  forbidden: [
    { name: "no-cycles", severity: "error", from: {}, to: { circular: true } },
    {
      name: "domain-independent",
      severity: "error",
      from: { path: "^src/domain/" },
      to: { path: "^src/(interfaces|infrastructure)/" },
    },
    {
      name: "no-adapter-bypass",
      severity: "error",
      from: { path: "^src/interfaces/" },
      to: { path: "^src/infrastructure/" },
    },
  ],
  options: {
    tsConfig: { fileName: "tsconfig.json" },
    doNotFollow: { path: "node_modules" },
  },
};
