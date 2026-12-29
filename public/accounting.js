// Pure double-entry accounting engine shared by browser UI and Node tests.
// Produces Journal entries, T-Account Ledgers, Trial Balance, and Financial Statements
// (Trading & P&L Account, Balance Sheet, Cash Flow Statement) from raw account entries.
((root, factory) => {
  const api = factory();
  if (typeof module === 'object' && module.exports) module.exports = api;
  root.CGAccounting = api;
})(typeof globalThis !== 'undefined' ? globalThis : window, () => {
  const round2 = (n) => Math.round((Number(n) || 0) * 100) / 100;

  // Standard Chart of Accounts matching Indian & standard double-entry conventions
  const STANDARD_ACCOUNTS = [
    // Cash & Bank (Assets)
    { name: 'Cash A/c', group: 'asset', sub: 'cash' },
    { name: 'Bank A/c', group: 'asset', sub: 'cash' },

    // Current & Fixed Assets
    { name: 'Debtors A/c', group: 'asset', sub: 'current' },
    { name: 'Bills Receivable A/c', group: 'asset', sub: 'current' },
    { name: 'Prepaid Expenses A/c', group: 'asset', sub: 'current' },
    { name: 'Closing Stock A/c', group: 'asset', sub: 'current' },
    { name: 'Furniture A/c', group: 'asset', sub: 'fixed' },
    { name: 'Plant A/c', group: 'asset', sub: 'fixed' },
    { name: 'Machinery A/c', group: 'asset', sub: 'fixed' },

    // Liabilities
    { name: 'Creditors A/c', group: 'liability', sub: 'current' },
    { name: 'Bills Payable A/c', group: 'liability', sub: 'current' },
    { name: 'Outstanding Expenses A/c', group: 'liability', sub: 'current' },
    { name: 'Loan A/c', group: 'liability', sub: 'financing' },

    // Equity / Capital
    { name: 'Capital A/c', group: 'equity', sub: 'capital' },
    { name: 'Drawings A/c', group: 'equity', sub: 'drawings' },

    // Trading Account (Direct)
    { name: 'Sales A/c', group: 'direct_income', sub: 'sales' },
    { name: 'Sales Return A/c', group: 'direct_income_contra', sub: 'sales_return' },
    { name: 'Opening Stock A/c', group: 'direct_expense', sub: 'opening_stock' },
    { name: 'Purchases A/c', group: 'direct_expense', sub: 'purchases' },
    { name: 'Purchase Return A/c', group: 'direct_expense_contra', sub: 'purchase_return' },
    { name: 'Carriage Inward and Outward A/c', group: 'direct_expense', sub: 'direct' },

    // Profit & Loss Account (Indirect Income & Expenses)
    { name: 'Interest Received A/c', group: 'indirect_income', sub: 'income' },
    { name: 'Discount Received A/c', group: 'indirect_income', sub: 'income' },
    { name: 'Other Income A/c', group: 'indirect_income', sub: 'income' },
    { name: 'Salaries A/c', group: 'indirect_expense', sub: 'expense' },
    { name: 'Rent A/c', group: 'indirect_expense', sub: 'expense' },
    { name: 'Supplies A/c', group: 'indirect_expense', sub: 'expense' },
    { name: 'Software A/c', group: 'indirect_expense', sub: 'expense' },
    { name: 'Travel A/c', group: 'indirect_expense', sub: 'expense' },
    { name: 'Utilities A/c', group: 'indirect_expense', sub: 'expense' },
    { name: 'Interest Paid A/c', group: 'indirect_expense', sub: 'expense' },
    { name: 'Discount Allowed A/c', group: 'indirect_expense', sub: 'expense' },
    { name: 'Depreciation A/c', group: 'indirect_expense', sub: 'non_cash' },
    { name: 'General Expenses A/c', group: 'indirect_expense', sub: 'expense' },
  ];

  const STANDARD_BY_KEY = new Map();
  for (const acc of STANDARD_ACCOUNTS) {
    const clean = acc.name.toLowerCase();
    STANDARD_BY_KEY.set(clean, acc);
    STANDARD_BY_KEY.set(clean.replace(/\s*a\/c$/, '').trim(), acc);
  }

  function normalizeAccountName(raw) {
    const trimmed = String(raw || '').trim();
    if (!trimmed) return '';
    const key = trimmed.toLowerCase();
    const hit = STANDARD_BY_KEY.get(key);
    if (hit) return hit.name;
    return trimmed;
  }

  function classifyAccount(name, netBalance = 0) {
    const key = String(name || '').trim().toLowerCase();
    const exact = STANDARD_BY_KEY.get(key);
    if (exact) return exact;

    if (/\b(cash|petty cash)\b/.test(key)) return { name, group: 'asset', sub: 'cash' };
    if (/\bbank\b/.test(key)) return { name, group: 'asset', sub: 'cash' };
    if (/\b(plant|machinery|furniture|equipment|vehicle|building|land|asset|computer)\b/.test(key)) {
      return { name, group: 'asset', sub: 'fixed' };
    }
    if (/\b(debtor|receivable|prepaid|stock|inventory)\b/.test(key)) {
      return { name, group: 'asset', sub: 'current' };
    }
    if (/\b(loan|mortgage|debenture)\b/.test(key)) return { name, group: 'liability', sub: 'financing' };
    if (/\b(creditor|payable|outstanding|liability)\b/.test(key)) return { name, group: 'liability', sub: 'current' };
    if (/\bdrawing/.test(key)) return { name, group: 'equity', sub: 'drawings' };
    if (/\bcapital\b/.test(key)) return { name, group: 'equity', sub: 'capital' };
    if (/\bpurchase return/.test(key)) return { name, group: 'direct_expense_contra', sub: 'purchase_return' };
    if (/\bsales return/.test(key)) return { name, group: 'direct_income_contra', sub: 'sales_return' };
    if (/\bsales?\b/.test(key)) return { name, group: 'direct_income', sub: 'sales' };
    if (/\bpurchases?\b/.test(key)) return { name, group: 'direct_expense', sub: 'purchases' };
    if (/\bopening stock\b/.test(key)) return { name, group: 'direct_expense', sub: 'opening_stock' };
    if (/\bcarriage\b/.test(key)) return { name, group: 'direct_expense', sub: 'direct' };
    if (/\b(received|revenue|income|commission earned|dividend)\b/.test(key)) {
      return { name, group: 'indirect_income', sub: 'income' };
    }
    if (/\bdepreciation\b/.test(key)) return { name, group: 'indirect_expense', sub: 'non_cash' };
    if (/\b(expense|salary|salaries|rent|wage|utility|utilities|software|travel|supplies|interest paid|discount allowed|fee|tax)\b/.test(key)) {
      return { name, group: 'indirect_expense', sub: 'expense' };
    }
    // Party / personal accounts (e.g. MNP Ltd. A/c): Dr net -> Debtor (Asset), Cr net -> Creditor (Liability)
    return netBalance < 0
      ? { name, group: 'liability', sub: 'current' }
      : { name, group: 'asset', sub: 'current' };
  }

  function legacyCreditForCategory(cat) {
    const clean = String(cat || '').trim();
    const key = clean.toLowerCase();
    if (!key || key === 'sales' || key === 'client payment' || key === 'general') return 'Sales A/c';
    if (key.includes('interest')) return 'Interest Received A/c';
    if (key.includes('discount')) return 'Discount Received A/c';
    if (key.includes('capital') || key.includes('investment')) return 'Capital A/c';
    if (key.includes('loan')) return 'Loan A/c';
    const hit = STANDARD_BY_KEY.get(key);
    return hit ? hit.name : `${clean} A/c`;
  }

  function legacyDebitForCategory(cat) {
    const clean = String(cat || '').trim();
    const key = clean.toLowerCase();
    if (!key || key === 'general') return 'General Expenses A/c';
    if (key === 'reimbursement') return 'General Expenses A/c';
    const hit = STANDARD_BY_KEY.get(key);
    if (hit) return hit.name;
    return clean.endsWith('A/c') ? clean : `${clean} A/c`;
  }

  function resolveLegs(entry) {
    const explicitDr = normalizeAccountName(entry.debitAccount);
    const explicitCr = normalizeAccountName(entry.creditAccount);
    if (explicitDr && explicitCr) {
      return { debitAccount: explicitDr, creditAccount: explicitCr };
    }
    if (entry.type === 'income') {
      return {
        debitAccount: explicitDr || 'Cash A/c',
        creditAccount: explicitCr || legacyCreditForCategory(entry.category),
      };
    }
    return {
      debitAccount: explicitDr || legacyDebitForCategory(entry.category),
      creditAccount: explicitCr || 'Cash A/c',
    };
  }

  function buildJournal(entries = []) {
    return [...entries]
      .filter((e) => Number(e.amount) > 0)
      .sort((a, b) => (a.date || '').localeCompare(b.date || '') || (a.createdAt || '').localeCompare(b.createdAt || ''))
      .map((entry) => {
        const { debitAccount, creditAccount } = resolveLegs(entry);
        return {
          id: entry.id,
          date: entry.date || '',
          debitAccount,
          creditAccount,
          amount: round2(entry.amount),
          lf: entry.lf || '',
          narration: entry.title || '',
          notes: entry.notes || '',
          memberId: entry.memberId || '',
          entry,
        };
      });
  }

  function collectAccountMap(entries = []) {
    const journal = buildJournal(entries);
    const map = new Map();
    const getOrMake = (rawName) => {
      const name = normalizeAccountName(rawName);
      const key = name.toLowerCase();
      if (!map.has(key)) {
        map.set(key, {
          name,
          drRows: [],
          crRows: [],
          totalDr: 0,
          totalCr: 0,
          lf: '',
        });
      }
      return map.get(key);
    };

    for (const row of journal) {
      const drAcc = getOrMake(row.debitAccount);
      drAcc.totalDr = round2(drAcc.totalDr + row.amount);
      if (row.lf && !drAcc.lf) drAcc.lf = row.lf;
      drAcc.drRows.push({
        entryId: row.id,
        date: row.date,
        particulars: `To ${row.creditAccount}`,
        contra: row.creditAccount,
        jf: row.lf || '',
        amount: row.amount,
        narration: row.narration,
      });

      const crAcc = getOrMake(row.creditAccount);
      crAcc.totalCr = round2(crAcc.totalCr + row.amount);
      if (row.lf && !crAcc.lf) crAcc.lf = row.lf;
      crAcc.crRows.push({
        entryId: row.id,
        date: row.date,
        particulars: `By ${row.debitAccount}`,
        contra: row.debitAccount,
        jf: row.lf || '',
        amount: row.amount,
        narration: row.narration,
      });
    }

    return { journal, map };
  }

  function buildLedgers(entries = []) {
    const { map } = collectAccountMap(entries);
    const ledgers = [];
    for (const acc of map.values()) {
      const net = round2(acc.totalDr - acc.totalCr);
      const meta = classifyAccount(acc.name, net);
      const side = net > 0.004 ? 'dr' : net < -0.004 ? 'cr' : 'even';
      const closingBalance = round2(Math.abs(net));
      ledgers.push({
        name: acc.name,
        group: meta.group,
        sub: meta.sub,
        drRows: acc.drRows,
        crRows: acc.crRows,
        totalDr: acc.totalDr,
        totalCr: acc.totalCr,
        balancedTotal: round2(Math.max(acc.totalDr, acc.totalCr)),
        net,
        side,
        closingBalance,
      });
    }
    return ledgers;
  }

  function buildTrialBalance(entries = []) {
    const ledgers = buildLedgers(entries);
    const rows = [];
    let totalDr = 0;
    let totalCr = 0;
    for (const acc of ledgers) {
      if (acc.closingBalance < 0.005) continue;
      const dr = acc.net > 0 ? acc.closingBalance : 0;
      const cr = acc.net < 0 ? acc.closingBalance : 0;
      totalDr = round2(totalDr + dr);
      totalCr = round2(totalCr + cr);
      rows.push({
        name: acc.name,
        group: acc.group,
        lf: acc.drRows[0]?.jf || acc.crRows[0]?.jf || '',
        dr,
        cr,
        net: acc.net,
      });
    }
    return {
      rows,
      totalDr,
      totalCr,
      balanced: Math.abs(totalDr - totalCr) < 0.01,
    };
  }

  function buildStatements(entries = []) {
    const { journal } = collectAccountMap(entries);
    const tb = buildTrialBalance(entries);

    // 1. Trading & Profit & Loss Account
    let sales = 0;
    let salesReturn = 0;
    let openingStock = 0;
    let purchases = 0;
    let purchaseReturn = 0;
    let directExpenses = 0;
    const indirectIncomes = [];
    const indirectExpenses = [];

    // 2. Balance Sheet buckets
    const assets = [];
    const liabilities = [];
    let capital = 0;
    let drawings = 0;

    for (const row of tb.rows) {
      // crAmount = Credit positive (Cr - Dr), drAmount = Debit positive (Dr - Cr)
      const drNet = row.net;
      const crNet = -row.net;
      const meta = classifyAccount(row.name, drNet);

      switch (meta.group) {
        case 'direct_income':
          sales = round2(sales + crNet);
          break;
        case 'direct_income_contra':
          salesReturn = round2(salesReturn + drNet);
          break;
        case 'direct_expense':
          if (meta.sub === 'opening_stock') openingStock = round2(openingStock + drNet);
          else if (meta.sub === 'purchases') purchases = round2(purchases + drNet);
          else directExpenses = round2(directExpenses + drNet);
          break;
        case 'direct_expense_contra':
          purchaseReturn = round2(purchaseReturn + crNet);
          break;
        case 'indirect_income':
          indirectIncomes.push({ name: row.name, amount: crNet });
          break;
        case 'indirect_expense':
          indirectExpenses.push({ name: row.name, amount: drNet });
          break;
        case 'equity':
          if (meta.sub === 'drawings') drawings = round2(drawings + drNet);
          else capital = round2(capital + crNet);
          break;
        case 'liability':
          if (crNet >= 0) liabilities.push({ name: row.name, amount: crNet });
          else assets.push({ name: row.name, amount: -crNet });
          break;
        case 'asset':
        default:
          if (drNet >= 0) assets.push({ name: row.name, amount: drNet });
          else liabilities.push({ name: `${row.name} (Overdraft)`, amount: -drNet });
          break;
      }
    }

    const netSales = round2(sales - salesReturn);
    const netPurchases = round2(purchases - purchaseReturn);
    const costOfGoods = round2(openingStock + netPurchases + directExpenses);
    const grossProfit = round2(netSales - costOfGoods);

    const totalIndirectIncome = round2(indirectIncomes.reduce((s, r) => s + r.amount, 0));
    const totalIndirectExpense = round2(indirectExpenses.reduce((s, r) => s + r.amount, 0));
    const netProfit = round2(grossProfit + totalIndirectIncome - totalIndirectExpense);

    const totalAssets = round2(assets.reduce((s, r) => s + r.amount, 0));
    const totalLiabilities = round2(liabilities.reduce((s, r) => s + r.amount, 0));
    const totalEquity = round2(capital - drawings + netProfit);
    const totalLiabilitiesAndEquity = round2(totalLiabilities + totalEquity);

    // 3. Cash Flow Statement (Operating, Investing, Financing across Cash A/c & Bank A/c)
    const isCashAcc = (name) => classifyAccount(name).sub === 'cash';
    let operating = 0;
    let investing = 0;
    let financing = 0;
    const operatingItems = [];
    const investingItems = [];
    const financingItems = [];

    for (const j of journal) {
      const drCash = isCashAcc(j.debitAccount);
      const crCash = isCashAcc(j.creditAccount);
      if (drCash === crCash) continue; // ignores non-cash & Cash <-> Bank contra transfers

      const inflow = drCash;
      const signed = inflow ? j.amount : -j.amount;
      const contraName = inflow ? j.creditAccount : j.debitAccount;
      const contraMeta = classifyAccount(contraName, inflow ? -j.amount : j.amount);

      if (contraMeta.sub === 'fixed') {
        investing = round2(investing + signed);
        investingItems.push({ label: contraName, amount: signed, date: j.date });
      } else if (contraMeta.group === 'equity' || contraMeta.sub === 'financing') {
        financing = round2(financing + signed);
        financingItems.push({ label: contraName, amount: signed, date: j.date });
      } else {
        operating = round2(operating + signed);
        operatingItems.push({ label: contraName, amount: signed, date: j.date });
      }
    }

    const netCashChange = round2(operating + investing + financing);
    const cashBalance = round2(
      assets.filter((a) => isCashAcc(a.name)).reduce((s, a) => s + a.amount, 0) -
        liabilities.filter((l) => l.name.endsWith('(Overdraft)') && isCashAcc(l.name.replace(' (Overdraft)', ''))).reduce((s, l) => s + l.amount, 0)
    );

    return {
      pnl: {
        sales,
        salesReturn,
        netSales,
        openingStock,
        purchases,
        purchaseReturn,
        netPurchases,
        directExpenses,
        costOfGoods,
        grossProfit,
        indirectIncomes,
        totalIndirectIncome,
        indirectExpenses,
        totalIndirectExpense,
        netProfit,
      },
      balanceSheet: {
        assets,
        totalAssets,
        liabilities,
        totalLiabilities,
        capital,
        drawings,
        netProfit,
        totalEquity,
        totalLiabilitiesAndEquity,
        balanced: Math.abs(totalAssets - totalLiabilitiesAndEquity) < 0.01,
      },
      cashFlow: {
        operating,
        investing,
        financing,
        operatingItems,
        investingItems,
        financingItems,
        netCashChange,
        closingCash: cashBalance,
      },
      trialBalance: tb,
    };
  }

  function listKnownAccounts(entries = []) {
    const names = new Set(STANDARD_ACCOUNTS.map((a) => a.name));
    for (const e of entries) {
      const { debitAccount, creditAccount } = resolveLegs(e);
      if (debitAccount) names.add(debitAccount);
      if (creditAccount) names.add(creditAccount);
    }
    return Array.from(names);
  }

  return {
    STANDARD_ACCOUNTS,
    normalizeAccountName,
    classifyAccount,
    resolveLegs,
    buildJournal,
    buildLedgers,
    buildTrialBalance,
    buildStatements,
    listKnownAccounts,
  };
});
