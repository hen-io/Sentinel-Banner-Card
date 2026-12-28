import assert from "node:assert/strict";
import test from "node:test";
import { fakeHass, loadCard } from "./harness.mjs";

const card = loadCard(new URL("../sentinel-banner-card.js", import.meta.url).pathname);
const matchesFilter = card.evaluate("matchesFilter");

test("registers only the Sentinel element names", () => {
  for (const tag of ["sentinel-banner-card", "sentinel-banner-card-editor"]) {
    assert.ok(card.defined.has(tag), tag);
  }
  assert.ok(!card.defined.has("k93-ans-banner-card"));
  assert.equal(card.context.window.customCards[0].type, "sentinel-banner-card");
});

test("filters by channel and per-channel labels", () => {
  const record = { channel: "security", channels: ["security"], labels: ["front_door"], importance: "normal" };
  const other = { ...record, labels: ["garage"] };
  const filter = { channels: ["security"], mode: "include", channelLabels: { security: ["front_door"] } };
  assert.ok(matchesFilter(record, filter));
  assert.ok(!matchesFilter(other, filter));
  assert.ok(matchesFilter(other, { channels: ["security"], mode: "include" }));
  assert.ok(!matchesFilter(record, { channels: ["security"], mode: "exclude" }));
  assert.ok(!matchesFilter({ ...record, show_in_history: false }, {}));
  assert.ok(!matchesFilter(record, { minImportance: "high" }));
});

test("falls back to the legacy k93_ans websocket prefix", async () => {
  card.evaluate("wsPrefix = null");
  const api = new (card.evaluate("SentinelApi"))();
  api.hass = fakeHass((msg) => {
    if (msg.type.startsWith("sentinel/")) throw { code: "unknown_command" };
    return { notifications: [] };
  });
  await api.call("list", { limit: 1 });
  assert.deepEqual(api.hass.calls, ["sentinel/list", "k93_ans/list"]);
  assert.ok(api.legacy);
  await api.call("list");
  assert.equal(api.hass.calls.at(-1), "k93_ans/list");
});

test("retries the subscription until Sentinel is available, then loads", async () => {
  card.evaluate("wsPrefix = null");
  const el = new (card.defined.get("sentinel-banner-card"))();
  let available = false;
  let loads = 0;
  el._config = {};
  el._render = () => {};
  el._fetchList = async () => { loads += 1; };
  const hass = fakeHass(() => ({}));
  hass.connection.subscribeMessage = async () => {
    if (!available) throw { code: "unknown_command" };
    return () => {};
  };
  el.hass = hass;
  await new Promise(setImmediate);
  assert.equal(loads, 0);
  assert.equal(card.timers.length, 1);
  available = true;
  await card.timers.pop().fn();
  assert.equal(loads, 1);
  assert.equal(typeof el._unsubscribe, "function");
});

test("drops a subscription that completes after the card was removed", async () => {
  const el = new (card.defined.get("sentinel-banner-card"))();
  let release;
  let unsubscribed = 0;
  el._config = {};
  el._render = () => {};
  el._fetchList = async () => {};
  const hass = fakeHass(() => ({}));
  hass.connection.subscribeMessage = () => new Promise((resolve) => { release = () => resolve(() => { unsubscribed += 1; }); });
  el.hass = hass;
  await new Promise(setImmediate);
  el.disconnectedCallback();
  release();
  await new Promise(setImmediate);
  assert.equal(unsubscribed, 1);
  assert.equal(el._unsubscribe, null);
});

test("shows a date instead of a weekday after a week", () => {
  const format = card.evaluate("formatRelativeTime");
  const daysAgo = (days) => new Date(Date.now() - days * 86400000).toISOString();
  assert.match(format(daysAgo(3), "en", "en"), /^[A-Z][a-z]+day /);
  assert.match(format(daysAgo(30), "en", "en"), /^\d/);
});

test("keeps the newest records in order plus everything unacknowledged", () => {
  const el = new (card.defined.get("sentinel-banner-card"))();
  el._config = { max_items: 2 };
  el._render = () => {};
  const add = (id, created, extra = {}) => el._onUpdate({ id, created, ...extra });
  add("pending", "1", { requires_ack: true, acknowledged: false });
  add("a", "2");
  add("c", "4");
  add("b", "3");
  assert.deepEqual([...el._notifications].map((n) => n.id), ["c", "b", "pending"]);
});

test("a snoozed notification doesn't trigger the unacknowledged effects", () => {
  const el = new (card.defined.get("sentinel-banner-card"))();
  el._config = { unacknowledged_badge_color: "red", min_importance: "low" };
  const record = { id: "1", title: "T", message: "M", channel: "info", created: "2026-01-01", requires_ack: true, acknowledged: false };
  el._notifications = [record];
  assert.match(el._renderTicker("en", "en"), /count-badge/);
  el._notifications = [{ ...record, snoozed_until: "2026-01-02" }];
  assert.doesNotMatch(el._renderTicker("en", "en"), /count-badge/);
});
