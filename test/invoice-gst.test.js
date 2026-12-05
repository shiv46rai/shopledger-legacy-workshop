var test = require('node:test');
var assert = require('node:assert/strict');

var pricing = require('../lib/pricing');
var invoice = require('../lib/invoice');
var reports = require('../lib/reports');

function mixedRateItems() {
  return [
    { id: 1, sku: 'RICE-1', name: 'Rice', hsn: '1006', price: 100, qty: 1 },
    { id: 2, sku: 'TEA-1', name: 'Tea', hsn: '0902', price: 200, qty: 1 }
  ];
}

function billedOrder(items, coupon) {
  var totals = pricing.computeTotals(items, coupon || '');
  return {
    id: 1001,
    date: '05/12/2026',
    customer: 'Test Customer',
    paymentMode: 'cash',
    status: 'completed',
    items: items,
    coupon: coupon || '',
    subtotal: totals.subtotal,
    discount: totals.discount,
    tax: totals.tax,
    total: totals.total
  };
}

test('CURRENT BEHAVIOUR: order pricing applies HSN rates and apportions coupon before GST', function () {
  var totals = pricing.computeTotals(mixedRateItems(), 'WELCOME');

  assert.equal(totals.subtotal, 300);
  assert.equal(totals.discount, 15);
  assert.equal(totals.lines[0].gstPercent, 5);
  assert.equal(totals.lines[0].tax, 4.75);
  assert.equal(totals.lines[1].gstPercent, 18);
  assert.equal(totals.lines[1].tax, 34.2);
  assert.equal(totals.tax, 38.95);
  assert.equal(totals.cgst, 19.48);
  assert.equal(totals.sgst, 19.47);
  assert.equal(totals.total, 323.95);
});

test('invoice figures match the stored billed total, GST, discount, and HSN line', function () {
  var items = [{ id: 1, sku: 'RICE-1', name: 'Rice', hsn: '1006', price: 640, qty: 1 }];
  var order = billedOrder(items, 'SAVE10');
  var figures = invoice.computeInvoiceFigures(order);

  assert.equal(figures.subtotal, order.subtotal);
  assert.equal(figures.discount, order.discount);
  assert.equal(figures.tax, order.tax);
  assert.equal(figures.total, order.total);
  assert.equal(figures.cgst, 14.4);
  assert.equal(figures.sgst, 14.4);
  assert.equal(figures.rows[0].gstPercent, 5);
  assert.equal(figures.rows[0].lineTax, 28.8);
  assert.equal(figures.rows[0].discount, 64);
  assert.equal(figures.rows[0].taxable, 576);
});

test('invoice uses the configured HSN slab when gstRate is absent', function () {
  var figures = invoice.computeInvoiceFigures({ items: [mixedRateItems()[0]], coupon: '' });

  assert.equal(figures.subtotal, 100);
  assert.equal(figures.rows[0].hsn, '1006');
  assert.equal(figures.rows[0].gstPercent, 5);
  assert.equal(figures.tax, 5);
  assert.equal(figures.cgst, 2.5);
  assert.equal(figures.sgst, 2.5);
  assert.equal(figures.total, 105);
});

test('invoice applies WELCOME before GST using the same figures as order pricing', function () {
  var items = mixedRateItems();
  var order = billedOrder(items, 'WELCOME');
  var invoiceFigures = invoice.computeInvoiceFigures(order);

  assert.equal(order.discount, 15);
  assert.equal(order.tax, 38.95);
  assert.equal(order.total, 323.95);
  assert.equal(invoiceFigures.discount, 15);
  assert.equal(invoiceFigures.tax, 38.95);
  assert.equal(invoiceFigures.total, 323.95);
  assert.deepEqual(invoiceFigures.rows.map(function (row) { return row.lineTax; }), [4.75, 34.2]);
});

test('invoice respects SAVE10 maximum discount and applies its HSN GST to the discounted value', function () {
  var items = [{ id: 3, name: 'Tea Bulk', hsn: '0902', price: 2500, qty: 1 }];
  var order = billedOrder(items, 'SAVE10');
  var invoiceFigures = invoice.computeInvoiceFigures(order);

  assert.equal(order.discount, 150);
  assert.equal(order.tax, 423);
  assert.equal(order.total, 2773);
  assert.equal(invoiceFigures.discount, 150);
  assert.equal(invoiceFigures.tax, 423);
  assert.equal(invoiceFigures.total, 2773);
  assert.equal(invoiceFigures.rows[0].lineTax, 423);
});

test('invoice line discounts sum to the billed FLAT50 coupon discount after cent allocation', function () {
  var items = [
    { id: 4, name: 'Small Item', hsn: '1006', price: 1, qty: 1 },
    { id: 5, name: 'Bulk Item', hsn: '1006', price: 399, qty: 1 }
  ];
  var order = billedOrder(items, 'FLAT50');
  var figures = invoice.computeInvoiceFigures(order);
  var lineDiscount = figures.rows.reduce(function (sum, row) { return sum + row.discount; }, 0);

  assert.equal(order.discount, 50);
  assert.equal(lineDiscount, figures.discount);
});

test('rendered invoice shows allocated discount, taxable value, CGST, and SGST without a mismatch warning', function () {
  var order = billedOrder(mixedRateItems(), 'WELCOME');
  var html = invoice.render(order);

  assert.match(html, /<th class="r">Discount<\/th>/);
  assert.match(html, /<th class="r">Taxable Value<\/th>/);
  assert.match(html, /<td>CGST<\/td><td class="r">₹19\.48/);
  assert.match(html, /<td>SGST<\/td><td class="r">₹19\.47/);
  assert.match(html, /Invoice Total<\/td><td class="r">₹323\.95/);
  assert.doesNotMatch(html, /differs from Order Ledger recorded total/);
});

test('GST reconciliation matches invoice and ledger figures and excludes cancelled orders', function () {
  var order = billedOrder(mixedRateItems(), 'WELCOME');
  var cancelled = Object.assign({}, order, { id: 1002, status: 'cancelled' });
  var result = reports.getGstReconciliation({ orders: [order, cancelled] });

  assert.equal(result.totalChecked, 1);
  assert.equal(result.mismatchCount, 0);
  assert.equal(result.totalDelta, 0);
  assert.equal(result.rows[0].ledgerTax, 38.95);
  assert.equal(result.rows[0].invoiceTax, 38.95);
  assert.equal(result.rows[0].ledgerTotal, 323.95);
  assert.equal(result.rows[0].invoiceTotal, 323.95);
  assert.equal(result.rows[0].delta, 0);
  assert.equal(result.rows[0].matched, true);
});
