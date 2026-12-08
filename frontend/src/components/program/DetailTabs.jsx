import { nextTabKey } from '../../lib/projectDetailTabs';

/**
 * A row of tabs (role="tablist") for the project page: `segmented` (grey
 * rounded box, the chosen tab white with a thin border) or `underline`
 * (text tabs, a maroon line under the chosen one). Left / Right arrows,
 * Home and End move between tabs and choose them; only the chosen tab is in
 * the Tab order. A count shows as a small round badge (none while null).
 *
 * Each tab is `${idPrefix}-tab-${key}` and controls `${idPrefix}-panel-${key}`
 * (see TabPanel).
 */
export default function DetailTabs({ label, tabs, current, counts = {}, onSelect, idPrefix, variant = 'segmented' }) {
  const keys = tabs.map((tab) => tab.key);

  function onKeyDown(event) {
    const next = nextTabKey(keys, current, event.key);
    if (!next) return;
    event.preventDefault();
    onSelect(next);
    document.getElementById(`${idPrefix}-tab-${next}`)?.focus();
  }

  return (
    <div className={variant === 'underline' ? 'pd-subtabs' : 'pd-tabs'} role="tablist" aria-label={label} onKeyDown={onKeyDown}>
      {tabs.map((tab) => {
        const selected = tab.key === current;
        const count = counts[tab.key];
        return (
          <button
            key={tab.key}
            type="button"
            role="tab"
            id={`${idPrefix}-tab-${tab.key}`}
            aria-controls={`${idPrefix}-panel-${tab.key}`}
            aria-selected={selected}
            tabIndex={selected ? 0 : -1}
            className={`pd-tab${selected ? ' is-active' : ''}`}
            onClick={() => { if (!selected) onSelect(tab.key); }}
          >
            <span className="pd-tab-label">{tab.label}</span>
            {count != null && <span className="pd-tab-count">{count}</span>}
          </button>
        );
      })}
    </div>
  );
}

/**
 * The content of one tab. Every panel stays mounted (hidden when not
 * chosen), so switching tabs never loads a section's data again.
 */
export function TabPanel({ idPrefix, tabKey, current, children }) {
  return (
    <div
      role="tabpanel"
      id={`${idPrefix}-panel-${tabKey}`}
      aria-labelledby={`${idPrefix}-tab-${tabKey}`}
      className="pd-tab-panel"
      hidden={tabKey !== current}
      tabIndex={0}
    >
      {children}
    </div>
  );
}
