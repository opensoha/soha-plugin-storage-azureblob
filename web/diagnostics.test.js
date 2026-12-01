import assert from "node:assert/strict";
import { readFileSync } from "node:fs";
import test from "node:test";
import { mountDiagnostics } from "./public/diagnostics.js";

class Element extends EventTarget {
  dataset = {};
  attributes = new Map();
  textContent = "";
  value = "";
  setAttribute(name, value) { this.attributes.set(name, value); }
  removeAttribute(name) { this.attributes.delete(name); }
}

const html = readFileSync(new URL("./public/index.html", import.meta.url), "utf8");
const tick = () => new Promise(resolve => setImmediate(resolve));

function panel(t, invoke) {
  const nodes = new Map(Array.from(html.matchAll(/\bid="([^"]+)"/g), ([, id]) => [id, new Element()]));
  const labels = Array.from(html.matchAll(/data-copy="([^"]+)"/g), ([, copy]) =>
    Object.assign(new Element(), { dataset: { copy } }));
  const doc = {
    documentElement: new Element(),
    getElementById: id => nodes.get(id),
    querySelectorAll: () => labels,
  };
  let onContext;
  const calls = [];
  const dispose = mountDiagnostics({
    document: doc,
    identity: { pluginId: "opensoha.azure-blob", version: "0.2.0" },
    connect(options) {
      assert.equal(options.autoApplyTheme, true);
      assert.equal(options.version, "0.2.0");
      onContext = options.onContext;
      return {
        invokePluginAction(action, payload) {
          calls.push([action, payload]);
          return invoke(action, payload);
        },
        dispose() {},
      };
    },
  });
  t.after(dispose);
  const el = id => nodes.get(id);
  return {
    doc, el, calls, context: locale => onContext({ locale }),
    probe: () => el("run-probe").dispatchEvent(new Event("click")),
    submit: (value = "") => {
      el("prefix").value = value;
      el("inventory-form").dispatchEvent(new Event("submit", { cancelable: true }));
    },
  };
}

test("renders successful reachability and chunk verification in the latest locale", async t => {
  let finish;
  const p = panel(t, () => new Promise(resolve => { finish = resolve; }));
  p.probe();
  assert.deepEqual(p.calls, []);
  p.context("en-US");
  p.probe();
  p.probe();
  assert.deepEqual(p.calls, [["storage.testConnection", undefined]]);
  assert.equal(p.el("stream").textContent, "Checking…");
  assert.equal(p.el("run-probe").disabled, true);
  p.context("zh-CN");
  assert.equal(p.doc.documentElement.lang, "zh-CN");
  assert.equal(p.el("stream").textContent, "正在检查…");
  finish({ status: "succeeded" });
  await tick();
  assert.equal(p.el("reachability").textContent, "可访问");
  assert.equal(p.el("stream").textContent, "已验证 3 块 · 192 KiB");
  assert.equal(p.el("chunks").hidden, false);
  p.context("en-US");
  assert.equal(p.el("stream").textContent, "3 chunks · 192 KiB verified");
});

test("prefix inventory validates input and distinguishes zero, partial, and failed replies", async t => {
  let result = { count: 0, hasMore: false };
  const p = panel(t, async () => result);
  p.context("en-US");
  for (const value of ["../other", "/root", "x//folder", "x\\leaf", "x\x7f", "界".repeat(342)]) {
    p.submit(value);
    assert.equal(p.el("prefix").attributes.get("aria-invalid"), "true");
    assert.match(p.el("inventory-status").textContent, /relative prefix/);
  }
  assert.deepEqual(p.calls, []);
  p.submit();
  await tick();
  assert.equal(p.el("prefix").attributes.has("aria-invalid"), false);
  assert.deepEqual(p.calls[0], ["storage.listPrefix", { prefix: "", limit: 100 }]);
  assert.equal(p.el("inventory-value").textContent, "0");
  assert.equal(p.el("inventory-value").hidden, false);
  result = { count: 87, hasMore: true };
  p.submit("reports/2026/");
  await tick();
  assert.deepEqual(p.calls[1], ["storage.listPrefix", { prefix: "reports/2026/", limit: 100 }]);
  assert.match(p.el("inventory-status").textContent, /more results/);
  result = { count: 101, hasMore: true };
  p.submit();
  await tick();
  assert.equal(p.el("inventory-value").hidden, true);
  assert.match(p.el("inventory-status").textContent, /Could not count/);
});

test("a stale reply pins the reopen prompt and prevents concurrent results and reruns", async t => {
  let finishInventory;
  const p = panel(t, action => action === "storage.listPrefix"
    ? new Promise(resolve => { finishInventory = resolve; })
    : Promise.reject(Object.assign(new Error("stale_version"), { code: "stale_version", isStaleVersion: true })));
  p.context("en-US");
  p.submit("reports/");
  p.probe();
  await tick();
  assert.match(p.el("connection").textContent, /reopen it from Soha/);
  assert.equal(p.el("run-probe").disabled, true);
  assert.equal(p.el("run-inventory").disabled, true);
  finishInventory({ count: 42, hasMore: false });
  await tick();
  assert.equal(p.el("inventory-value").hidden, true);
  p.context("zh-CN");
  assert.match(p.el("connection").textContent, /重新打开/);
  p.probe();
  p.submit();
  assert.equal(p.calls.length, 2);
});

test("provider details are redacted and denied probes remain retryable", async t => {
  const p = panel(t, async () => { throw Object.assign(new Error("private token"), { code: "action_denied" }); });
  p.context("en-US");
  p.probe();
  await tick();
  assert.match(p.el("reachability").textContent, /Soha denied/);
  assert.equal(p.el("stream").textContent, "Not checked");
  assert.equal(p.el("run-probe").disabled, false);
});

test("missing or disabled connections show bilingual operator guidance", async t => {
  let code = "invalid_argument";
  const p = panel(t, async () => { throw Object.assign(new Error(code), { code }); });
  p.context("en-US");
  p.probe();
  await tick();
  assert.match(p.el("reachability").textContent, /Select an enabled storage connection/);
  assert.equal(p.el("run-probe").disabled, false);

  code = "plugin_not_enabled";
  p.probe();
  await tick();
  assert.match(p.el("reachability").textContent, /not enabled in Soha/);

  code = "service_unavailable";
  p.probe();
  await tick();
  assert.match(p.el("reachability").textContent, /not enabled in Soha/);

  p.context("zh-CN");
  assert.match(p.el("reachability").textContent, /未启用/);
  assert.equal(p.el("run-probe").disabled, false);
});
