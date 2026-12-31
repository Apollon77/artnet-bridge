// @ts-nocheck
/* eslint-disable */

// Proxy target status and editor. Uses the helpers and the loaded config from app.js.

const PROXY_DEFAULT_PORTS = { artnet: 6454, sacn: 5568 };
const PROXY_DELIVERIES = {
  artnet: [["unicast", "Unicast"], ["broadcast", "Broadcast"]],
  sacn: [["multicast", "Multicast"], ["unicast", "Unicast"]],
};
const PROXY_PROTOCOLS = [["artnet", "Art-Net"], ["sacn", "sACN (E1.31)"]];

/** Unsaved copy of config.proxyTargets that the editor works on */
let proxyDraft = [];

/** JSON of the proxy targets the draft started from */
let proxyBaseline = "[]";

/** JSON of the draft when the running save started */
let proxySubmitted = "[]";

/** Functions per target that update computed texts without replacing the inputs */
const proxyUpdaters = new Map();

// ── Status (main view) ───────────────────────────────────────────────────

/** Frame counters of the previous poll, to compute the frame rate */
let proxyLastCounts = new Map();

function renderProxyStatus(targets) {
  const section = $("#proxySection");
  const root = $("#proxyStatus");
  const saved = savedProxyTargets().filter((t) => typeof t?.id === "string");
  const running = targets || [];
  const notStarted = saved.filter((t) => !running.some((r) => r.id === t.id));
  const notStartedText = targets
    ? "Not started. Restart the bridge to apply."
    : "Status not available";

  section.hidden = running.length === 0 && notStarted.length === 0;
  root.textContent = "";

  const counts = new Map();
  for (const target of running) {
    if (target.running) counts.set(target.id, { frames: target.framesSent, time: performance.now() });
    let dotClass = "unknown";
    let text = "Waiting for Art-Net input";
    if (target.error) {
      dotClass = "disconnected";
      text = "Error: " + target.error;
    } else if (target.active) {
      dotClass = "connected";
      text = "Sending" + proxyFrameRate(target, counts.get(target.id));
    }
    root.appendChild(
      proxyStatusRow(target.name, target.protocol, target.destination, dotClass, text),
    );
  }
  for (const target of notStarted) {
    root.appendChild(
      proxyStatusRow(target.name || target.id, target.protocol, null, "unknown", notStartedText),
    );
  }
  proxyLastCounts = counts;
}

function proxyFrameRate(target, current) {
  const last = proxyLastCounts.get(target.id);
  if (!last || current.time <= last.time || current.frames < last.frames) return "";
  const perSecond = (current.frames - last.frames) / ((current.time - last.time) / 1000);
  return " " + Math.round(perSecond) + " frames/s";
}

function proxyStatusRow(name, protocol, destination, dotClass, text) {
  const card = el("div", "bridge-card");
  const header = el("div", "bridge-header");
  const summary = el("div", "bridge-summary");
  summary.appendChild(el("span", "dot " + dotClass));
  summary.appendChild(el("strong", null, name));
  if (protocol) summary.appendChild(pill(protocolLabel(protocol)));
  if (destination) summary.appendChild(el("span", "muted", destination));
  header.appendChild(summary);
  header.appendChild(el("span", dotClass === "disconnected" ? "mapping-error" : "muted", text));
  card.appendChild(header);
  return card;
}

function protocolLabel(protocol) {
  return PROXY_PROTOCOLS.find(([value]) => value === protocol)?.[1] || String(protocol);
}

// ── Editor (config panel) ────────────────────────────────────────────────

/** Targets of a config. A section that is no array counts as empty, so it can be replaced. */
function savedProxyTargets(source = config) {
  return Array.isArray(source?.proxyTargets) ? source.proxyTargets : [];
}

function resetProxyDraft() {
  proxyDraft = structuredClone(savedProxyTargets());
  proxyBaseline = JSON.stringify(proxyDraft);
  renderProxyEditor();
}

function hasUnsavedProxyChanges() {
  return JSON.stringify(proxyDraft) !== proxyBaseline;
}

/**
 * Put the edited targets into a config that was just read from the server.
 * Throws if someone else changed the targets in the meantime.
 */
