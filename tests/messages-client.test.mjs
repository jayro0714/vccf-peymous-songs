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
  removeAttribute(name) {
    delete this.attributes[name];
  }
}

const fakeDocument = { createElement: (tagName) => new FakeElement(tagName) };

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
       renderMemberMessages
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
