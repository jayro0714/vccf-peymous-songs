import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const html = fs.readFileSync(path.join(root, "index.html"), "utf8");

/* ---------- minimal DOM stand-in (no external dependencies) ---------- */

class FakeElement {
  constructor(tagName) {
    this.tagName = tagName;
    this.children = [];
    this.className = "";
    this.hidden = false;
    this.style = {};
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
    return Object.prototype.hasOwnProperty.call(this.attributes, name)
      ? this.attributes[name]
      : null;
  }
  removeAttribute(name) {
    delete this.attributes[name];
  }
}

const fakeDocument = {
  createElement: (tagName) => new FakeElement(tagName),
  createTextNode: (text) => {
    const node = new FakeElement("#text");
    node.textContent = text;
    return node;
  }
};

function loadMessageHelpers() {
  const begin = html.indexOf("/* MESSAGES_HELPERS_BEGIN */");
  const end = html.indexOf("/* MESSAGES_HELPERS_END */");
  assert.ok(begin > -1, "index.html must contain MESSAGES_HELPERS_BEGIN marker");
  assert.ok(end > begin, "index.html must contain MESSAGES_HELPERS_END marker");

  const block = html.slice(begin, end);
  const factory = new Function(
    "document",
    `${block}
     return {
       ADMIN_MESSAGE_SUBJECT_MAX,
       ADMIN_MESSAGE_BODY_MAX,
       normalizeAdminMessageForm,
       buildAdminMessagePreview,
       isMessagePreviewCurrent,
       adminMessageRequiresConfirmation,
       adminMessageRecipientRowVisible,
       formatAdminMessageRecipientOption,
       renderAdminMessagePreview,
       renderMemberMessages,
       renderMessagesUnreadBadge,
       normalizeMessagesUnreadCount
     };`
  );
  return { block, helpers: factory(fakeDocument) };
}

const extractFunction = (name) => {
  const start = html.indexOf(`function ${name}(`);
  assert.ok(start > -1, `expected function ${name} in index.html`);
  const open = html.indexOf("{", start);
  assert.ok(open > -1, `expected a body for function ${name}`);
  let depth = 0;
  for (let i = open; i < html.length; i++) {
    if (html[i] === "{") depth++;
    if (html[i] === "}") {
      depth--;
      if (depth === 0) return html.slice(start, i + 1);
    }
  }
  throw new Error(`unbalanced body for function ${name}`);
};

/* ---------- navigation wiring ---------- */

test("admin Messages section is reachable from desktop and mobile admin nav", () => {
  assert.match(html, /<button id="adminManageMessagesTab"[^>]*>Messages<\/button>/);
  assert.match(html, /data-admin-mobile-tab="adminManageMessagesTab">Messages<\/button>/);
  assert.match(html, /<div id="adminManageMessagesSection"/);

  const sectionsMap = html.slice(
    html.indexOf("function setAdminManageSection(section)"),
    html.indexOf("async function loadAdminAccessRequests")
  );
  assert.match(sectionsMap, /messages:\s*document\.getElementById\("adminManageMessagesSection"\)/);
  assert.match(sectionsMap, /messages:\s*document\.getElementById\("adminManageMessagesTab"\)/);
  assert.match(sectionsMap, /if \(section === "messages"\) loadAdminMessageRecipients\(\);/);

  assert.match(html, /document\.getElementById\("adminManageMessagesTab"\)\.addEventListener/);
});