function applyProxyDraft(freshConfig) {
  const pending = [...document.querySelectorAll(".proxy-channel-ranges")].some((i) => i.value.trim());
  if (pending) {
    throw new Error('Not saved: click "Add channels" for the entered target channels, or clear them.');
  }
  proxySubmitted = JSON.stringify(proxyDraft);
  if (!hasUnsavedProxyChanges()) return;
  const fresh = JSON.stringify(savedProxyTargets(freshConfig));
  if (fresh !== proxyBaseline && fresh !== JSON.stringify(proxyDraft)) {
    throw new Error(
      "Not saved: the proxy targets were changed elsewhere. Press Refresh to load them and repeat your changes.",
    );
  }
  freshConfig.proxyTargets = structuredClone(proxyDraft);
}

/** Take over the state after a save. Edits made while the save was running stay unsaved. */
function proxyTargetsSaved() {
  if (JSON.stringify(proxyDraft) === proxySubmitted) resetProxyDraft();
  else proxyBaseline = proxySubmitted;
}

function isEditableProxyTarget(target) {
  return (
    PROXY_DELIVERIES[target?.protocol]?.some(([value]) => value === target.delivery) &&
    Array.isArray(target.routes) &&
    target.routes.every((r) => r !== null && typeof r === "object")
  );
}

function addProxyTarget(protocol) {
  // crypto.randomUUID is not available on plain HTTP pages, except on localhost
  const random = crypto.getRandomValues(new Uint8Array(6));
  const id = "proxy-" + Array.from(random, (b) => b.toString(16).padStart(2, "0")).join("");
  const target = { id, name: "", protocol, delivery: PROXY_DELIVERIES[protocol][0][0], routes: [] };
  proxyDraft.push(target);
  const root = $("#proxyConfigs");
  if (proxyDraft.length === 1) root.textContent = "";
  root.appendChild(renderProxyTargetEditor(target));
  updateProxyEditor();
}

function renderProxyEditor() {
  const root = $("#proxyConfigs");
  root.textContent = "";
  proxyUpdaters.clear();
  if (!proxyDraft.length) {
    root.appendChild(el("div", "muted", "No proxy targets configured."));
    return;
  }
  for (const target of proxyDraft) root.appendChild(renderProxyTargetEditor(target));
  updateProxyEditor();
}

function renderProxyTargetEditor(target) {
  const item = el("div", "item");
  const rerender = () => {
    item.replaceWith(renderProxyTargetEditor(target));
    updateProxyEditor();
  };

  const titleRow = el("div", "item-title");
  const title = document.createElement("div");
  title.appendChild(el("strong", null, target?.name || "New target"));
  title.appendChild(document.createTextNode(" "));
  title.appendChild(pill(protocolLabel(target?.protocol)));
  titleRow.appendChild(title);
  titleRow.appendChild(
    btn("Remove target", "small danger", () => {
      proxyDraft = proxyDraft.filter((t) => t !== target);
      proxyUpdaters.delete(target);
      item.remove();
      updateProxyEditor();
    }),
  );
  item.appendChild(titleRow);
  if (!isEditableProxyTarget(target)) {
    title.firstChild.textContent = target?.name || target?.id || "Unknown entry";
    item.appendChild(
      el("div", "mapping-error", "This entry is invalid. Fix it in the config file or remove it."),
    );
    return item;
  }

  const fields = el("div", "proxy-fields");
  fields.appendChild(
    proxyField("Name", proxyInput("text", target.name, "Stage left node", (value) => {
      target.name = value.trim();
      title.firstChild.textContent = target.name || "New target";
      updateProxyEditor();
    })),
  );
  fields.appendChild(
    proxyField("Delivery", proxySelect(PROXY_DELIVERIES[target.protocol], target.delivery, (value) => {
      target.delivery = value;
      delete target.address;
      delete target.interfaceAddress;
      rerender();
    })),
  );
  if (target.delivery === "multicast") {
    fields.appendChild(
      proxyField("Network interface IP (optional)", proxyOptionalText(target, "interfaceAddress", "automatic")),
    );
  } else {
    const broadcast = target.delivery === "broadcast";
    fields.appendChild(
      proxyField(broadcast ? "Broadcast address" : "IP address",
        proxyOptionalText(target, "address", broadcast ? "255.255.255.255" : "192.168.1.50")),
    );
  }
  fields.appendChild(
    proxyField("Port", proxyOptionalNumber(target, "port", PROXY_DEFAULT_PORTS[target.protocol])),
  );
  if (target.protocol === "sacn") {
    fields.appendChild(proxyField("Priority (0-200)", proxyOptionalNumber(target, "priority", 100)));
  }
  item.appendChild(fields);

  const updaters = [];
  if (target.routes.length) item.appendChild(renderProxyRoutes(target, updaters, rerender));
  item.appendChild(renderAddChannels(target, rerender));
  const warnings = document.createElement("div");
  updaters.push(() => {
    warnings.textContent = "";
    for (const warning of proxySourceWarnings(target)) {
      warnings.appendChild(el("div", "mapping-warning", warning));
    }
  });
  item.appendChild(warnings);
  proxyUpdaters.set(target, updaters);
  return item;
}

