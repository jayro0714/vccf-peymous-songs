import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const html = fs.readFileSync(path.join(root, "index.html"), "utf8");
const migrationDir = path.join(root, "supabase", "migrations");
const migrationFile = fs.readdirSync(migrationDir).find((name) =>
  /access_request_follow_welcome/i.test(name)
);
const migration = migrationFile
  ? fs.readFileSync(path.join(migrationDir, migrationFile), "utf8")
  : "";

function extractFunction(name) {
  const start = html.indexOf(`function ${name}(`);
  assert.ok(start > -1, `expected function ${name} in index.html`);
  const open = html.indexOf("{", start);
  let depth = 0;
  for (let i = open; i < html.length; i++) {
    if (html[i] === "{") depth++;
    if (html[i] === "}") {
      depth--;
      if (depth === 0) return html.slice(start, i + 1);
    }
  }
  throw new Error(`unbalanced function ${name}`);
}

function extractSqlFunction(name) {
  const start = migration.indexOf(`CREATE OR REPLACE FUNCTION public.${name}(`);
  assert.ok(start > -1, `expected function ${name} in the additive migration`);
  const end = migration.indexOf("$function$;", start);
  assert.ok(end > start, `expected function body terminator for ${name}`);
  return migration.slice(start, end + "$function$;".length);
}

test("approval transition inserts the approved member's welcome message once with the Facebook link", () => {
  assert.ok(migrationFile, "an additive access-request welcome migration must exist");
  assert.match(migration, /AFTER UPDATE OF status ON public\.access_requests/i);
  assert.match(migration, /OLD\.status IS DISTINCT FROM NEW\.status/i);
  assert.match(migration, /NEW\.status\s*=\s*'Approved'/i);
  assert.match(migration, /ORDER BY\s+access_request\.created_at DESC\s*,\s*access_request\.id DESC/i);
  assert.match(migration, /(?:pg_catalog\.)?lower\((?:pg_catalog\.)?btrim\(access_request\.email\)\)/i);
  assert.match(migration, /auth\.users/i);
  assert.match(migration, /deleted_at\s+IS NULL/i);
  assert.match(migration, /banned_until/i);
  assert.match(migration, /INSERT INTO public\.messages/i);
  assert.match(migration, /Welcome — unlock the full song library/);
  assert.match(migration, /https:\/\/www\.facebook\.com\/jayrochords/);
  assert.match(migration, /verif(?:y|ied|ication)/i);
});