test("member Messages inbox is reachable from desktop and mobile member nav", () => {
  const primaryNav = html.slice(html.indexOf("<nav id=\"homePrimaryNav\""), html.indexOf("</nav>", html.indexOf("<nav id=\"homePrimaryNav\"")));
  const bottomNav = html.slice(html.indexOf("<nav id=\"memberBottomNav\""), html.indexOf("</nav>", html.indexOf("<nav id=\"memberBottomNav\"")));

  assert.match(primaryNav, /data-member-view="messages"/, "desktop nav needs a Messages link");
  assert.match(bottomNav, /data-member-view="messages"/, "mobile bottom nav needs a Messages link");
  assert.match(html, /<section id="messagesView" class="app-view app-view-messages"/);
  assert.match(html, /<div id="memberMessagesList"/);

  const destination = html.slice(
    html.indexOf("function setMemberDestination(view)"),
    html.indexOf("function showLibrary()")
  );
  assert.match(destination, /messagesView/);
  assert.match(destination, /destination === "messages"/);

  const clickHandler = html.slice(
    html.indexOf('document.querySelectorAll("[data-member-view]")'),
    html.indexOf("const mobileNavToggle")
  );
  assert.match(clickHandler, /messages/, "member nav click handler must route to the Messages view");
});

test("Messages view follows existing responsive breakpoints and themes", () => {
  // The mobile bottom nav keeps one column per destination at <=900px.
  assert.match(html, /grid-template-columns: repeat\(4, minmax\(0, 1fr\)\)/);

  const responsiveSelectors = html
    .split("\n")
    .filter((line) => /#libraryView, #setlistsView/.test(line));
  assert.ok(
    responsiveSelectors.length >= 4,
    "expected the shared app-view padding rules at desktop/tablet/mobile breakpoints"
  );
  for (const line of responsiveSelectors) {
    assert.match(line, /#messagesView/, `Messages view missing from responsive rule: ${line.trim()}`);
  }

  // New message surfaces must use theme tokens so light mode keeps working.
  const start = html.indexOf("/* MESSAGES_STYLES_BEGIN */");
  const end = html.indexOf("/* MESSAGES_STYLES_END */");
  assert.ok(start > -1 && end > start, "message styles must be declared in a marked block");
  const styles = html.slice(start, end);
  assert.match(styles, /var\(--jc-surface\)/);
  assert.match(styles, /var\(--jc-text\)/);
  assert.match(styles, /var\(--jc-muted\)/);
  assert.doesNotMatch(styles, /#cbd5e1|#94a3b8|#294e79/, "hard-coded dark colors break light mode");
});

test("existing Site Note behavior is preserved", () => {
  assert.match(html, /<button id="adminManageNoteTab"[^>]*>Site Note<\/button>/);
  assert.match(html, /data-admin-mobile-tab="adminManageNoteTab">Site Note<\/button>/);
  assert.match(html, /id="adminSaveSiteNoteButton"/);
  assert.match(html, /function renderSiteNote\(note\)/);
  assert.match(html, /function saveAdminSiteNote\(\)/);
  assert.match(html, /id="siteNoteDisplay"/);
  assert.match(html, /note:\s*document\.getElementById\("adminManageNoteSection"\)/);
});

/* ---------- send-mode + preview behavior ---------- */

test("direct mode requires one approved recipient, announcement mode clears it", () => {
  const { helpers } = loadMessageHelpers();

  const direct = helpers.normalizeAdminMessageForm({
    type: "direct",
    recipientId: "  abc-123  ",
    subject: "  Rehearsal at 7pm  ",
    body: "  See you Friday.  "
  });
  assert.equal(direct.type, "direct");
  assert.equal(direct.recipientId, "abc-123");
  assert.equal(direct.subject, "Rehearsal at 7pm");
  assert.equal(direct.body, "See you Friday.");
  assert.deepEqual(direct.errors, []);
  assert.equal(direct.valid, true);

  const directWithoutRecipient = helpers.normalizeAdminMessageForm({
    type: "direct",
    recipientId: "",
    subject: "Hello",
    body: "Hi"
  });
  assert.equal(directWithoutRecipient.valid, false);
  assert.match(directWithoutRecipient.errors.join(" "), /recipient/i);

  const announcement = helpers.normalizeAdminMessageForm({
    type: "announcement",
    recipientId: "abc-123",
    subject: "Sunday service",
    body: "Bring stands."
  });
  assert.equal(announcement.type, "announcement");
  assert.equal(announcement.recipientId, "", "announcement must not target one account");
  assert.equal(announcement.valid, true);

  assert.equal(helpers.adminMessageRecipientRowVisible("direct"), true);
  assert.equal(helpers.adminMessageRecipientRowVisible("announcement"), false);
});

test("recipient options show name and email so duplicate names stay unambiguous", () => {
  const { helpers } = loadMessageHelpers();

  // Both present: name first, email in parentheses.
  assert.equal(
    helpers.formatAdminMessageRecipientOption("Maria Cruz", "maria@example.com"),
    "Maria Cruz (maria@example.com)"
  );

  // Whitespace-only name must fall back to the email alone.
  assert.equal(
    helpers.formatAdminMessageRecipientOption("   ", "maria@example.com"),
    "maria@example.com"
  );
  assert.equal(
    helpers.formatAdminMessageRecipientOption(null, "maria@example.com"),
    "maria@example.com"
  );

  // Both blank: a neutral, non-identifying fallback.
  assert.equal(helpers.formatAdminMessageRecipientOption("", ""), "Approved account");
  assert.equal(helpers.formatAdminMessageRecipientOption("   ", "  "), "Approved account");
  assert.equal(helpers.formatAdminMessageRecipientOption(undefined, undefined), "Approved account");

  // Blank email keeps the name alone rather than dangling parentheses.
  assert.equal(helpers.formatAdminMessageRecipientOption("Maria Cruz", ""), "Maria Cruz");
  assert.equal(helpers.formatAdminMessageRecipientOption("Maria Cruz", "   "), "Maria Cruz");
});

test("subject and body bounds match the migration contract", () => {
  const { helpers } = loadMessageHelpers();
  assert.equal(helpers.ADMIN_MESSAGE_SUBJECT_MAX, 200);
  assert.equal(helpers.ADMIN_MESSAGE_BODY_MAX, 5000);

  const tooLong = helpers.normalizeAdminMessageForm({
    type: "announcement",
    subject: "x".repeat(201),
    body: "y".repeat(5001)
  });
  assert.equal(tooLong.valid, false);
  assert.equal(tooLong.errors.length, 2);

  const empty = helpers.normalizeAdminMessageForm({
    type: "announcement",
    subject: "   ",
    body: "  \n "
  });
  assert.equal(empty.valid, false);
  assert.equal(empty.errors.length, 2);
});

test("preview must be refreshed before sending", () => {
  const { helpers } = loadMessageHelpers();

  const form = { type: "direct", recipientId: "abc", subject: "Hello", body: "Hi" };
  const preview = helpers.buildAdminMessagePreview(form, "Maria Cruz");
  assert.equal(preview.audience, "Maria Cruz");
  assert.equal(preview.subject, "Hello");
  assert.equal(helpers.isMessagePreviewCurrent(preview, form), true);

  const stale = { ...form, body: "Hi (edited)" };
  assert.equal(helpers.isMessagePreviewCurrent(preview, stale), false, "edited body invalidates preview");
  assert.equal(helpers.isMessagePreviewCurrent(null, form), false);

  const announcementPreview = helpers.buildAdminMessagePreview(
    { type: "announcement", subject: "Note", body: "Body" },
    "ignored name"
  );
  assert.equal(announcementPreview.audience, "All approved members");
});

test("only announcements require an explicit confirmation", () => {
  const { helpers } = loadMessageHelpers();
  assert.equal(helpers.adminMessageRequiresConfirmation("announcement"), true);
  assert.equal(helpers.adminMessageRequiresConfirmation("direct"), false);
});

test("send flow gates on preview and confirms announcements", () => {
  const send = extractFunction("sendAdminMessage");
  assert.match(send, /isMessagePreviewCurrent\(/, "send must require a current preview");
  assert.match(send, /adminMessageRequiresConfirmation\(/, "send must consult the confirmation rule");
  assert.match(send, /confirm\(/, "send must ask for confirmation when required");
  assert.match(send, /admin_send_message/, "send goes through the SECURITY DEFINER RPC");
  assert.match(send, /isAdminUser\(\)/, "send must be admin gated in the client too");
  assert.doesNotMatch(send, /innerHTML/);
});

/* ---------- secure rendering ---------- */

test("admin preview renders message content with textContent only", () => {
  const { block, helpers } = loadMessageHelpers();
  assert.doesNotMatch(block, /innerHTML/, "message helpers must never assign innerHTML");

  const container = new FakeElement("div");
  const preview = helpers.buildAdminMessagePreview(
    { type: "direct", recipientId: "abc", subject: "Hi <b>there</b>", body: "<img src=x onerror=alert(1)>" },
    "Ana <script>"
  );

  assert.equal(helpers.renderAdminMessagePreview(container, preview), true);
  assert.equal(container.hidden, false);
  assert.equal(container.children.length, 3);

  const rendered = container.textContent;
  assert.match(rendered, /To: Ana <script>/);
  assert.match(rendered, /Hi <b>there<\/b>/);
  assert.match(rendered, /<img src=x onerror=alert\(1\)>/);
  assert.equal(rendered.includes("<img"), true, "markup stays literal text");
  assert.equal("innerHTML" in container, false);
  for (const child of container.children) {
    assert.equal("innerHTML" in child, false);
  }

  const hidden = new FakeElement("div");
  assert.equal(helpers.renderAdminMessagePreview(hidden, null), false);
  assert.equal(hidden.hidden, true);
});

test("member inbox renders direct messages and announcements safely", () => {
  const { helpers } = loadMessageHelpers();
  const list = new FakeElement("div");

  helpers.renderMemberMessages(list, [
    {
      id: "1",
      type: "announcement",
      subject: "Sunday <u>service</u>",
      body: "Bring <script>alert('x')</script> stands.",
      created_at: "2026-12-15T10:00:00.000Z"
    },
    {
      id: "2",
      type: "direct",
      subject: "Key change",
      body: "Let's do it in G.",
      created_at: "2026-12-14T10:00:00.000Z"
    }
  ]);

  assert.equal(list.children.length, 2);
  const [announcement, direct] = list.children;
  assert.match(announcement.textContent, /Sunday <u>service<\/u>/);
  assert.match(announcement.textContent, /Bring <script>alert\('x'\)<\/script> stands\./);
  assert.match(announcement.textContent, /Announcement/);
  assert.match(direct.textContent, /Direct message/);
  assert.equal("innerHTML" in announcement, false);
  assert.equal("innerHTML" in direct, false);

  const empty = new FakeElement("div");
  helpers.renderMemberMessages(empty, []);
  assert.equal(empty.textContent, "No messages yet.");
});

/* ---------- unread badge ---------- */

test("unread badge sits on the desktop and mobile Messages links", () => {
  const primaryNavStart = html.indexOf('<nav id="homePrimaryNav"');
  const primaryNav = html.slice(primaryNavStart, html.indexOf("</nav>", primaryNavStart));
  const bottomNavStart = html.indexOf('<nav id="memberBottomNav"');
  const bottomNav = html.slice(bottomNavStart, html.indexOf("</nav>", bottomNavStart));

  const desktopLink = primaryNav.match(/<a href="#messagesView"[^>]*>[\s\S]*?<\/a>/);
  const mobileLink = bottomNav.match(/<a href="#messagesView"[^>]*>[\s\S]*?<\/a>/);
  assert.ok(desktopLink, "desktop Messages link is missing");
  assert.ok(mobileLink, "mobile Messages link is missing");

  assert.match(desktopLink[0], /data-messages-unread-badge/);
  assert.match(desktopLink[0], /\bhidden\b/, "badge starts hidden until a count arrives");
  assert.match(mobileLink[0], /data-messages-unread-badge/);
  assert.match(mobileLink[0], /\bhidden\b/, "badge starts hidden until a count arrives");

  assert.equal(
    (html.match(/data-messages-unread-badge hidden/g) || []).length,
    2,
    "exactly one badge each for the desktop and the mobile Messages link"
  );

  const badges = html.match(/<span class="messages-unread-badge"[^>]*><\/span>/g) || [];
  assert.equal(badges.length, 2, "badges are empty spans filled with textContent at runtime");
  for (const badge of badges) assert.doesNotMatch(badge, /innerHTML/);
});

test("unread badge shows the exact count and hides at zero", () => {
  const { helpers } = loadMessageHelpers();
  const badge = new FakeElement("span");

  assert.equal(helpers.renderMessagesUnreadBadge(badge, 1), 1);
  assert.equal(badge.textContent, "1");
  assert.equal(badge.hidden, false);

  assert.equal(helpers.renderMessagesUnreadBadge(badge, 2), 2);
  assert.equal(badge.textContent, "2");
  assert.equal(badge.hidden, false);

  assert.equal(helpers.renderMessagesUnreadBadge(badge, 42), 42, "count is exact, never capped");
  assert.equal(badge.textContent, "42");

  helpers.renderMessagesUnreadBadge(badge, 0);
  assert.equal(badge.hidden, true, "zero unread must hide the badge");
  assert.equal(badge.textContent, "", "a hidden badge carries no leftover number");

  for (const junk of [-3, NaN, null, undefined, "", "abc", 2.5]) {
    helpers.renderMessagesUnreadBadge(badge, junk);
    assert.equal(badge.hidden, true, "expected hidden for " + String(junk));
    assert.equal(badge.textContent, "");
  }

  assert.equal(helpers.renderMessagesUnreadBadge(null, 5), 0);
});

test("unread count comes from the count RPC and is written to both badges", () => {
  const load = extractFunction("loadMessagesUnreadCount");
  assert.match(load, /rest\/v1\/rpc\/unread_message_count/, "count comes from the SECURITY DEFINER RPC");
  assert.match(load, /method:\s*"POST"/, "RPCs are invoked as POST");
  assert.match(load, /if \(!response\.ok\)/, "failed counts are not rendered");
  assert.match(load, /applyMessagesUnreadCount\(/);
  assert.doesNotMatch(
    load,
    /memberMessagesList/,
    "the badge never derives its value from inbox rows; the server owns the contract"
  );
  assert.doesNotMatch(load, /innerHTML/);

  const apply = extractFunction("applyMessagesUnreadCount");
  assert.match(apply, /data-messages-unread-badge/, "updates every badge in the document");
  assert.match(apply, /renderMessagesUnreadBadge\(/);
  assert.match(apply, /aria-label/, "the link's accessible name carries the count too");
  assert.doesNotMatch(apply, /innerHTML/);
});

test("dashboard open loads the unread count", () => {
  const showHome = extractFunction("showHome");
  assert.match(showHome, /loadMessagesUnreadCount\(\)/, "the dashboard must load the count when it opens");
  assert.match(showHome, /getStoredToken\(\)/, "the count load is gated on a signed-in session");
  assert.doesNotMatch(showHome, /innerHTML/);
});

test("mark-read runs only when a message is opened, then the count refreshes", () => {
  const render = extractFunction("renderMemberMessages");
  assert.doesNotMatch(render, /mark_message_read/, "rendering the inbox must not mark anything read");
  assert.doesNotMatch(render, /loadMessagesUnreadCount/, "rendering must not fire network calls");
  assert.doesNotMatch(render, /innerHTML/);
  assert.match(render, /onOpen/, "each card wires an open handler");

  const load = extractFunction("loadMemberMessages");
  assert.match(load, /onOpen:\s*markMemberMessageRead/, "opening a message triggers mark-read");

  const mark = extractFunction("markMemberMessageRead");
  assert.match(mark, /rest\/v1\/rpc\/mark_message_read/, "mark-read goes through the SECURITY DEFINER RPC");
  assert.match(mark, /p_message_id/, "only the message id is sent; the caller comes from auth.uid()");
  assert.doesNotMatch(mark, /user_id\s*:/, "the client can never choose whose read row is written");
  assert.doesNotMatch(mark, /innerHTML/);

  const markAt = mark.indexOf("mark_message_read");
  const refreshAt = mark.indexOf("loadMessagesUnreadCount");
  assert.ok(markAt > -1, "mark-read RPC is called");
  assert.ok(refreshAt > -1, "the count is refreshed");
  assert.ok(markAt < refreshAt, "the count refresh happens after the mark-read RPC resolves");

  const count = extractFunction("loadMessagesUnreadCount");
  assert.doesNotMatch(count, /mark_message_read/, "counting a message must not mark it read");
});

test("member inbox identifies the sender as Jayro without an email address", () => {
  const { helpers } = loadMessageHelpers();
  const list = new FakeElement("div");

  helpers.renderMemberMessages(list, [
    { id: "m1", type: "direct", subject: "Hello", body: "Hi", created_at: "2026-12-15T10:00:00.000Z" }
  ]);

  const senderLabel = list.children[0].children[0].textContent;
  assert.ok(senderLabel.startsWith("From Jayro"), "recipient should see Jayro as the sender");
  assert.ok(!/@|email/i.test(senderLabel), "sender label must not expose an email");
});

test("each inbox message opens through an accessible control that marks it read", () => {
  const { helpers } = loadMessageHelpers();
  const list = new FakeElement("div");
  const opened = [];

  const rows = [
    { id: "m1", type: "direct", subject: "Hi", body: "Secret <b>body</b>", created_at: "2026-12-15T10:00:00.000Z" },
    { id: "m2", type: "announcement", subject: "Note", body: "All hands", created_at: "2026-12-14T10:00:00.000Z" }
  ];

  helpers.renderMemberMessages(list, rows, { onOpen: (row) => opened.push(row.id) });
  assert.equal(list.children.length, 2);

  const [first, second] = list.children;
  const toggle = first.children.find((child) => String(child.tagName).toLowerCase() === "button");
  assert.ok(toggle, "every message card needs a real <button> control");
  assert.equal(toggle.type, "button", "the control must not submit anything");
  assert.equal(toggle.getAttribute("aria-expanded"), "false", "collapsed by default");
  assert.match(toggle.textContent, /\S/, "the control has a visible text label");

  const body = first.children.find(
    (child) => child.getAttribute("id") === toggle.getAttribute("aria-controls")
  );
  assert.ok(body, "aria-controls must point at this message's body");
  assert.equal(body.hidden, true, "the body starts collapsed");
  assert.equal("innerHTML" in body, false, "message content stays textContent-only");
  assert.equal("innerHTML" in toggle, false);

  // Opening expands, reveals and marks only this message read.
  toggle.onclick();
  assert.equal(toggle.getAttribute("aria-expanded"), "true");
  assert.equal(body.hidden, false);
  assert.deepEqual(opened, ["m1"]);

  // Collapsing again must not mark anything.
  toggle.onclick();
  assert.equal(toggle.getAttribute("aria-expanded"), "false");
  assert.equal(body.hidden, true);
  assert.deepEqual(opened, ["m1"], "closing a message must not mark it read");

  // The second card keeps its own independent state.
  const secondToggle = second.children.find((child) => String(child.tagName).toLowerCase() === "button");
  assert.equal(secondToggle.getAttribute("aria-expanded"), "false");
  assert.deepEqual(opened, ["m1"], "opening one message must not touch another");

  // Rendering alone never opens or marks anything.
  const fresh = new FakeElement("div");
  helpers.renderMemberMessages(fresh, rows, {
    onOpen: () => {
      throw new Error("rendering must not open a message");
    }
  });
  assert.deepEqual(opened, ["m1"]);
});