/** Update everything computed from the draft. The inputs keep their focus and content. */
function updateProxyEditor() {
  for (const updaters of proxyUpdaters.values()) {
    for (const update of updaters) update();
  }
}

function renderProxyRoutes(target, updaters, rerender) {
  const table = el("table", "mapping-table");
  const headRow = document.createElement("tr");
  const headers = ["Input universe", "Input from", "Input to", "", "Target universe", "Target from", "Target to", ""];
  for (const header of headers) headRow.appendChild(el("th", null, header));
  const thead = document.createElement("thead");
  thead.appendChild(headRow);
  table.appendChild(thead);

  const tbody = document.createElement("tbody");
  for (const route of target.routes) {
    const row = document.createElement("tr");
    const cell = (content) => {
      const td = document.createElement("td");
      td.appendChild(typeof content === "string" ? document.createTextNode(content) : content);
      row.appendChild(td);
    };
    const number = (key, label) => {
      const input = proxyInput("number", route[key], "", (value) => {
        route[key] = value === "" ? null : Number(value);
        updateProxyEditor();
      });
      input.setAttribute("aria-label", label);
      return input;
    };
    cell(number("sourceUniverse", "Input universe"));
    cell(number("sourceStart", "First input channel"));
    const sourceEnd = document.createTextNode("");
    updaters.push(() => {
      sourceEnd.textContent = Object.values(route).includes(null) ? "--" : proxySourceEnd(route);
    });
    cell(sourceEnd);
    cell("\u2192");
    cell(number("targetUniverse", "Target universe"));
    cell(number("targetStart", "First target channel"));
    cell(number("targetEnd", "Last target channel"));
    const remove = btn("\u00d7", "small danger", () => {
      target.routes = target.routes.filter((r) => r !== route);
      rerender();
    });
    remove.title = "Remove channel range";
    cell(remove);
    tbody.appendChild(row);
  }
  table.appendChild(tbody);
  return table;
}

function renderAddChannels(target, rerender) {
  const wrap = document.createElement("div");
  const last = target.routes[target.routes.length - 1];
  const firstUniverse = target.protocol === "sacn" ? 1 : 0;
  const universe = proxyInput("number", last?.targetUniverse ?? firstUniverse, "");
  const ranges = proxyInput("text", "", "1-16, 33-48");
  ranges.className = "proxy-channel-ranges";
  const sourceUniverse = proxyInput("number", last?.sourceUniverse ?? 0, "");
  const error = el("div", "mapping-error");

  const fields = el("div", "proxy-fields");
  fields.appendChild(proxyField("Target universe", universe));
  fields.appendChild(proxyField("Target channels", ranges));
  fields.appendChild(proxyField("Input universe (this bridge)", sourceUniverse));
  fields.appendChild(
    btn("Add channels", "", () => {
      const parsed = parseChannelRanges(ranges.value);
      if (!parsed) {
        error.textContent = 'Enter channels between 1 and 512, for example "1-16, 33-48".';
        return;
      }
      if (universe.value === "" || sourceUniverse.value === "") {
        error.textContent = "Enter the target universe and the input universe.";
        return;
      }
      for (const [start, end] of parsed) {
        const source = Number(sourceUniverse.value);
        target.routes.push({
          targetUniverse: Number(universe.value),
          targetStart: start,
          targetEnd: end,
          sourceUniverse: source,
          sourceStart: suggestSourceStart(source, start, end - start + 1),
        });
      }
      rerender();
    }),
  );
  wrap.appendChild(fields);
  wrap.appendChild(error);
  return wrap;
}

