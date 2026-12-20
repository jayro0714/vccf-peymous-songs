import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const html = fs.readFileSync(path.join(root, "index.html"), "utf8");

function getRule(block, selector) {
  const start = block.indexOf(selector);
  assert.ok(start >= 0, `expected a CSS rule for ${selector}`);
  const end = block.indexOf("}", start);
  assert.ok(end > start, `expected a closing brace for ${selector}`);
  return block.slice(start, end);
}

test("mobile setlist playback controls stay compact and keep all actions in one row", () => {
  const styleStart = html.lastIndexOf("<style");
  const styleEnd = html.indexOf("</style>", styleStart);
  assert.ok(styleStart >= 0 && styleEnd > styleStart, "expected the app stylesheet");
  const css = html.slice(styleStart, styleEnd);
  const mediaStart = css.lastIndexOf("@media (max-width: 600px)");
  assert.ok(mediaStart >= 0, "expected the final phone-width media query");
  const mobile = css.slice(mediaStart);

  const controls = getRule(mobile, "#setlistPlaybackControls");
  const status = getRule(mobile, "#setlistPlaybackStatus");
  const buttons = getRule(mobile, "#setlistPlaybackControls button");

  assert.match(controls, /padding:\s*5px\s+6px/);
  assert.match(status, /white-space:\s*nowrap/);
  assert.match(status, /overflow:\s*hidden/);
  assert.match(status, /text-overflow:\s*ellipsis/);
  assert.match(buttons, /flex:\s*1\s+1\s+0/);
  assert.match(buttons, /min-height:\s*36px/);
  assert.match(buttons, /min-width:\s*0/);
  assert.match(html, /id="setlistPreviousButton"/);
  assert.match(html, /id="setlistNextButton"/);
  assert.match(html, /id="printSetlistButton"/);
  assert.match(html, /id="stopSetlistButton"/);
});
