import { McpServer } from "@modelcontextprotocol/sdk/server/mcp.js";
import {
  addCategory,
  renameCategory,
  deleteCategory,
  addTransaction,
  deleteTransaction,
  deleteTransactions,
  getAverages,
  getFinanceSummary,
  getTotalBalance,
  listCategories,
  listTransactions,
  updateTransaction,
  createPayPeriod,
  closePayPeriod,
  getCurrentPeriod,
  listPayPeriods,
  setBudgetGroup,
  setBudgetGroupsBulk,
  getBudgetGroups,
  deleteBudgetGroup,
  getBudgetSummary,
  getGroupDetail,
  saveBudgetTemplate,
  listBudgetTemplates,
  applyBudgetTemplate,
  deleteBudgetTemplate,
  addAccount,
  updateAccount,
  removeAccount,
  setDefaultAccount,
  getAccountOverview,
  transferBetweenAccounts,
  listTransfers,
  deleteTransfer,
  reconcileAccount,
  createReceivable,
  listReceivables,
  settleReceivable,
  updateReceivable,
  deleteReceivable,
  createDebt,
  listDebts,
  repayDebt,
  updateDebt,
  deleteDebt,
  listAccounts,
  type GroupInput,
  type InputTransaction,
} from "./repository.js";
import {
  addCategorySchema,
  updateCategorySchema,
  deleteCategorySchema,
  addTransactionSchema,
  averagesSchema,
  deleteTransactionSchema,
  deleteTransactionsSchema,
  listTransactionsSchema,
  summarySchema,
  totalBalanceSchema,
  updateTransactionSchema,
  createPayPeriodSchema,
  closePayPeriodSchema,
  listPayPeriodsSchema,
  setBudgetGroupSchema,
  setBudgetGroupsBulkSchema,
  getBudgetGroupsSchema,
  deleteBudgetGroupSchema,
  getBudgetSummarySchema,
  getGroupDetailSchema,
  saveBudgetTemplateSchema,
  applyBudgetTemplateSchema,
  deleteBudgetTemplateSchema,
  addAccountSchema,
  updateAccountSchema,
  listAccountsSchema,
  removeAccountSchema,
  setDefaultAccountSchema,
  transferSchema,
  listTransfersSchema,
  deleteTransferSchema,
  reconcileAccountSchema,
  addReceivableSchema,
  listReceivablesSchema,
  markReceivableReimbursedSchema,
  updateReceivableSchema,
  deleteReceivableSchema,
  addDebtSchema,
  listDebtsSchema,
  markDebtRepaidSchema,
  updateDebtSchema,
  deleteDebtSchema,
  dashboardLinkSchema,
} from "./schemas.js";
import { config } from "./config.js";

// The dashboard only offers the last 24 pay periods and active accounts, and drops anything
// in the URL it can't match, so the link is checked against the same lists before it is handed out.
async function dashboardLink(userId: number, input: { pay_period_id?: number; start_date?: string; end_date?: string; account?: string }) {
  const url = new URL("/", config.publicBaseUrl);
  if (input.pay_period_id && (input.start_date || input.end_date)) throw new Error("Pass either pay_period_id or start_date and end_date, not both.");
  if (Boolean(input.start_date) !== Boolean(input.end_date)) throw new Error("A custom range needs both start_date and end_date.");

  if (input.pay_period_id) {
    const periods = await listPayPeriods(userId, 24);
    if (!periods.some((p) => p.id === input.pay_period_id)) throw new Error(`Pay period ${input.pay_period_id} is not one of the user's last 24 pay periods. Use list_pay_periods to pick one.`);
    url.searchParams.set("period", String(input.pay_period_id));
  }
  if (input.start_date && input.end_date) {
    if (input.start_date > input.end_date) throw new Error("start_date has to be on or before end_date.");
    url.searchParams.set("from", input.start_date);
    url.searchParams.set("to", input.end_date);
  }
  if (input.account) {
    const wanted = input.account.trim().toLowerCase();
    const acc = (await listAccounts(userId)).find((a) => a.name.toLowerCase() === wanted);
    if (!acc) throw new Error(`Account "${input.account}" is not an active account. Use list_accounts to pick one.`);
    url.searchParams.set("account", acc.name);
  }
  return url.toString();
}