/** Parse "1-16, 33" to [[1, 16], [33, 33]]. Returns null for invalid input. */
function parseChannelRanges(text) {
  const ranges = [];
  for (const part of text.split(",")) {
    const match = /^\s*(\d+)\s*(?:-\s*(\d+)\s*)?$/.exec(part);
    if (!match) return null;
    const start = Number(match[1]);
    const end = Number(match[2] ?? match[1]);
    if (start < 1 || end > 512 || end < start) return null;
    ranges.push([start, end]);
  }
  return ranges;
}

function proxySourceEnd(route) {
  return route.sourceStart + route.targetEnd - route.targetStart;
}

/** Everything that reads channels of an input universe: bridge mappings and proxy routes */
function inputChannelUsers(universe) {
  const users = [];
  for (const bridge of config?.bridges || []) {
    if (bridge.universe !== universe) continue;
    for (const m of bridge.channelMappings || []) {
      const end = m.dmxStart + mappingChannelWidth(m.channelMode) - 1;
      users.push({ name: bridge.name || bridge.id, start: m.dmxStart, end });
    }
  }
  for (const target of proxyDraft.filter(isEditableProxyTarget)) {
    for (const route of target.routes) {
      if (route.sourceUniverse !== universe) continue;
      const name = target.name || "New target";
      users.push({ name, route, start: route.sourceStart, end: proxySourceEnd(route) });
    }
  }
  return users;
}

/** Same channel as in the target if it is free, otherwise the first free block. */
function suggestSourceStart(universe, preferred, width) {
  const users = inputChannelUsers(universe);
  const isFree = (start) => !users.some((u) => start <= u.end && u.start <= start + width - 1);
  if (isFree(preferred)) return preferred;
  for (let start = 1; start + width - 1 <= 512; start++) {
    if (isFree(start)) return start;
  }
  return preferred;
}

function proxySourceWarnings(target) {
  const warnings = [];
  for (const route of target.routes) {
    const end = proxySourceEnd(route);
    const names = inputChannelUsers(route.sourceUniverse)
      .filter((u) => u.route !== route && route.sourceStart <= u.end && u.start <= end)
      .map((u) => u.name);
    if (names.length) {
      warnings.push(
        "Input channels " + route.sourceStart + "-" + end + " in universe " + route.sourceUniverse +
          " also control: " + [...new Set(names)].join(", "),
      );
    }
  }
  return warnings;
}

// ── Form controls ────────────────────────────────────────────────────────

function proxyField(label, control) {
  const wrap = document.createElement("label");
  wrap.appendChild(el("span", null, label));
  wrap.appendChild(control);
  return wrap;
}

function proxyInput(type, value, placeholder, onChange) {
  const input = document.createElement("input");
  input.type = type;
  input.value = value ?? "";
  input.placeholder = placeholder;
  if (onChange) input.addEventListener("change", () => onChange(input.value));
  return input;
}

function proxyOptionalText(target, key, placeholder) {
  return proxyInput("text", target[key], placeholder, (value) => {
    if (value.trim()) target[key] = value.trim();
    else delete target[key];
  });
}

function proxyOptionalNumber(target, key, defaultValue) {
  return proxyInput("number", target[key], String(defaultValue), (value) => {
    if (value === "") delete target[key];
    else target[key] = Number(value);
  });
}

function proxySelect(options, value, onChange) {
  const select = document.createElement("select");
  for (const [optionValue, label] of options) {
    const option = el("option", null, label);
    option.value = optionValue;
    option.selected = optionValue === value;
    select.appendChild(option);
  }
  select.addEventListener("change", () => onChange(select.value));
  return select;
}
