import base from "./playwright.config";

// The pictures include the made-up fees page, which stays off everywhere else. The server started for them inherits this.
process.env.NEXUS_FEES_PREVIEW ??= "true";
const screens = { ...base, testDir: "./tests/screens", testMatch: "**/*.shots.ts" };
export default screens;
