import base from "./playwright.config";

const screens = { ...base, testDir: "./tests/screens", testMatch: "**/*.shots.ts" };
export default screens;
