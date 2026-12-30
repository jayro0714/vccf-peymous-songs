import test from "node:test";
import assert from "node:assert/strict";
import fs from "node:fs";
import path from "node:path";
import { fileURLToPath } from "node:url";

const root = path.resolve(path.dirname(fileURLToPath(import.meta.url)), "..");
const html = fs.readFileSync(path.join(root, "index.html"), "utf8");

function getFunctionSource(name) {
  const match = html.match(new RegExp(`function ${name}\\s*\\([^)]*\\)\\s*\\{`));
  assert.ok(match, `expected function ${name}`);
  const start = match.index;
  const braceStart = html.indexOf("{", start);
  let depth = 0;
  for (let index = braceStart; index < html.length; index += 1) {
    if (html[index] === "{") depth += 1;
    if (html[index] === "}") depth -= 1;
    if (depth === 0) return html.slice(start, index + 1);
  }
  assert.fail(`expected a closing brace for ${name}`);
}

function getStyles() {
  const styleStart = html.lastIndexOf("<style");
  const styleEnd = html.indexOf("</style>", styleStart);
  assert.ok(styleStart >= 0 && styleEnd > styleStart, "expected the app stylesheet");
  return html.slice(styleStart, styleEnd);
}

test("setlist playback exposes an accessible fullscreen toggle with a compact mobile label", () => {
  const button = html.match(/<button[^>]*id="setlistFullscreenButton"[^>]*>[\s\S]*?<\/button>/);
  assert.ok(button, "expected a fullscreen button in the setlist playback controls");
  assert.match(button[0], /aria-label="Enter full screen"/);
  assert.match(button[0], /aria-pressed="false"/);
  assert.match(button[0], /class="setlist-fullscreen-label">Full Screen</);
  assert.match(button[0], /class="setlist-fullscreen-mobile-label">Full</);
});

test("fullscreen can be toggled, exited with Escape, and exits when setlist playback stops", () => {
  const toggle = getFunctionSource("toggleSetlistFullscreen");
  const exit = getFunctionSource("exitSetlistFullscreen");
  const escapeHandler = getFunctionSource("handleSetlistFullscreenKeydown");
  const stop = getFunctionSource("stopSetlistPlayback");

  assert.match(toggle, /classList\.toggle\(["']setlist-fullscreen["']/);
  assert.match(toggle, /aria-pressed/);
  assert.match(toggle, /setlist-fullscreen-label/);
  assert.match(toggle, /setlist-fullscreen-mobile-label/);
  assert.match(exit, /classList\.remove\(["']setlist-fullscreen["']/);
  assert.match(exit, /setlist-fullscreen-label/);
  assert.match(exit, /setlist-fullscreen-mobile-label/);
  assert.doesNotMatch(toggle + exit, /document\.body\.classList/);
  assert.match(escapeHandler, /event\.key\s*===?\s*["']Escape["']/);
  assert.match(escapeHandler, /exitSetlistFullscreen\(/);
  assert.match(stop, /exitSetlistFullscreen\(/);
  assert.match(html, /addEventListener\(["']keydown["'],\s*handleSetlistFullscreenKeydown\)/);
});

test("fullscreen reading styles stay scoped to the song page and retain the chord reader", () => {
  const css = getStyles();
  assert.match(css, /#songPage\.setlist-fullscreen\s*\{[^}]*position:\s*fixed/s);
  assert.match(css, /#songPage\.setlist-fullscreen\s+\.song-page-header\s*\{[^}]*display:\s*none/s);
  assert.match(css, /#songPage\.setlist-fullscreen\s+\.song-navigation\s*\{[^}]*display:\s*none/s);
  assert.match(css, /#songPage\.setlist-fullscreen\s+\.song-feedback\s*\{[^}]*display:\s*none/s);
  assert.match(css, /#songPage\.setlist-fullscreen\s+\.site-footer\s*\{[^}]*display:\s*none/s);
  assert.match(css, /#songPage\.setlist-fullscreen\s+#chords\s*\{/);
  assert.match(css, /#songPage\.setlist-fullscreen\s+#setlistPlaybackControls\s*\{/);
  assert.match(css, /#songPage #setlistFullscreenButton \.setlist-fullscreen-label\s*\{[^}]*display:\s*none/s);
  assert.match(css, /#songPage #setlistFullscreenButton \.setlist-fullscreen-mobile-label\s*\{[^}]*display:\s*inline/s);
  assert.doesNotMatch(css, /body\.setlist-fullscreen-open/);
});
