import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

// No JSX renderer is set up for node:test: the landing page is checked as source.
const landing = readFileSync(new URL('./Landing.jsx', import.meta.url), 'utf8');
const css = readFileSync(new URL('../styles/global.css', import.meta.url), 'utf8');

// Returns [start, end) of the block that opens at the first "{" after `from`.
function blockRange(source, from) {
  const open = source.indexOf('{', from);
  let depth = 0;
  for (let i = open; i < source.length; i += 1) {
    if (source[i] === '{') depth += 1;
    if (source[i] === '}') {
      depth -= 1;
      if (depth === 0) return [from, i + 1];
    }
  }
  throw new Error('Unclosed block');
}

function motionBlocks(source) {
  const ranges = [];
  const marker = '@media (prefers-reduced-motion: no-preference)';
  let at = source.indexOf(marker);
  while (at !== -1) {
    ranges.push(blockRange(source, at));
    at = source.indexOf(marker, at + marker.length);
  }
  return ranges;
}

test('redundant landing sections are gone', () => {
  assert.ok(!landing.includes('Ready to get started'));
  assert.ok(!landing.includes('Works with any funder'));
  assert.ok(!landing.includes('FUNDERS'));
  assert.ok(!landing.includes('landing-cta'));
  assert.ok(!css.includes('.landing-cta'));
  assert.ok(!css.includes('.landing-funder'));
});

test('hero sample card says Total spent', () => {
  assert.ok(landing.includes('Total spent'));
  assert.ok(!landing.includes('Total disbursed'));
});

test('sections and nav links run Features, Roles, How it works', () => {
  const main = landing.slice(landing.indexOf('<main'), landing.indexOf('</main>'));
  const sections = [...main.matchAll(/<section id="(\w+)"/g)].map((m) => m[1]);
  assert.deepEqual(sections, ['features', 'roles', 'how']);

  const nav = landing.slice(landing.indexOf('landing-nav__links'), landing.indexOf('</nav>'));
  const links = [...nav.matchAll(/href="#(\w+)"/g)].map((m) => m[1]);
  assert.deepEqual(links, ['features', 'roles', 'how']);
});

test('scroll reveal uses IntersectionObserver and respects reduced motion', () => {
  assert.match(landing, /IntersectionObserver/);
  assert.match(landing, /prefers-reduced-motion: reduce/);
  assert.match(landing, /landing-anim/);
  assert.match(landing, /disconnect\(\)/);
});

test('landing animation CSS sits inside prefers-reduced-motion: no-preference', () => {
  const ranges = motionBlocks(css);
  const inside = (index) => ranges.some(([start, end]) => index >= start && index < end);
  const patterns = [/@keyframes landing-/g, /animation:landing-/g, /\[data-reveal\]/g, /\.is-visible/g];
  for (const pattern of patterns) {
    const hits = [...css.matchAll(pattern)];
    assert.ok(hits.length > 0, `expected ${pattern} in global.css`);
    for (const hit of hits) {
      assert.ok(inside(hit.index), `${pattern} at ${hit.index} is outside the motion media query`);
    }
  }
});
