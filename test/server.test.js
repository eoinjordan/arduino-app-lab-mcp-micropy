const test = require("node:test");
const assert = require("node:assert");
const { ACTIONS, SERVICE, app } = require("../server.js");

test("SERVICE name is correct", () => {
  assert.strictEqual(SERVICE, "arduino-app-lab-mcp-micropy");
});

test("ACTIONS includes all expected operations", () => {
  for (const a of [
    "list_boards", "connect", "disconnect",
    "run", "exec", "eval", "stop", "reset",
    "upload", "save_file", "download",
    "ls", "rm", "mkdir", "rmdir", "rename", "file_exists",
  ]) {
    assert.ok(ACTIONS.includes(a), `missing action: ${a}`);
  }
});

test("app is an express instance", () => {
  assert.ok(typeof app.listen === "function");
  assert.ok(typeof app.get === "function");
  assert.ok(typeof app.post === "function");
});

test("ACTIONS has no duplicates", () => {
  const unique = new Set(ACTIONS);
  assert.strictEqual(unique.size, ACTIONS.length, "duplicate action found");
});