test("member inbox RPCs are authenticated, scoped to approved access-request users, and leave RLS and email automation alone", () => {
  assert.ok(migrationFile, "an additive access-request welcome migration must exist");
  const definitions = [
    ["member_list_access_request_messages", /recipient_id\s*=\s*caller_id/i, /type\s*=\s*'announcement'/i],
    ["member_mark_access_request_message_read", /p_message_id/i, /message_reads/i],
    ["member_unread_access_request_message_count", /message_reads/i, /count\s*\(/i]
  ];

  for (const [name, ...behaviorChecks] of definitions) {
    const fn = extractSqlFunction(name);
    assert.match(fn, /SECURITY DEFINER/i, `${name} must use a narrow definer function`);
    assert.match(fn, /SET search_path\s*=\s*''/i, `${name} must use an empty search_path`);
    assert.match(fn, /auth\.uid\(\)/i, `${name} must bind access to auth.uid()`);
    assert.match(fn, /access_requests/i, `${name} must validate access-request approval`);
    assert.match(fn, /Approved/i, `${name} must require current Approved status`);
    assert.match(fn, /deleted_at/i, `${name} must reject deleted accounts`);
    assert.match(fn, /banned_until/i, `${name} must reject currently banned accounts`);
    for (const behavior of behaviorChecks) assert.match(fn, behavior);
    assert.match(migration, new RegExp(`ALTER FUNCTION public\\.${name}\\([^)]*\\) OWNER TO postgres`, "i"));
    assert.match(migration, new RegExp(`REVOKE ALL ON FUNCTION public\\.${name}\\([^)]*\\) FROM PUBLIC, anon`, "i"));
    assert.match(migration, new RegExp(`GRANT EXECUTE ON FUNCTION public\\.${name}\\([^)]*\\) TO authenticated`, "i"));
  }

  assert.doesNotMatch(migration, /CREATE\s+POLICY|DROP\s+POLICY|ALTER\s+POLICY/i);
  assert.doesNotMatch(migration, /access-approval-email|send_new_access_request_email|send_initial_nurture_email/i);
});

test("member inbox uses approved-access RPCs while the existing admin paths stay intact", () => {
  const load = extractFunction("loadMemberMessages");
  const mark = extractFunction("markMemberMessageRead");
  const count = extractFunction("loadMessagesUnreadCount");

  assert.match(load, /isAdminUser\(\)/);
  assert.match(load, /rpc\/member_list_access_request_messages/);
  assert.match(load, /rest\/v1\/messages\?select=/, "admins retain the existing RLS-protected table read");
  assert.match(mark, /isAdminUser\(\)/);
  assert.match(mark, /rpc\/member_mark_access_request_message_read/);
  assert.match(mark, /rpc\/mark_message_read/, "admins retain their existing read RPC");
  assert.match(count, /isAdminUser\(\)/);
  assert.match(count, /rpc\/member_unread_access_request_message_count/);
  assert.match(count, /rpc\/unread_message_count/, "admins retain their existing count RPC");
});

class FakeElement {
  constructor(tagName) {
    this.tagName = tagName;
    this.children = [];
    this.attributes = {};
    this._text = "";
  }
  set textContent(value) {
    this._text = String(value);
    this.children = [];
  }
  get textContent() {
    return this._text + this.children.map((child) => child.textContent).join("");
  }
  appendChild(child) {
    this.children.push(child);
    return child;
  }
  replaceChildren(...children) {
    this.children = children;
    this._text = "";
  }
  setAttribute(name, value) {
    this.attributes[name] = String(value);
  }
  getAttribute(name) {
    return this.attributes[name] ?? null;
  }
  set href(value) { this.setAttribute("href", value); }
  get href() { return this.getAttribute("href"); }
  set target(value) { this.setAttribute("target", value); }
  get target() { return this.getAttribute("target"); }
  set rel(value) { this.setAttribute("rel", value); }
  get rel() { return this.getAttribute("rel"); }
}

function findElement(node, predicate) {
  if (predicate(node)) return node;
  for (const child of node.children || []) {
    const found = findElement(child, predicate);
    if (found) return found;
  }
  return null;
}

test("member inbox links the Facebook page safely and leaves other markup as literal text", () => {
  const begin = html.indexOf("/* MESSAGES_HELPERS_BEGIN */");
  const end = html.indexOf("/* MESSAGES_HELPERS_END */");
  assert.ok(begin > -1 && end > begin, "message helper block must exist");
  const helperBlock = html.slice(begin, end);
  const document = {
    createElement: (tagName) => new FakeElement(tagName),
    createTextNode: (text) => {
      const node = new FakeElement("#text");
      node.textContent = text;
      return node;
    }
  };
  const helpers = new Function("document", `${helperBlock}; return { renderMemberMessages };`)(document);
  const container = new FakeElement("div");
  const bodyText = "Follow Jayro Chords: https://www.facebook.com/jayrochords <img src=x onerror=alert(1)>";

  helpers.renderMemberMessages(container, [{
    id: "msg-1",
    type: "direct",
    subject: "Welcome — unlock the full song library",
    body: bodyText,
    created_at: "2026-12-16T00:00:00Z"
  }]);

  const anchor = findElement(container, (node) => node.tagName === "a");
  assert.ok(anchor, "the Facebook page URL should be a clickable link");
  assert.equal(anchor.href, "https://www.facebook.com/jayrochords");
  assert.equal(anchor.target, "_blank");
  assert.match(anchor.rel, /noopener/);
  assert.equal(findElement(container, (node) => node.tagName === "img"), null);
  const body = findElement(container, (node) => node.tagName === "div" && node.textContent === bodyText);
  assert.ok(body, "untrusted HTML in message content must remain literal text");
});
