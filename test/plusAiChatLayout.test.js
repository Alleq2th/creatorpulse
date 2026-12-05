const test = require("node:test");
const assert = require("node:assert/strict");
const fs = require("fs");
const path = require("path");
const vm = require("vm");

const read = (...p) => fs.readFileSync(path.join(__dirname, "..", "public", ...p), "utf8");

function boot(pulseAi) {
  const sandbox = {
    console, JSON, Date, Math, RegExp, String, Object, Array, Number, Boolean, setTimeout,
    localStorage: { getItem: () => null, setItem: () => {}, removeItem: () => {} },
    document: { getElementById: () => null, querySelector: () => null, addEventListener: () => {} },
  };
  sandbox.window = sandbox;
  sandbox.window.S = { mode: "app", errors: {}, saved: [], connections: {}, user: { name: "Allen Greg", niches: ["sports"] }, pulseAi };
  vm.createContext(sandbox);
  for (const f of ["state.js", "cards.js", "ui.js"]) vm.runInContext(read("plus-ai", f), sandbox);
  return sandbox.window.CPPlusAI;
}

const base = (extra) => Object.assign({
  open: true, platform: "tiktok", goal: "views", niche: "sports", input: "", loading: false,
  showMemory: false, showThreads: false, threads: [], activeThreadId: null, messages: [],
}, extra);

test("Plus AI opens full screen with a top bar, one input bar and no context pills", () => {
  const html = boot(base()).ui.floatingCoach();
  assert.match(html, /pulse-ai-sheet pa-full/);
  assert.match(html, /class="pa-top"/);
  assert.match(html, /placeholder="Ask Plus AI"/);
  assert.equal((html.match(/id="pulse-input"/g) || []).length, 1);
  assert.doesNotMatch(html, /pa-context-pill/);
  assert.match(html, /What do you want to create\?/);
});

test("side menu lists each saved chat on its own row, grouped by date", () => {
  const now = Date.now();
  const threads = [
    { id: "t1", title: "Liverpool v Chelsea stat card", updatedAt: now, messages: [{ role: "user", content: "x" }] },
    { id: "t2", title: "West Ham TikTok...", updatedAt: now - 86400000 * 1.2, messages: [{ role: "user", content: "y" }] },
    { id: "t3", title: "New chat", updatedAt: now - 86400000 * 40, messages: [] },
  ];
  const PA = boot(base({ showThreads: true, threads, activeThreadId: "t1" }));
  const html = PA.ui.floatingCoach();
  assert.match(html, /class="pa-side"/);
  assert.equal((html.match(/class="pa-side-item[ "]/g) || []).length, 2, "empty chats that are not open are hidden");
  assert.match(html, /pa-side-item is-active/);
  assert.match(html, />Today</);
  assert.match(html, /West Ham TikTok</, "old trailing ellipsis is stripped");
  assert.match(html, /Search chats/);
  assert.match(html, /Allen Greg/);
});

test("only the latest reply shows suggestion chips", () => {
  const PA = boot(base({ messages: [
    { id: "a", role: "assistant", content: "Want a script for this?", action: "chat" },
    { id: "b", role: "user", content: "yes" },
    { id: "c", role: "assistant", content: "Want a script for this?", action: "chat" },
  ] }));
  const html = PA.ui.floatingCoach();
  assert.ok((html.match(/class="pa-followups"/g) || []).length <= 1);
});

test("the stylesheet is linked and the scripts are cache-busted", () => {
  const idx = read("index.html");
  assert.match(idx, /plus-ai\/plus-ai\.css\?v=\d+/);
  assert.match(idx, /plus-ai\/ui\.js\?v=31/);
  assert.match(read("sw.js"), /creatorpulse-v59/);
});
