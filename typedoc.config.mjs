// @ts-check
import { OptionDefaults } from "typedoc";

/** API reference for @meadowboard/sdk. Run `pnpm run api-docs`; output goes to docs/api/. */
/** @type {Partial<import("typedoc").TypeDocOptions>} */
export default {
  entryPoints: ["src/index.ts", "src/extsync/index.ts", "src/devlinks/index.ts", "src/apptools/index.ts"],
  tsconfig: "tsconfig.build.json",
  out: "docs/api",
  name: "@meadowboard/sdk",
  readme: "README.md",
  excludePrivate: true,
  excludeInternal: true,
  // openapi-typescript writes @description and @constant on the generated schema types.
  blockTags: [...OptionDefaults.blockTags, "@description", "@constant"],
  treatWarningsAsErrors: true,
  validation: { notExported: true, invalidLink: true, notDocumented: false },
};
