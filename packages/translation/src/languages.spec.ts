import { describe, expect, it } from "vitest";

import { localeConfigurations } from "./config";
import en from "./lang/en.json";
import { supportedLanguages } from "./languages";

describe("supported translation languages", () => {
  it("matches the locale configuration registry", () => {
    expect(Object.keys(localeConfigurations)).toEqual([...supportedLanguages]);
  });

  it("has a breadcrumb label for the backup tool", () => {
    expect(en.navigationStructure.manage.tools.backup.label).toBe("Backup");
  });
});
