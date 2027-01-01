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

const css = getStyles();

// Every holiday-only rule in the stylesheet. The admin song checkbox styling
// is functional UI for the is_christmas column and must survive, as must the
// plain #homeChristmasFilter sizing rule, which carries layout only.
const holidayCssLines = css
  .split("\n")
  .filter((line) => /christmas/i.test(line))
  .filter((line) => !/admin-song-christmas-toggle/.test(line))
  .filter((line) => !/#homeChristmasFilter/.test(line))
  .map((line) => line.trim());

test("song library has no snowfall overlay markup", () => {
  assert.doesNotMatch(html, /id="christmasPageDecorations"/);
  assert.doesNotMatch(html, /christmas-page-decorations/);
  assert.doesNotMatch(html, /christmas-page-snowflake/);
  assert.doesNotMatch(html, /❄/);
});

test("song library styles drop holiday decorations, keyframes, and reduced-motion rules", () => {
  assert.deepEqual(
    holidayCssLines,
    [],
    "only the admin song christmas toggle styling may mention christmas"
  );
  assert.doesNotMatch(css, /@keyframes\s+christmas/i);
  assert.doesNotMatch(css, /christmasTwinkle|christmasIceCrystal|christmasPageSnowfall/);
  assert.doesNotMatch(css, /prefers-reduced-motion[\s\S]{0,400}?christmas/i);
  assert.doesNotMatch(css, /\.song-alphabet\s+[^{]*christmas/i);
  assert.doesNotMatch(css, /body\.light-mode\s+[^{]*christmas/i);
});

test("Christmas filter is a plain neutral text button with an accessible toggle", () => {
  const build = getFunctionSource("buildSongAlphabet");

  assert.match(build, /christmasFilter\.id = "homeChristmasFilter"/);
  assert.match(build, /christmasFilter\.textContent = "Christmas"/);
  assert.doesNotMatch(build, /christmasFilter\.innerHTML/);
  assert.doesNotMatch(build, /<svg/i, "no Santa-hat or ice-crystal SVG");
  assert.doesNotMatch(build, /snowflake|ice-crystal|filter-icon/i);
  assert.doesNotMatch(build, /christmas-alphabet-filter/, "no holiday-only class or styling hook");

  // Same shape as the ordinary alphabet buttons: plain class, toggle state,
  // and the ordinary .song-alphabet button styling (incl. .active).
  assert.match(build, /christmasFilter\.className = selectedHomeChristmas \? "active" : ""/);
  assert.match(build, /christmasFilter\.setAttribute\("aria-pressed", selectedHomeChristmas \? "true" : "false"\)/);
  assert.match(build, /christmasFilter\.setAttribute\("aria-label"/);
  assert.match(build, /christmasFilter\.setAttribute\("title"/);
  assert.match(build, /christmasFilter\.addEventListener\("click"/);
});

test("Christmas filter keeps its existing state, toggle, and refresh behavior", () => {
  const build = getFunctionSource("buildSongAlphabet");
  assert.match(build, /selectedHomeChristmas = !selectedHomeChristmas/);
  assert.match(build, /selectedHomeLetter = "ALL"/);
  assert.match(build, /refreshHomeAlphabet\(\)/);
  assert.match(build, /displaySongs\(songs\)/);
  assert.match(html, /refreshHomeAlphabet\(\);/);
});

test("Christmas filter button keeps its text width and never wraps", () => {
  const rule = css.match(/#homeChristmasFilter\s*\{[^}]*\}/);
  assert.ok(rule, "expected a scoped #homeChristmasFilter sizing rule");
  const declarations = rule[0];

  // The label must stay on one line...
  assert.match(declarations, /white-space:\s*nowrap/);
  // ...and the button must never be narrower than that label: no shrinking in
  // the alphabet row, and an intrinsic floor in the mobile grid.
  assert.match(declarations, /flex:\s*0\s+0\s+auto/);
  assert.match(
    declarations,
    /min-width:\s*max-content/,
    "button must be at least as wide as its own label"
  );
  // The mobile alphabet is a 7-column grid whose tracks are narrower than the
  // word "Christmas", so the button needs its own room to avoid spilling past
  // the button box and pushing the document wider than the viewport.
  assert.match(declarations, /grid-column:\s*span\s+2/);
  // Sizing only: this rule must not reintroduce festive decoration.
  assert.doesNotMatch(
    declarations,
    /background|border-color|box-shadow|animation|linear-gradient/i
  );
});

test("Christmas song data handling, filtering, and admin toggle stay intact", () => {
  assert.match(html, /let selectedHomeChristmas = false;/);
  assert.match(html, /function isChristmasSong\(song\)/);
  assert.match(html, /function filterSongsByChristmas\(list\)/);
  assert.match(html, /song\.is_christmas === true/);
  assert.match(html, /filterSongsByChristmas\(availableSongs\)/);
  assert.match(html, /select=name,is_christmas&order=name\.asc/);
  assert.match(html, /id="adminSongChristmas"/);
  assert.match(html, /\.admin-song-christmas-toggle/);
  assert.match(html, /is_christmas: isChristmas/);
  assert.match(getFunctionSource("filterHomeSongs"), /selectedHomeChristmas/);
});
