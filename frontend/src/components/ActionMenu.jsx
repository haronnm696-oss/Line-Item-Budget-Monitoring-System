import { useEffect, useId, useLayoutEffect, useRef, useState } from 'react';
import { actionMenuPlacement } from '../lib/actionMenuPlacement';

/**
 * A menu button (aria-haspopup="menu", aria-expanded). Escape or a click
 * outside closes it and focus returns to the button; arrow keys, Home and
 * End move between items.
 *
 * options: [{ key, label, onSelect, danger?, disabled?, note?, checked?, title? }].
 * A disabled option stays in the menu (aria-disabled) with its `note` saying
 * why. When any option has `checked` (true/false), the items are a choose-one
 * list (menuitemradio, aria-checked) and the checked one shows a ✓. `title`
 * is the hover text (e.g. a full name shown truncated). An option
 * `{ key, heading }` is a group heading: plain text, skipped by the keys.
 * `buttonLabel` (optional) is the button's aria-label and hover text.
 *
 * `fixed` places the menu with position: fixed under the button, so it is
 * not clipped by a scrolling table (.program-scroll) or a modal. It stays
 * inside the nearest [role="dialog"] (else the window), follows `align` at
 * the button's left or right edge, flips above the button when it would pass
 * the bottom, and closes when the page scrolls.
 */
export default function ActionMenu({
  buttonContent,
  menuLabel,
  options,
  disabled = false,
  describedBy,
  buttonClassName = 'program-btn',
  menuClassName = '',
  align = 'end',
  fixed = false,
  buttonLabel,
}) {
  const [open, setOpen] = useState(false);
  const [place, setPlace] = useState(null);
  const buttonRef = useRef(null);
  const menuRef = useRef(null);
  const menuId = useId();
  const isOpen = open && !disabled;

  useLayoutEffect(() => {
    if (!isOpen || !fixed) return;
    const button = buttonRef.current?.getBoundingClientRect();
    const menu = menuRef.current?.getBoundingClientRect();
    if (!button || !menu) return;
    // A modal clips what overflows it; stay inside it, else inside the window.
    const dialog = buttonRef.current.closest('[role="dialog"]')?.getBoundingClientRect();
    const bounds = dialog ?? { top: 0, right: window.innerWidth, bottom: window.innerHeight, left: 0 };
    setPlace(actionMenuPlacement({ button, menu, bounds, align }));
  }, [isOpen, fixed, align]);

  useEffect(() => {
    if (!isOpen) return undefined;
    const menu = menuRef.current;
    (menu?.querySelector('[aria-checked="true"]') ?? menu?.querySelector('[role^="menuitem"]:not([aria-disabled="true"])'))?.focus();

    function onPointer(event) {
      if (!menuRef.current?.contains(event.target) && !buttonRef.current?.contains(event.target)) {
        setOpen(false);
      }
    }
    function onScroll(event) {
      if (!menuRef.current?.contains(event.target)) setOpen(false);
    }
    document.addEventListener('mousedown', onPointer);
    if (fixed) {
      window.addEventListener('scroll', onScroll, true);
      window.addEventListener('resize', onScroll);
    }
    return () => {
      document.removeEventListener('mousedown', onPointer);
      window.removeEventListener('scroll', onScroll, true);
      window.removeEventListener('resize', onScroll);
    };
  }, [isOpen, fixed, place]);

  function toggle() {
    setPlace(null);
    setOpen((value) => !value);
  }

  function close() {
    setOpen(false);
    buttonRef.current?.focus();
  }

  function onMenuKeyDown(event) {
    const items = [...(menuRef.current?.querySelectorAll('[role^="menuitem"]') ?? [])];
    const index = items.indexOf(document.activeElement);
    if (event.key === 'Escape') {
      event.preventDefault();
      close();
    } else if (event.key === 'ArrowDown' || event.key === 'ArrowUp') {
      event.preventDefault();
      const step = event.key === 'ArrowDown' ? 1 : -1;
      items[(index + step + items.length) % items.length]?.focus();
    } else if (event.key === 'Home' || event.key === 'End') {
      event.preventDefault();
      (event.key === 'Home' ? items[0] : items[items.length - 1])?.focus();
    } else if (event.key === 'Tab') {
      setOpen(false);
    }
  }

  function choose(option) {
    if (option.disabled) return;
    setOpen(false);
    option.onSelect();
  }

  const radio = options.some((option) => !option.heading && typeof option.checked === 'boolean');

  const fixedStyle = fixed
    ? { position: 'fixed', right: 'auto', top: place?.top ?? 0, left: place?.left ?? 0, visibility: place ? 'visible' : 'hidden' }
    : undefined;

  return (
    <div className="pu-menu-wrap">
      <button
        ref={buttonRef}
        type="button"
        className={buttonClassName}
        aria-haspopup="menu"
        aria-expanded={isOpen}
        aria-controls={isOpen ? menuId : undefined}
        aria-describedby={describedBy}
        aria-label={buttonLabel}
        title={buttonLabel}
        disabled={disabled}
        onClick={toggle}
      >
        {buttonContent}
      </button>
      {isOpen && (
        <div
          ref={menuRef}
          id={menuId}
          role="menu"
          aria-label={menuLabel}
          className={`pu-menu${menuClassName ? ` ${menuClassName}` : ''}${align === 'start' ? ' is-start' : ''}`}
          style={fixedStyle}
          onKeyDown={onMenuKeyDown}
        >
          {options.map((option) => (option.heading ? (
            <div key={option.key} role="presentation" className="pu-menu-heading">{option.heading}</div>
          ) : (
            <button
              key={option.key}
              type="button"
              role={radio ? 'menuitemradio' : 'menuitem'}
              className={`pu-menu-item${option.danger ? ' danger' : ''}${radio ? ' is-radio' : ''}`}
              aria-checked={radio ? Boolean(option.checked) : undefined}
              aria-disabled={option.disabled || undefined}
              title={option.disabled ? option.note : option.title}
              onClick={() => choose(option)}
            >
              {radio && <span className="pu-menu-check" aria-hidden="true">{option.checked ? '✓' : ''}</span>}
              <span>
                {option.label}
                {option.disabled && option.note && <span className="pu-menu-note">{option.note}</span>}
              </span>
            </button>
          )))}
        </div>
      )}
    </div>
  );
}

/** The "⋯" actions menu of one table or list row. `name` names the row. */
export function RowMenu({ name, options }) {
  if (!options?.length) return null;
  return (
    <ActionMenu
      fixed
      buttonClassName="program-btn sm pd-row-menu"
      buttonContent={<><span aria-hidden="true">⋯</span><span className="pa-sr-only">Actions for {name}</span></>}
      menuLabel={`Actions for ${name}`}
      menuClassName="pd-row-menu-list"
      options={options}
    />
  );
}
