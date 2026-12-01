import assert from 'node:assert/strict';
import { readFileSync } from 'node:fs';
import test from 'node:test';

// Branded dropdowns: a disabled option (e.g. a Project Leader who already leads
// an active project) must look disabled, in both the Program and the app shell.
const css = readFileSync(new URL('./global.css', import.meta.url), 'utf8');
const supportsBlock = css.slice(css.indexOf('@supports (appearance: base-select)'));

for (const shell of ['.program-shell', '.app']) {
  test(`${shell} select options: disabled ones are muted, not-allowed and never highlighted`, () => {
    const escaped = shell.replace('.', '\\.');
    const rule = supportsBlock.match(new RegExp(`${escaped} select option:disabled\\{([^}]*)\\}`));
    assert.ok(rule, `missing ${shell} select option:disabled rule`);
    assert.match(rule[1], /color:#A39A93/);
    assert.match(rule[1], /cursor:not-allowed/);

    // The native list (outside @supports) is muted too.
    assert.match(css, new RegExp(`\\n${escaped} select option:disabled\\{color:#A39A93\\}`));

    assert.match(supportsBlock, new RegExp(`${escaped} select option:not\\(:disabled\\):hover`));
    assert.match(supportsBlock, new RegExp(`${escaped} select option:not\\(:disabled\\):focus`));
    assert.doesNotMatch(supportsBlock, new RegExp(`${escaped} select option:(hover|focus)`));
  });
}
