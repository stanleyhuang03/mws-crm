// Order figures derived from 金蝶出库 aggregates (Shipment, types.mjs).
// Pure, O(shipments + customers): shipments are bucketed once by customer.
//
// Comparison basis: the current month and quarter are month-to-date /
// quarter-to-date (aggregates only contain shipments up to asOf). The prior
// year uses whole months: the same calendar month, and the quarter's months up
// to and including that month, because a monthly aggregate cannot be cut at
// day level. Supply a day-level aggregate if an exact same-day comparison is
// required.
//
// Non-reported products still count: they are real revenue for the customer
// even though they are not a product family in the business analysis.

const round = (x) => Math.round(x * 1000) / 1000;
const monthIndex = (ym) => Number(ym.slice(0, 4)) * 12 + Number(ym.slice(5, 7)) - 1;

/**
 * @param {object} dataset validated dataset whose `shipments` is an array
 * @returns {object} a new dataset: customerMetrics now/prior, customers
 *   priorYearNetWan/isNew and dataQuality.priorYear derived from shipments
 */
export function deriveFromShipments(dataset) {
  const { asOf, shipments } = dataset;
  if (!Array.isArray(shipments)) return dataset;
  const current = monthIndex(asOf.slice(0, 7));
  const year = Number(asOf.slice(0, 4));
  const quarterStart = current - (current % 3);
  const yearStart = year * 12;
  const baseline = current - 12;

  const acc = new Map();
  let priorYear = false;
  for (const s of shipments) {
    const m = monthIndex(s.month);
    if (m > current) continue; // validation already rejects these
    if (m <= baseline) priorYear = true;
    let a = acc.get(s.customerCode);
    if (!a) acc.set(s.customerCode, (a = { month: 0, quarter: 0, monthPrior: 0, quarterPrior: 0, priorYear: 0, before: false }));
    if (m === current) a.month += s.amount;
    if (m >= quarterStart) a.quarter += s.amount;
    if (m === baseline) a.monthPrior += s.amount;
    if (m >= quarterStart - 12 && m <= baseline) a.quarterPrior += s.amount;
    if (m >= yearStart - 12 && m < yearStart) a.priorYear += s.amount;
    if (m < yearStart) a.before = true;
  }
  const empty = { month: 0, quarter: 0, monthPrior: 0, quarterPrior: 0, priorYear: 0, before: false };
  const of = (code) => acc.get(code) ?? empty;

  return {
    ...dataset,
    dataQuality: { ...dataset.dataQuality, priorYear },
    customers: dataset.customers.map((c) => {
      const a = of(c.code);
      return { ...c, priorYearNetWan: round(a.priorYear / 10), isNew: !a.before };
    }),
    customerMetrics: dataset.customerMetrics.map((x) => {
      const a = of(x.customerCode);
      return {
        ...x,
        monthNow: round(a.month),
        quarterNow: round(a.quarter),
        // Without a baseline the UI shows 无基期; zeros are never a comparison.
        monthPrior: priorYear ? round(a.monthPrior) : 0,
        quarterPrior: priorYear ? round(a.quarterPrior) : 0,
      };
    }),
  };
}
