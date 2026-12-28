import assert from "node:assert/strict";
import { test } from "node:test";
import { shortCollegeName } from "../lib/college-name";

test("a phone shows a college's name in whole words, short enough for two lines", () => {
  for (const [name, short] of [["Northfield Institute", "Northfield Institute"], ["Northfield Institute · Fictional demo", "Northfield Institute"], ["Hillview College of Engineering, East Campus", "Hillview College of Engineering"],
    ["Shri Fictional Memorial Institute of Technology and Management Studies", "SFMITMS"], ["Fictionallongnamedpolytechnic College", "FC"], ["NIT", "NIT"]]) assert.equal(shortCollegeName(name), short);
});
