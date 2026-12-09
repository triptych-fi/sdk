/** @type {import('dependency-cruiser').IConfiguration} */
export default {
  forbidden: [
    {
      name: "no-circular",
      severity: "error",
      comment: "Circular dependencies create tangles and fragile module initialization order.",
      from: {},
      to: {
        circular: true,
      },
    },
    {
      name: "no-orphans",
      severity: "error",
      comment: "Every source file must be reachable from a package entrypoint.",
      from: {
        orphan: true,
        pathNot: ["(^|/)\\.[^/]+\\.(js|cjs|mjs|ts|json)$", "\\.d\\.ts$"],
      },
      to: {},
    },
    {
      name: "no-import-root-barrel",
      severity: "error",
      comment: "Modules inside src/ must not import the root barrel src/index.ts.",
      from: { path: "^src/" },
      to: { path: "^src/index\\.ts$" },
    },
    {
      name: "no-cross-module-deep-imports",
      severity: "error",
      comment: "Cross-module imports must go through the target module's index.ts barrel, not its private internals.",
      from: { path: "^src/([^/]+)/" },
      to: {
        path: "^src/[^/]+/.+\\.ts$",
        pathNot: ["^src/$1/", "^src/[^/]+/index\\.ts$", "^src/generated/"],
      },
    },
    {
      name: "layer-leaves-stay-pure",
      severity: "error",
      comment: "Leaf modules (errors, abis, prices, generated) cannot depend on higher SDK layers.",
      from: { path: "^src/(errors\\.ts|generated/|abis/|prices/)" },
      to: {
        path: "^src/(router|client|indexer|dexes|aggregators|metrics|flows|intents|agent|triptych\\.ts)",
      },
    },
    {
      name: "layer-router-is-pure",
      severity: "error",
      comment:
        "router/ holds pure plan encoding and swap routing primitives; it must not depend on client or higher layers.",
      from: { path: "^src/router/" },
      to: {
        path: "^src/",
        pathNot: ["^src/router/", "^src/errors\\.ts$"],
      },
    },
    {
      name: "layer-client-no-upward",
      severity: "error",
      comment:
        "client/ is the base RPC/contract layer; it must not depend on DEXes, aggregators, flows, intents, or indexer.",
      from: { path: "^src/client/" },
      to: {
        path: "^src/(dexes|aggregators|flows|intents|metrics|indexer|agent|triptych\\.ts)",
      },
    },
    {
      name: "layer-indexer-no-upward",
      severity: "error",
      comment: "indexer/ may only depend on client/ and leaf modules.",
      from: { path: "^src/indexer/" },
      to: {
        path: "^src/(dexes|aggregators|flows|intents|metrics|agent|triptych\\.ts)",
      },
    },
    {
      name: "layer-dexes-no-upward",
      severity: "error",
      comment: "dexes/ adapters must not depend on aggregators, flows, intents, metrics, indexer, or agent.",
      from: { path: "^src/dexes/" },
      to: {
        path: "^src/(aggregators|flows|intents|metrics|indexer|agent|triptych\\.ts)",
      },
    },
    {
      name: "layer-aggregators-no-upward",
      severity: "error",
      comment: "aggregators/ must not depend on flows, dexes, intents, metrics, indexer, or agent.",
      from: { path: "^src/aggregators/" },
      to: {
        path: "^src/(dexes|flows|intents|metrics|indexer|agent|triptych\\.ts)",
      },
    },
    {
      name: "layer-metrics-no-upward",
      severity: "error",
      comment: "metrics/ must not depend on flows, intents, dexes, aggregators, agent, or triptych.",
      from: { path: "^src/metrics/" },
      to: {
        path: "^src/(dexes|aggregators|flows|intents|agent|triptych\\.ts)",
      },
    },
    {
      name: "layer-flows-no-upward",
      severity: "error",
      comment:
        "flows/ build plans and previews; they must not depend on intents, metrics, indexer, agent, or triptych.",
      from: { path: "^src/flows/" },
      to: {
        path: "^src/(intents|metrics|indexer|agent|triptych\\.ts)",
      },
    },
    {
      name: "layer-realtime-no-upward",
      severity: "error",
      comment:
        "realtime/ listens to the chain; it may depend on client/, metrics/ and leaf modules, never on what builds or sends transactions.",
      from: { path: "^src/realtime/" },
      to: {
        path: "^src/(dexes|aggregators|flows|intents|indexer|agent|triptych\\.ts)",
      },
    },
    {
      name: "layer-intents-no-upward",
      severity: "error",
      comment: "intents/ must not depend on agent/ or triptych.ts.",
      from: { path: "^src/intents/" },
      to: {
        path: "^src/(agent|triptych\\.ts)",
      },
    },
  ],
  options: {
    doNotFollow: {
      path: "node_modules",
    },
    tsPreCompilationDeps: true,
    tsConfig: {
      fileName: "tsconfig.json",
    },
    enhancedResolveOptions: {
      exportsFields: ["exports"],
      conditionNames: ["import", "require", "node", "default", "types"],
      mainFields: ["main", "types", "typings"],
    },
    reporterOptions: {
      text: {
        highlightFocused: true,
      },
    },
  },
};
