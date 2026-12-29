const test = require('node:test');
const assert = require('node:assert/strict');
const acct = require('../public/accounting.js');

test('Double-entry Journal -> T-Ledgers -> Trial Balance -> Financial Statements balance identically', () => {
  const entries = [
    { id: '1', date: '2026-04-01', type: 'journal', debitAccount: 'Bank A/c', creditAccount: 'Capital A/c', amount: 100000, title: 'Capital introduced in bank', lf: '1' },
    { id: '2', date: '2026-04-01', type: 'journal', debitAccount: 'Plant A/c', creditAccount: 'Bank A/c', amount: 34000, title: 'Purchased plant via bank', lf: '2' },
    { id: '3', date: '2026-08-18', type: 'journal', debitAccount: 'Cash A/c', creditAccount: 'Sales A/c', amount: 3900, title: 'Cash sales', lf: '3' },
    { id: '4', date: '2026-01-20', type: 'journal', debitAccount: 'MNP Ltd. A/c', creditAccount: 'Sales A/c', amount: 7200, title: 'Credit sales to MNP Ltd.', lf: '4' },
    { id: '5', date: '2026-02-05', type: 'journal', debitAccount: 'Purchases A/c', creditAccount: 'Cash A/c', amount: 2000, title: 'Cash purchases', lf: '5' },
    { id: '6', date: '2026-03-01', type: 'journal', debitAccount: 'Salaries A/c', creditAccount: 'Bank A/c', amount: 1500, title: 'Paid staff salaries', lf: '6' },
    { id: '7', date: '2026-03-31', type: 'journal', debitAccount: 'Depreciation A/c', creditAccount: 'Plant A/c', amount: 3400, title: 'Annual depreciation on plant', lf: '7' },
  ];

  // 1. Journal
  const journal = acct.buildJournal(entries);
  assert.equal(journal.length, 7);

  // 2. T-Account Ledgers (Plant A/c matches Dr. To Bank 34,000 / Cr. By Depreciation 3,400 -> 30,600 Dr closing)
  const ledgers = acct.buildLedgers(entries);
  const plant = ledgers.find((a) => a.name === 'Plant A/c');
  assert.ok(plant);
  assert.equal(plant.drRows.length, 1);
  assert.equal(plant.drRows[0].particulars, 'To Bank A/c');
  assert.equal(plant.drRows[0].amount, 34000);
  assert.equal(plant.crRows.length, 1);
  assert.equal(plant.crRows[0].particulars, 'By Depreciation A/c');
  assert.equal(plant.crRows[0].amount, 3400);
  assert.equal(plant.side, 'dr');
  assert.equal(plant.closingBalance, 30600);

  const sales = ledgers.find((a) => a.name === 'Sales A/c');
  assert.ok(sales);
  assert.equal(sales.crRows.length, 2);
  assert.equal(sales.closingBalance, 11100);
  assert.equal(sales.side, 'cr');

  // 3. Trial Balance: Total Dr MUST equal Total Cr
  const tb = acct.buildTrialBalance(entries);
  assert.equal(tb.balanced, true);
  assert.equal(tb.totalDr, tb.totalCr);
  assert.equal(tb.totalDr, 111100);

  // 4. Financial Statements
  const stmt = acct.buildStatements(entries);
  // Sales 11,100 - Purchases 2,000 = Gross Profit 9,100
  assert.equal(stmt.pnl.sales, 11100);
  assert.equal(stmt.pnl.costOfGoods, 2000);
  assert.equal(stmt.pnl.grossProfit, 9100);
  // Expenses: Salaries 1,500 + Depreciation 3,400 = 4,900 -> Net Profit 4,200
  assert.equal(stmt.pnl.totalIndirectExpense, 4900);
  assert.equal(stmt.pnl.netProfit, 4200);

  // Balance Sheet: Assets (Bank 64,500 + Cash 1,900 + Plant 30,600 + MNP Ltd. 7,200 = 104,200)
  // = Equity (Capital 100,000 + Net Profit 4,200 = 104,200)
  assert.equal(stmt.balanceSheet.balanced, true);
  assert.equal(stmt.balanceSheet.totalAssets, 104200);
  assert.equal(stmt.balanceSheet.totalLiabilitiesAndEquity, 104200);

  // Cash Flow Statement:
  // Operating: +3,900 (Sales) - 2,000 (Purchases) - 1,500 (Salaries) = +400
  // Investing: -34,000 (Plant)
  // Financing: +100,000 (Capital)
  // Net increase in cash = 66,400 === Closing Cash (1,900) + Bank (64,500)
  assert.equal(stmt.cashFlow.operating, 400);
  assert.equal(stmt.cashFlow.investing, -34000);
  assert.equal(stmt.cashFlow.financing, 100000);
  assert.equal(stmt.cashFlow.netCashChange, 66400);
  assert.equal(stmt.cashFlow.closingCash, 66400);
});

test('Legacy income/expense entries map cleanly into balanced Trial Balance and Statements', () => {
  const legacy = [
    { id: 'a1', date: '2026-05-01', type: 'income', title: 'Client Invoice', category: 'Client Payment', amount: 5000 },
    { id: 'a2', date: '2026-05-02', type: 'expense', title: 'Office Rent', category: 'Rent', amount: 1200 },
  ];
  const stmt = acct.buildStatements(legacy);
  assert.equal(stmt.trialBalance.balanced, true);
  assert.equal(stmt.pnl.netProfit, 3800);
  assert.equal(stmt.cashFlow.closingCash, 3800);
  assert.equal(stmt.balanceSheet.balanced, true);
});
