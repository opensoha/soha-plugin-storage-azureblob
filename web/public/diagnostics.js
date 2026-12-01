const messages = {
  "en-US": {
    title: "Container diagnostics",
    scope: "Uses the storage connection selected in Soha.",
    checks: "Connection and streaming",
    checksHint: "Writes, reads, and removes a temporary blob in the configured prefix.",
    run: "Run checks",
    reachability: "Container reachability",
    stream: "Chunked read-back",
    inventory: "Prefix inventory",
    prefixHint: "Counts the first 100 matches. Leave the prefix blank to use the whole connection scope.",
    prefix: "Relative prefix",
    count: "Count objects",
    connecting: "Connecting to Soha…",
    waiting: "The host has not connected yet. Reopen this panel from Soha.",
    standalone: "Open this panel from Soha to run diagnostics.",
    ready: "Connected to Soha",
    stale: "The plugin was updated. Close this panel and reopen it from Soha to refresh.",
    unchecked: "Not checked",
    pending: "Checking…",
    reachable: "Reachable",
    verified: "3 chunks · 192 KiB verified",
    probeFailed: "Check failed. Review the connection and SAS permissions in Soha.",
    inventoryEmpty: "No inventory run yet",
    counting: "Counting…",
    inventoryComplete: "Matching objects",
    inventoryPartial: "Objects on the first page · more results available",
    inventoryFailed: "Could not count objects for this prefix.",
    invalidPrefix: "Enter a relative prefix such as reports/2026/.",
    denied: "Soha denied this action. Check your access to this storage connection.",
    timeout: "The request timed out. Try again.",
    busy: "The host is busy. Try again.",
    channel_closed: "The host disconnected. Reopen this panel from Soha.",
    missingConnection:
      "Select an enabled storage connection in the Soha host panel, then run the check again.",
    connectionDisabled:
      "This storage connection is not enabled in Soha. Enable it in the host panel, then run the check again.",
  },
  "zh-CN": {
    title: "容器诊断",
    scope: "使用在 Soha 中选定的存储连接。",
    checks: "连接与流式读写",
    checksHint: "在配置的前缀下写入、读取并删除一个临时 Blob。",
    run: "运行检查",
    reachability: "容器连通性",
    stream: "分块回读",
    inventory: "前缀清点",
    prefixHint: "统计首批最多 100 个匹配对象。留空则使用连接的整个范围。",
    prefix: "相对前缀",
    count: "统计对象",
    connecting: "正在连接 Soha…",
    waiting: "宿主尚未连接。请从 Soha 重新打开此面板。",
    standalone: "请在 Soha 中打开此面板以运行诊断。",
    ready: "已连接 Soha",
    stale: "插件已更新。请关闭此面板并从 Soha 重新打开以刷新。",
    unchecked: "未检查",
    pending: "正在检查…",
    reachable: "可访问",
    verified: "已验证 3 块 · 192 KiB",
    probeFailed: "检查失败。请在 Soha 中检查连接配置和 SAS 权限。",
    inventoryEmpty: "尚未清点",
    counting: "正在统计…",
    inventoryComplete: "匹配的对象",
    inventoryPartial: "首批对象数 · 还有更多结果",
    inventoryFailed: "无法统计此前缀下的对象。",
    invalidPrefix: "请输入相对前缀，例如 reports/2026/。",
    denied: "Soha 拒绝了此操作。请检查你对该存储连接的访问权限。",
    timeout: "请求超时，请重试。",
    busy: "宿主正忙，请重试。",
    channel_closed: "宿主连接已断开。请从 Soha 重新打开此面板。",
    missingConnection: "请在 Soha 宿主面板中选择一个已启用的存储连接，然后重新运行检查。",
    connectionDisabled: "该存储连接在 Soha 中未启用。请在宿主面板中启用后重新运行检查。",
  },
};

const maxResults = 100;
const errorCopy = {
  action_denied: "denied",
  invalid_argument: "missingConnection",
  plugin_not_enabled: "connectionDisabled",
  request_timeout: "timeout",
  service_unavailable: "connectionDisabled",
  busy: "busy",
  channel_closed: "channel_closed",
};

function validPrefix(prefix) {
  if (prefix === "") return true;
  return prefix.isWellFormed() && new TextEncoder().encode(prefix).length <= 1024 &&
    !/[\p{Cc}\\]/u.test(prefix) &&
    prefix.replace(/\/$/, "").split("/").every(part => part && part !== "." && part !== "..");
}

