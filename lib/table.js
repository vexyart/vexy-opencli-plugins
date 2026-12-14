// this_file: lib/table.js

/** Callable in the browser through page.evaluate(rowsByHeaders, headers). */
export function rowsByHeaders(headers, root = document) {
  const normalize = (text) => text.trim().replace(/\s+/g, ' ').toLowerCase();
  const cellsOf = (row) => [...row.cells];
  const rows = [];
  for (const table of root.querySelectorAll('table')) {
    const tableRows = [...table.rows];
    const head = table.tHead?.rows[table.tHead.rows.length - 1] ?? tableRows[0];
    if (!head) continue;
    const labels = cellsOf(head).map((cell) => normalize(cell.textContent));
    const indexes = headers.map((header) => labels.indexOf(normalize(header)));
    if (indexes.some((index) => index < 0)) continue;
    const dataRows = table.tBodies?.length
      ? [...table.tBodies].flatMap((body) => [...body.rows])
      : tableRows;
    for (const row of dataRows) {
      if (row === head) continue;
      const cells = cellsOf(row);
      if (indexes.some((index) => !cells[index])) continue;
      rows.push(Object.fromEntries(headers.map((header, i) => {
        const cell = cells[indexes[i]];
        return [header, {
          text: cell.textContent.trim(),
          links: [...cell.querySelectorAll('a[href]')].map((link) => ({
            href: link.href,
            text: link.textContent.trim(),
          })),
        }];
      })));
    }
  }
  return rows;
}

/** Read the first value adjacent to a visually labeled field. */
export function textFollowingLabel(label, root = document) {
  const normalize = (text) => text.trim().replace(/\s+/g, ' ').replace(/:$/, '').toLowerCase();
  const target = normalize(label);
  for (const element of root.querySelectorAll('label,dt,th,span,p,h1,h2,h3,h4,div,strong')) {
    if (normalize(element.textContent) !== target) continue;
    const next = element.nextElementSibling ?? element.parentElement?.nextElementSibling;
    if (next?.textContent.trim()) return next.textContent.trim();
  }
  return null;
}

/**
 * Callable in the browser through page.evaluate(moneyAfterLabel, label).
 * Finds the text node that is exactly `label` (preferring <main>) and returns the
 * first amount-looking text node that follows it in document order, skipping
 * explanatory prose. Returns null while the SPA still shows placeholders.
 */
export function moneyAfterLabel(label, root = document) {
  const normalize = (text) => text.trim().replace(/\s+/g, ' ').replace(/:$/, '').toLowerCase();
  const target = normalize(label);
  const amount = /^(?:[-−]?\s*(?:US\$|[$€£¥]|[A-Z]{3})\s*[-−]?\d[\d.,\s]*|[-−]?\d[\d.,\s]*\s*[A-Z]{3})$/;
  const scopes = [root.querySelector?.('main'), root.body ?? root].filter(Boolean);
  for (const scope of scopes) {
    const texts = [];
    const walker = (root.ownerDocument ?? root).createTreeWalker(scope, 4);
    for (let node = walker.nextNode(); node; node = walker.nextNode()) {
      const text = node.textContent.trim();
      if (text) texts.push(text.replace(/\s+/g, ' '));
    }
    for (let i = 0; i < texts.length; i += 1) {
      if (normalize(texts[i]) !== target) continue;
      const found = texts.slice(i + 1, i + 7).find((text) => amount.test(text));
      if (found) return found;
    }
  }
  return null;
}
