/**
 * Where a fixed ActionMenu goes: viewport-relative top/left, kept inside the
 * nearest `[role="dialog"]` when there is one (a modal clips what overflows
 * it), else inside the window. A menu that would pass the bottom edge opens
 * above the button when it fits there; otherwise it is pinned to the bottom
 * margin. The left edge follows `align` ("start": the button's left, "end":
 * the button's right minus the menu's width) and is clamped so a menu near a
 * dialog's left edge never runs off it. Numbers are pixels.
 */
export function actionMenuPlacement({ button, menu, bounds, align = 'end', gap = 6, margin = 8 }) {
  const below = button.bottom + gap;
  const above = button.top - gap - menu.height;
  let top = below;
  if (below + menu.height > bounds.bottom - margin) {
    top = above >= bounds.top + margin
      ? above
      : Math.max(bounds.top + margin, bounds.bottom - menu.height - margin);
  }

  const wanted = align === 'start' ? button.left : button.right - menu.width;
  const left = Math.max(bounds.left + margin, Math.min(wanted, bounds.right - menu.width - margin));

  return { top, left };
}
