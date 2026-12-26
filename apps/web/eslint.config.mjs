import coreWebVitals from "eslint-config-next/core-web-vitals";

export default [
  {
    ignores: [
      ".next/**",
      "node_modules/**",
      "out/**",
      "next-env.d.ts",
      "playwright.config.ts",
      "e2e/**",
    ],
  },
  ...coreWebVitals,
  {
    rules: {
      // New react-hooks compiler rules are advisory for the existing app
      // surfaces; downgrade them so lint stays actionable without blocking.
      "react-hooks/set-state-in-effect": "warn",
      "react-hooks/static-components": "warn",
      "import/no-anonymous-default-export": "off",
    },
  },
];