function jsonResult(value: unknown) {
  return {
    content: [
      {
        type: "text" as const,
        text: JSON.stringify(value, null, 2)
      }
    ]
  };
}

// New users usually join partway through a pay period. Their salary and spending so far are
// already inside what their accounts hold today, so the setup starts from today's balances
// and the first pay period waits for the next salary instead of being rebuilt backwards.
const INSTRUCTIONS = `Moneytor tracks one person's income, expenses, accounts, and pay-period budgets.

Setting up a new user (list_accounts returns no accounts):
1. Before recording any transaction, ask which accounts they keep money in (cash, banks, e-wallets) and what each one shows right now. Register each with add_account, opening_balance = that balance today.
2. Do not back-date the salary or past spending of the pay period they joined in. Today's balances already contain that money, and recording it again counts it twice.
3. Do not create a pay period for the one already running. Wait for their next salary: record it with add_transaction, then create_pay_period from that date. Until then the dashboard shows the calendar month.

When the user wants to see their numbers, charts, or dashboard, call get_dashboard_link and give them the link.`;

export function createMoneytorServer(userId: number): McpServer {
  const server = new McpServer({
    name: "moneytor",
    version: "0.1.0"
  }, { instructions: INSTRUCTIONS });

  server.registerTool(
    "list_categories",
    {
      title: "List categories",
      description: "List all registered transaction categories. Always call this before add_transaction to pick a valid category.",
      inputSchema: {}
    },
    async () => jsonResult(await listCategories(userId))
  );

  server.registerTool(
    "add_category",
    {
      title: "Add category",
      description: "Register a new transaction category. Required before using a category that doesn't exist yet.",
      inputSchema: addCategorySchema
    },
    async (input) => jsonResult(await addCategory(userId, input.name))
  );

  server.registerTool(
    "update_category",
    {
      title: "Rename category",
      description: "Rename a category. Transactions, budget groups and budget templates that use it switch to the new name too, so old reports stay in one piece. Fails if the new name already exists.",
      inputSchema: updateCategorySchema
    },
    async (input) => jsonResult(await renameCategory(userId, input.name, input.new_name))
  );

  server.registerTool(
    "delete_category",
    {
      title: "Delete category",
      description: "Delete a category nothing uses. Refused while a transaction, budget group or budget template still uses it; the error says how many. To fix a misspelled name use update_category instead.",
      inputSchema: deleteCategorySchema,
      annotations: { destructiveHint: true }
    },
    async (input) => jsonResult(await deleteCategory(userId, input.name))
  );

  server.registerTool(
    "add_transaction",
    {
      title: "Add transaction",
      description: "Record one personal finance income or expense transaction. The category field must match an existing category from list_categories. Use add_category first if needed. When the user says where the money came from or went (for example \"10k from cash\"), pass that account; its name must match one from list_accounts, so call list_accounts first. If the account is not registered yet, call add_account first instead of guessing. Omit account to use the default account. Do not use this for money the user fronts for someone else and expects back, nor for that money being paid back: use add_receivable and mark_receivable_reimbursed so it never counts as expense or income.",
      inputSchema: addTransactionSchema
    },
    async (input) => jsonResult(await addTransaction(userId, input))
  );

  server.registerTool(
    "list_transactions",
    {
      title: "List transactions",
      description: "Fetch and filter personal finance transactions. Supports date range, type, category, account, tag filters, and free-text keyword search across description and notes.",
      inputSchema: listTransactionsSchema
    },
    async (input) => jsonResult(await listTransactions(userId, input))
  );

  server.registerTool(
    "get_finance_summary",
    {
      title: "Get finance summary",
      description: "Summarize income, expenses, net cashflow, and breakdowns over a date range.",
      inputSchema: summarySchema
    },
    async (input) => jsonResult(await getFinanceSummary(userId, input))
  );

  server.registerTool(
    "update_transaction",
    {
      title: "Update transaction",
      description: "Edit one or more fields of an existing transaction (amount, type, category, description, date, account, tags, notes). Only supply the fields you want to change — omitted fields are left as-is. To move a transaction to another account, pass that account's name from list_accounts.",
      inputSchema: updateTransactionSchema
    },
    async (input) => jsonResult(await updateTransaction(userId, input))
  );

  server.registerTool(
    "delete_transaction",
    {
      title: "Delete transaction",
      description: "Delete a single transaction by id.",
      inputSchema: deleteTransactionSchema,
      annotations: { destructiveHint: true }
    },
    async (input) => jsonResult(await deleteTransaction(userId, input.id))
  );

  server.registerTool(
    "delete_transactions",
    {
      title: "Delete multiple transactions",
      description: "Delete several transactions at once by passing an array of IDs. Use when cleaning up multiple wrong or duplicate entries.",
      inputSchema: deleteTransactionsSchema,
      annotations: {
        destructiveHint: true
      }
    },
    async (input) => jsonResult(await deleteTransactions(userId, input.ids))
  );

  server.registerTool(
    "get_total_balance",
    {
      title: "Get total balance",
      description: "Calculate net balance (total income minus total expense). Optionally filter by account or date range. This is cash flow only: transfers, opening balances, and adjustments are not included. For what an account actually holds right now, use list_accounts.",
      inputSchema: totalBalanceSchema
    },
    async (input) => jsonResult(await getTotalBalance(userId, input))
  );

  server.registerTool(
    "get_averages",
    {
      title: "Get averages",
      description: "Calculate average income and average expense per day or month over a date range.",
      inputSchema: averagesSchema
    },
    async (input) => jsonResult(await getAverages(userId, input))
  );

  // ── Budget ──────────────────────────────────────────────────────────────────

  server.registerTool(
    "create_pay_period",
    {
      title: "Create pay period",
      description: "Create a new pay period when salary arrives. Close the previous period first with close_pay_period. For a user who started tracking partway through a pay period, do not create one for the period already running: create their first one when the next salary arrives.",
      inputSchema: createPayPeriodSchema,
    },
    async (input) => jsonResult(await createPayPeriod(userId, input))
  );

  server.registerTool(
    "close_pay_period",
    {
      title: "Close pay period",
      description: "Close the current pay period by setting its end date. Typically period_end = new period_start minus 1 day.",
      inputSchema: closePayPeriodSchema,
    },
    async (input) => jsonResult(await closePayPeriod(userId, input.period_id, input.period_end))
  );

  server.registerTool(
    "get_current_period",
    {
      title: "Get current pay period",
      description: "Return the active pay period with elapsed/remaining day counts. Use this to get pay_period_id and period_start for other budget tools.",
      inputSchema: {},
    },
    async () => jsonResult(await getCurrentPeriod(userId))
  );

  server.registerTool(
    "list_pay_periods",
    {
      title: "List pay periods",
      description: "List recent pay periods newest first. Default limit 6.",
      inputSchema: listPayPeriodsSchema,
    },
    async (input) => jsonResult(await listPayPeriods(userId, input.limit))
  );

  server.registerTool(
    "set_budget_group",
    {
      title: "Set budget group",
      description: "Create or update a single budget group and its Moneytor category mappings for a pay period. Same name = update amount and replace categories.",
      inputSchema: setBudgetGroupSchema,
    },
    async (input) => jsonResult(await setBudgetGroup(userId, input.pay_period_id, {
      name: input.name,
      amount: input.amount,
      budget_type: input.budget_type,
      categories: input.categories,
    }))
  );

  server.registerTool(
    "set_budget_groups_bulk",
    {
      title: "Set budget groups (bulk)",
      description: "Set multiple budget groups at once for a pay period in a single atomic operation. Existing groups with the same name are updated; new names are inserted.",
      inputSchema: setBudgetGroupsBulkSchema,
    },
    async (input) => jsonResult(await setBudgetGroupsBulk(userId, input.pay_period_id, input.groups as GroupInput[], input.replace_all))
  );

  server.registerTool(
    "get_budget_groups",
    {
      title: "Get budget groups",
      description: "Return all budget groups and their Moneytor category mappings for a pay period.",
      inputSchema: getBudgetGroupsSchema,
    },
    async (input) => jsonResult(await getBudgetGroups(userId, input.pay_period_id))
  );

  server.registerTool(
    "delete_budget_group",
    {
      title: "Delete budget group",
      description: "Delete a budget group and its category mappings.",
      inputSchema: deleteBudgetGroupSchema,
      annotations: { destructiveHint: true },
    },
    async (input) => jsonResult(await deleteBudgetGroup(userId, input.budget_group_id))
  );

  server.registerTool(
    "get_budget_summary",
    {
      title: "Get budget summary",
      description: `Core budget tool. Receives transactions from Moneytor, joins with budget groups, and returns per-group actual vs budget with burn rate and end-of-period projections.

Workflow:
1. get_current_period → period_start, pay_period_id
2. list_transactions with start_date=period_start
3. get_budget_summary with pay_period_id + transactions from step 2

Status: ok = ≤80% used, warning = 81–100%, over = >100%.`,
      inputSchema: getBudgetSummarySchema,
    },
    async (input) => jsonResult(await getBudgetSummary(userId, input.pay_period_id, input.transactions as InputTransaction[]))
  );

  server.registerTool(
    "get_group_detail",
    {
      title: "Get budget group detail",
      description: "Drill into a single budget group — returns budget vs actual plus the individual transactions that belong to it.",
      inputSchema: getGroupDetailSchema,
    },
    async (input) => jsonResult(await getGroupDetail(userId, input.pay_period_id, input.budget_group_id, input.transactions as InputTransaction[]))
  );

  server.registerTool(
    "save_budget_template",
    {
      title: "Save budget template",
      description: "Save current budget group configuration as a reusable template. Same name overwrites the existing template.",
      inputSchema: saveBudgetTemplateSchema,
    },
    async (input) => jsonResult(await saveBudgetTemplate(userId, input.name, input.groups as GroupInput[]))
  );

  server.registerTool(
    "list_budget_templates",
    {
      title: "List budget templates",
      description: "List all saved budget templates.",
      inputSchema: {},
    },
    async () => jsonResult(await listBudgetTemplates(userId))
  );

  server.registerTool(
    "apply_budget_template",
    {
      title: "Apply budget template",
      description: "Apply a saved template to a pay period. Replaces all existing budget groups for that period with the template's groups.",
      inputSchema: applyBudgetTemplateSchema,
      annotations: { destructiveHint: true },
    },
    async (input) => jsonResult(await applyBudgetTemplate(userId, input.pay_period_id, input.template_id))
  );

  server.registerTool(
    "delete_budget_template",
    {
      title: "Delete budget template",
      description: "Delete a saved budget template by id. Does not affect pay periods the template was already applied to.",
      inputSchema: deleteBudgetTemplateSchema,
      annotations: { destructiveHint: true },
    },
    async (input) => jsonResult(await deleteBudgetTemplate(userId, input.template_id))
  );

  server.registerTool(
    "list_accounts",
    {
      title: "List accounts",
      description: "List the user's accounts (cash, banks, e-wallets) with each current balance and which one is the default. total_balance is the sum of the account balances. Also returns unknown_account: older history whose source account is unknown, shown for information only and not part of total_balance. Call this before add_transaction, update_transaction, transfer_between_accounts, or reconcile_account so the account name you pass matches a registered one. If the user names an account that is not listed, call add_account first; never guess a name.",
      inputSchema: listAccountsSchema
    },
    async (input) => jsonResult(await getAccountOverview(userId, input.include_archived))
  );

  server.registerTool(
    "add_account",
    {
      title: "Add account",
      description: "Register an account where the user keeps money, for example cash, a bank account, or an e-wallet. Needed before using a name that list_accounts does not show. The first account created becomes the default. For a new user, register their accounts before recording any transaction, with opening_balance set to what each one shows today.",
      inputSchema: addAccountSchema
    },
    async (input) => jsonResult(await addAccount(userId, input))
  );

  server.registerTool(
    "update_account",
    {
      title: "Update account",
      description: "Rename an account or change its type or description. Only supply what should change. Opening balance cannot be edited; use reconcile_account to fix a balance that drifted.",
      inputSchema: updateAccountSchema
    },
    async (input) => jsonResult(await updateAccount(userId, input.account, {
      new_name: input.new_name,
      type: input.type,
      description: input.description
    }))
  );

  server.registerTool(
    "set_default_account",
    {
      title: "Set default account",
      description: "Choose which account new transactions use when no account is given. Exactly one account is the default; this moves the flag.",
      inputSchema: setDefaultAccountSchema
    },
    async (input) => jsonResult(await setDefaultAccount(userId, input.account))
  );

  server.registerTool(
    "remove_account",
    {
      title: "Remove account",
      description: "Remove an account. If it has any transactions, transfers, or adjustments it is archived instead of deleted so history stays intact; the result says which happened. The default account cannot be removed: use set_default_account first.",
      inputSchema: removeAccountSchema,
      annotations: { destructiveHint: true }
    },
    async (input) => jsonResult(await removeAccount(userId, input.account))
  );

  server.registerTool(
    "transfer_between_accounts",
    {
      title: "Transfer between accounts",
      description: "Move money from one of the user's accounts to another, for example \"move 100k from BCA to cash\". A transfer is not income or expense: it only shifts balances and never appears in summaries or budgets. If the transfer cost a fee, record the fee separately as an expense on the source account. Both names must come from list_accounts.",
      inputSchema: transferSchema
    },
    async (input) => jsonResult(await transferBetweenAccounts(userId, {
      from: input.from_account,
      to: input.to_account,
      amount: input.amount,
      date: input.date,
      notes: input.notes
    }))
  );

  server.registerTool(
    "list_transfers",
    {
      title: "List transfers",
      description: "List transfers between accounts, newest first. Filter by date range or by an account (transfers into or out of it).",
      inputSchema: listTransfersSchema
    },
    async (input) => jsonResult(await listTransfers(userId, input))
  );

  server.registerTool(
    "delete_transfer",
    {
      title: "Delete transfer",
      description: "Delete one transfer by id. Both accounts' balances go back to what they were before it.",
      inputSchema: deleteTransferSchema,
      annotations: { destructiveHint: true }
    },
    async (input) => jsonResult(await deleteTransfer(userId, input.id))
  );

  server.registerTool(
    "reconcile_account",
    {
      title: "Reconcile account",
      description: "Match an account to the real balance the user reads in their bank or wallet app. Pass that actual balance; the difference is stored as an adjustment, which is not income or expense, and the result shows balance before, after, and the difference. Does nothing when it already matches. Use it for small drift such as rounding, not for money that was really spent: record that as an expense instead.",
      inputSchema: reconcileAccountSchema
    },
    async (input) => jsonResult(await reconcileAccount(userId, input.account, input.actual_balance, input.notes))
  );

  server.registerTool(
    "add_receivable",
    {
      title: "Add receivable",
      description: "Record money the user fronted or lent to someone and expects back, for example \"I paid 150k for Budi's lunch\". It lowers the balance of the account it left from but is not an expense, so it never appears in summaries, averages, or budgets. Pass the account it left from (a name from list_accounts) or omit it for the default account. When the person pays back, call mark_receivable_reimbursed, not add_transaction with type income.",
      inputSchema: addReceivableSchema
    },
    async (input) => jsonResult(await createReceivable(userId, input))
  );

  server.registerTool(
    "list_receivables",
    {
      title: "List receivables",
      description: "List money people still owe the user (status open, the default), already paid back (settled), or both (all). Each row shows amount, paid, remaining and its payments. Always returns outstanding_total and outstanding_by_borrower, which is who still owes how much (counting only what is left on partly paid rows). Use it to find the id before mark_receivable_reimbursed. Outstanding receivables are not part of any account balance.",
      inputSchema: listReceivablesSchema
    },
    async (input) => jsonResult(await listReceivables(userId, input))
  );

  server.registerTool(
    "mark_receivable_reimbursed",
    {
      title: "Mark receivable reimbursed",
      description: "Record a repayment on one receivable. Without amount it settles everything still owed on that row. With amount it is a partial payment: the row stays open with a smaller remaining until the payments add up, then it becomes settled. The amount cannot exceed the row's remaining. When someone pays a sum that covers several of their receivables (for example 100k against four open rows), decide the split with the user (oldest first unless told otherwise) and call this once per row with that row's share; list_receivables shows paid and remaining per row. The money returns to the account you pass (a name from list_accounts) or the default account. This is not income: it only raises that account's balance and never changes income, summaries, or averages. Fails if the row is already settled.",
      inputSchema: markReceivableReimbursedSchema
    },
    async (input) => jsonResult(await settleReceivable(userId, input.id, { account: input.account, date: input.date, amount: input.amount }))
  );

  server.registerTool(
    "update_receivable",
    {
      title: "Update receivable",
      description: "Correct a receivable. Only supply what should change. Amount and account can only change while it is still open, and the amount must stay above what is already paid; borrower, date, and notes can change anytime.",
      inputSchema: updateReceivableSchema
    },
    async (input) => jsonResult(await updateReceivable(userId, input.id, {
      borrower: input.borrower,
      amount: input.amount,
      account: input.account,
      date: input.date,
      notes: input.notes
    }))
  );

  server.registerTool(
    "delete_receivable",
    {
      title: "Delete receivable",
      description: "Delete one receivable by id, open or settled. The balances it moved go back to what they were before it was recorded.",
      inputSchema: deleteReceivableSchema,
      annotations: { destructiveHint: true }
    },
    async (input) => jsonResult(await deleteReceivable(userId, input.id))
  );

  server.registerTool(
    "add_debt",
    {
      title: "Add debt",
      description: "Record money the user borrowed and must pay back, for example \"I borrowed 500k from Budi\" or a loan from a bank. It raises the balance of the account the money arrived in but is not income, so it never appears in summaries, averages, or budgets. Pass the account it arrived in (a name from list_accounts) or omit it for the default account. When the user pays it back, call mark_debt_repaid, not add_transaction with type expense. This is the opposite of add_receivable, which is money others owe the user.",
      inputSchema: addDebtSchema
    },
    async (input) => jsonResult(await createDebt(userId, input))
  );

  server.registerTool(
    "list_debts",
    {
      title: "List debts",
      description: "List money the user still owes (status open, the default), already repaid (settled), or both (all). Each row shows amount, paid, remaining and its payments. Always returns outstanding_total and outstanding_by_creditor, which is who the user still owes how much (counting only what is left on partly repaid rows). Use it to find the id before mark_debt_repaid. Outstanding debts are not subtracted from any account balance.",
      inputSchema: listDebtsSchema
    },
    async (input) => jsonResult(await listDebts(userId, input))
  );

  server.registerTool(
    "mark_debt_repaid",
    {
      title: "Mark debt repaid",
      description: "Record a repayment on one debt. Without amount it settles everything still owed on that row. With amount it is a partial payment: the row stays open with a smaller remaining until the payments add up, then it becomes settled. The amount cannot exceed the row's remaining. When one payment covers several debts to the same creditor, decide the split with the user (oldest first unless told otherwise) and call this once per row. The money leaves the account you pass (a name from list_accounts) or the default account. This is not an expense: it only lowers that account's balance and never changes summaries or budgets. Fails if the row is already settled.",
      inputSchema: markDebtRepaidSchema
    },
    async (input) => jsonResult(await repayDebt(userId, input.id, { account: input.account, date: input.date, amount: input.amount }))
  );

  server.registerTool(
    "update_debt",
    {
      title: "Update debt",
      description: "Correct a debt. Only supply what should change. Amount and account can only change while it is still open, and the amount must stay above what is already paid; creditor, date, and notes can change anytime.",
      inputSchema: updateDebtSchema
    },
    async (input) => jsonResult(await updateDebt(userId, input.id, {
      creditor: input.creditor,
      amount: input.amount,
      account: input.account,
      date: input.date,
      notes: input.notes
    }))
  );

  server.registerTool(
    "delete_debt",
    {
      title: "Delete debt",
      description: "Delete one debt by id, open or settled, together with its repayments. The balances it moved go back to what they were before it was recorded.",
      inputSchema: deleteDebtSchema,
      annotations: { destructiveHint: true }
    },
    async (input) => jsonResult(await deleteDebt(userId, input.id))
  );

  server.registerTool(
    "get_dashboard_link",
    {
      title: "Get dashboard link",
      description: "Return a link to the user's Moneytor dashboard in the browser, opened on a pay period, a custom date range, or one account. With nothing given it opens the current pay period (or the calendar month when there is none) for all accounts. The user signs in first if they are not already.",
      inputSchema: dashboardLinkSchema,
      annotations: { readOnlyHint: true }
    },
    async (input) => jsonResult({ url: await dashboardLink(userId, input) })
  );

  return server;
}
