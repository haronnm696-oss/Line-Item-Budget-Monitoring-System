import test from 'node:test';
import assert from 'node:assert/strict';
import {
  categoryRows, QUARTER_OPTIONS, quarterlyCsv, quarterlyDocumentHtml, quarterlyFileName, quarterlyTitle, quarterOf,
  quarterSeries, spentBar,
} from './quarterlyReport.js';

const fig = (allocated, spent_quarter, cumulative, remaining, used_percent) => ({ allocated, spent_quarter, cumulative, remaining, used_percent });

const report = {
  project: { id: 7, code: 'WF-001', title: 'Workflow <project>' },
  year: 2026,
  years: [2027, 2026, 2025],
  default: { year: 2026, quarter: 3 },
  quarters: [
    { quarter: 1, label: 'Q1', ps: fig(300000, 6000, 6000, 294000, 2), mooe: fig(500000, 1000, 1000, 489000, 2.2), total: fig(800000, 7000, 7000, 783000, 2.1), line_items: [] },
    { quarter: 2, label: 'Q2', ps: fig(300000, 0, 6000, 294000, 2), mooe: fig(500000, 2500, 3500, 486500, 2.7), total: fig(800000, 2500, 9500, 780500, 2.4), line_items: [] },
    {
      quarter: 3, label: 'Q3',
      ps: fig(300000, 4000, 10000, 290000, 3.3), mooe: fig(500000, 0, 3500, 486500, 2.7), total: fig(800000, 4000, 13500, 776500, 2.9),
      line_items: [
        { id: 2, category: 'PS', line_item: 'Honoraria', ...fig(300000, 4000, 10000, 290000, 3.3) },
        { id: 1, category: 'MOOE', line_item: '=Supplies', ...fig(500000, 0, 3500, 486500, 2.7) },
      ],
    },
    { quarter: 4, label: 'Q4', ps: fig(300000, 0, 10000, 290000, 3.3), mooe: fig(500000, 0, 3500, 486500, 2.7), total: fig(800000, 0, 13500, 776500, 2.9), line_items: [] },
  ],
};

test('quarter options and the printed title', () => {
  assert.deepEqual(QUARTER_OPTIONS.map((q) => q.label), ['Q1 (Jan–Mar)', 'Q2 (Apr–Jun)', 'Q3 (Jul–Sep)', 'Q4 (Oct–Dec)']);
  assert.equal(quarterlyTitle(3, 2026), 'Quarterly Financial Report · Q3 2026');
  assert.equal(quarterOf(report, 3).label, 'Q3');
  assert.equal(quarterOf(report, 9), null);
});

test('the table rows are PS, MOOE and a Total row', () => {
  const rows = categoryRows(quarterOf(report, 3));
  assert.deepEqual(rows.map((r) => r.label), ['Personal Services (PS)', 'MOOE', 'Total']);
  assert.deepEqual(rows.map((r) => r.total), [false, false, true]);
  assert.equal(rows[2].cumulative, 13500);
  // No data yet: zeros, never NaN.
  assert.deepEqual(categoryRows(null).map((r) => r.allocated), [0, 0, 0]);
});

test('spent and remaining bars cap at the allocation and flag overspending', () => {
  assert.deepEqual(spentBar(fig(500000, 0, 0, 486500, 2.7)), { allocated: 500000, spent: 13500, remaining: 486500, share: 2.7, over: false });
  const over = spentBar(fig(1000, 0, 0, -200, 120));
  assert.equal(over.share, 100);
  assert.equal(over.over, true);
  assert.equal(spentBar(fig(0, 0, 0, 0, 0)).share, 0);
});

test('spending per quarter: later quarters are marked, one scale for bars and the line', () => {
  const { quarters, top } = quarterSeries(report, 2);
  assert.deepEqual(quarters.map((q) => q.later), [false, false, true, true]);
  assert.deepEqual(quarters.map((q) => q.selected), [false, true, false, false]);
  assert.deepEqual(quarters.map((q) => q.cumulative), [7000, 9500, 13500, 13500]);
  assert.equal(top, 13500);
});

test('the CSV has every line item, then the PS, MOOE and Total rows', () => {
  const lines = quarterlyCsv(report, 3).split('\n');
  assert.equal(lines[0], 'Year,Quarter,Category,Line item,Allocated (LIB),Spent this quarter,Cumulative,Remaining,Used %');
  assert.equal(lines[1], '2026,Q3,PS,Honoraria,300000,4000,10000,290000,3.3');
  // Line item names are user text: formula guard.
  assert.match(lines[2], /^2026,Q3,MOOE,'=Supplies,500000,0,3500,486500,2\.7$/);
  assert.equal(lines[5], '2026,Q3,Total,All line items,800000,4000,13500,776500,2.9');
  assert.equal(lines.length, 6);
  assert.equal(quarterlyFileName(report, 3, 'csv'), 'WF-001-quarterly-report-2026-Q3.csv');
});

test('the PDF document has the title, the summary and one table per category', () => {
  const html = quarterlyDocumentHtml(report, 3, {
    project: report.project, preparedBy: { name: 'Pat Leader', role: 'Project Leader' }, generatedAt: new Date('2026-08-20T02:00:00Z'), assetBase: '',
  });
  assert.match(html, /<title>Quarterly Financial Report · Q3 2026 · WF-001<\/title>/);
  assert.match(html, /Workflow &lt;project&gt;/);
  assert.doesNotMatch(html, /Workflow <project>/);
  assert.match(html, /Personal Services \(PS\)/);
  assert.match(html, /Maintenance and Other Operating Expenses \(MOOE\)/);
  assert.match(html, /TOTAL PS/);
  assert.match(html, /776,500\.00/);
  assert.match(html, /Spent this quarter \(₱\)/);
});