export function mountDiagnostics({ document, connect, identity, connectTimeoutMs = 10000 }) {
  const root = document.documentElement;
  const byId = id => document.getElementById(id);
  const connection = byId("connection"), runProbe = byId("run-probe"), stream = byId("stream");
  const reachability = byId("reachability"), chunks = byId("chunks");
  const form = byId("inventory-form"), prefix = byId("prefix"), runInventory = byId("run-inventory");
  const inventoryStatus = byId("inventory-status"), inventoryValue = byId("inventory-value");
  let locale = "en-US", session = "connecting", probe = "unchecked", inventory = "inventoryEmpty", count;
  let bridge, connectTimer;

  function render() {
    const copy = messages[locale];
    root.lang = locale;
    document.title = copy.title;
    for (const node of document.querySelectorAll("[data-copy]")) node.textContent = copy[node.dataset.copy];
    connection.textContent = copy[session];
    connection.dataset.state = session;
    runProbe.disabled = session !== "ready" || probe === "pending";
    prefix.disabled = runInventory.disabled = session !== "ready" || inventory === "counting";
    reachability.textContent = copy[probe === "verified" ? "reachable" : probe];
    stream.textContent = copy[probe === "verified" || probe === "pending" ? probe : "unchecked"];
    chunks.hidden = probe !== "verified";
    inventoryStatus.textContent = copy[inventory];
    inventoryValue.hidden = count === undefined;
    inventoryValue.textContent = count === undefined ? "" : new Intl.NumberFormat(locale).format(count);
  }

  function failure(error, fallback) {
    if (error?.isStaleVersion || error?.code === "stale_version" || error?.message === "stale_version") {
      session = "stale";
    } else if (session !== "stale" && (error?.code === "channel_closed" || error?.code === "channel_not_ready")) {
      session = "channel_closed";
    }
    return Object.hasOwn(errorCopy, error?.code) ? errorCopy[error.code] : fallback;
  }

  async function check() {
    if (runProbe.disabled) return;
    probe = "pending";
    render();
    try {
      const result = await bridge.invokePluginAction("storage.testConnection");
      if (result?.status !== "succeeded") throw new Error("unexpected_probe_result");
      probe = session === "ready" ? "verified" : "unchecked";
    } catch (error) {
      const message = failure(error, "probeFailed");
      probe = session === "stale" ? "unchecked" : message;
    }
    render();
  }

  async function countObjects(event) {
    event.preventDefault();
    if (runInventory.disabled) return;
    count = undefined;
    const value = prefix.value;
    if (!validPrefix(value)) {
      inventory = "invalidPrefix";
      prefix.setAttribute("aria-invalid", "true");
      render();
      return;
    }
    prefix.removeAttribute("aria-invalid");
    inventory = "counting";
    render();
    try {
      const result = await bridge.invokePluginAction("storage.listPrefix", { prefix: value, limit: maxResults });
      if (!Number.isInteger(result?.count) || result.count < 0 || result.count > maxResults ||
          typeof result.hasMore !== "boolean") throw new Error("unexpected_inventory_result");
      if (session === "ready") {
        count = result.count;
        inventory = result.hasMore ? "inventoryPartial" : "inventoryComplete";
      } else {
        inventory = "inventoryEmpty";
      }
    } catch (error) {
      const message = failure(error, "inventoryFailed");
      inventory = session === "stale" ? "inventoryEmpty" : message;
    }
    render();
  }

  runProbe.addEventListener("click", check);
  form.addEventListener("submit", countObjects);
  try {
    bridge = connect({
      ...identity,
      autoApplyTheme: true,
      onContext(context) {
        clearTimeout(connectTimer);
        locale = context.locale;
        if (session === "connecting" || session === "waiting") session = "ready";
        render();
      },
    });
    if (session === "connecting") {
      connectTimer = setTimeout(() => {
        session = "waiting";
        render();
      }, connectTimeoutMs);
    }
  } catch {
    session = "standalone";
  }
  render();

  return () => {
    clearTimeout(connectTimer);
    runProbe.removeEventListener("click", check);
    form.removeEventListener("submit", countObjects);
    bridge?.dispose();
  };
}

if (typeof window !== "undefined") {
  const mount = (connect, identity) => {
    const dispose = mountDiagnostics({ document, connect, identity });
    window.addEventListener("pagehide", dispose, { once: true });
  };
  Promise.all([import("./sdk/index.js"), import("./identity.js")]).then(
    ([{ connectPlugin }, { identity }]) => mount(connectPlugin, identity),
    () => mount(undefined, undefined),
  );
}
