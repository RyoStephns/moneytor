import { afterAll, beforeAll, beforeEach, describe, expect, it } from "vitest";
import { forceStrictMode } from "./strict-mode.js";

// Same in-memory MCP client as account-tools.test.ts, aimed at the debt
// tools: what the model sees is the tool name, the zod schema and the error text.

const HAS_DB = Boolean(process.env.MYSQL_HOST && process.env.MYSQL_USER && process.env.MYSQL_DATABASE);

describe.skipIf(!HAS_DB)("debt tools over MCP (requires MySQL)", () => {
  let pool: import("mysql2/promise").Pool;
  let repo: typeof import("../src/repository.js");
  let client: import("@modelcontextprotocol/sdk/client/index.js").Client;
  let userId = 0;

  async function call(name: string, args: Record<string, unknown> = {}) {
    const res = await client.callTool({ name, arguments: args });
    const text = (res.content as { text: string }[])[0].text;
    return { isError: Boolean(res.isError), text, json: res.isError ? null : JSON.parse(text) };
  }

  const balance = async (name: string) => {
    const { json } = await call("list_accounts");
    return json.accounts.find((a: { name: string }) => a.name === name).balance;
  };

  beforeAll(async () => {
    const mysql = (await import("mysql2/promise")).default;
    forceStrictMode(mysql);
    repo = await import("../src/repository.js");
    pool = mysql.createPool({
      host: process.env.MYSQL_HOST,
      port: Number(process.env.MYSQL_PORT || 3306),
      user: process.env.MYSQL_USER,
      password: process.env.MYSQL_PASSWORD,
      database: process.env.MYSQL_DATABASE,
    });
    await pool.execute(`INSERT IGNORE INTO users (email, status) VALUES ('debt-tools@moneytor.test', 'active')`);
    const [rows] = await pool.execute<import("mysql2/promise").RowDataPacket[]>(`SELECT id FROM users WHERE email = 'debt-tools@moneytor.test'`);
    userId = Number(rows[0].id);

    const { Client } = await import("@modelcontextprotocol/sdk/client/index.js");
    const { InMemoryTransport } = await import("@modelcontextprotocol/sdk/inMemory.js");
    const { createMoneytorServer } = await import("../src/mcp.js");
    const [clientSide, serverSide] = InMemoryTransport.createLinkedPair();
    await createMoneytorServer(userId).connect(serverSide);
    client = new Client({ name: "test", version: "0.0.0" });
    await client.connect(clientSide);
  });

  beforeEach(async () => {
    await pool.execute(`DELETE FROM debts WHERE user_id = ?`, [userId]);
    await pool.execute(`DELETE FROM transactions WHERE user_id = ?`, [userId]);
    await pool.execute(`DELETE FROM accounts WHERE user_id = ?`, [userId]);
  });

  afterAll(async () => {
    await client.close();
    await pool.execute(`DELETE FROM users WHERE id = ?`, [userId]);
    await pool.end();
    await repo.closePool();
  });

  it("borrow raises the balance, repaying lowers it, income and expense stay put", async () => {
    await call("add_account", { name: "BCA", type: "bank", opening_balance: 1000000 });
    await call("add_account", { name: "Tunai", type: "cash", opening_balance: 50000 });
    const before = (await call("get_finance_summary")).json.totals;

    const added = await call("add_debt", { creditor: "Budi", amount: 500000, account: "BCA", notes: "darurat" });
    expect(added.json).toMatchObject({ creditor: "Budi", amount: 500000, remaining: 500000, account: "BCA", status: "open" });
    expect(await balance("BCA")).toBe(1500000);

    const open = await call("list_debts");
    expect(open.json.outstanding_total).toBe(500000);
    expect(open.json.outstanding_by_creditor).toEqual([{ creditor: "Budi", count: 1, total: 500000 }]);

    const partial = await call("mark_debt_repaid", { id: added.json.id, amount: 200000, account: "BCA" });
    expect(partial.json).toMatchObject({ status: "open", paid: 200000, remaining: 300000 });
    expect(await balance("BCA")).toBe(1300000);
    expect((await call("list_debts")).json.outstanding_total).toBe(300000);

    const tooMuch = await call("mark_debt_repaid", { id: added.json.id, amount: 300001 });
    expect(tooMuch.isError).toBe(true);
    expect(tooMuch.text).toMatch(/left to pay/);

    const rest = await call("mark_debt_repaid", { id: added.json.id, account: "Tunai" });
    expect(rest.json).toMatchObject({ status: "settled", paid: 500000, remaining: 0 });
    expect(rest.json.payments).toHaveLength(2);
    expect(await balance("BCA")).toBe(1300000);
    expect(await balance("Tunai")).toBe(-250000);

    expect((await call("get_finance_summary")).json.totals).toEqual(before);
    expect((await call("list_debts")).json.outstanding_total).toBe(0);
    expect((await call("list_debts", { status: "settled" })).json.debts).toHaveLength(1);

    const again = await call("mark_debt_repaid", { id: added.json.id });
    expect(again.isError).toBe(true);
    expect(again.text).toMatch(/already settled/);
  });

  it("update, delete, and bad input", async () => {
    await call("add_account", { name: "BCA", type: "bank", opening_balance: 100000 });
    expect((await call("add_debt", { creditor: "Budi", amount: -5 })).isError).toBe(true);
    expect((await call("add_debt", { creditor: "Budi", amount: 1000, account: "Nope" })).text).toMatch(/not found/);

    const { json } = await call("add_debt", { creditor: "Budi", amount: 10000 });
    expect(await balance("BCA")).toBe(110000);
    const edited = await call("update_debt", { id: json.id, amount: 20000, notes: "naik" });
    expect(edited.json).toMatchObject({ amount: 20000, notes: "naik" });
    expect(await balance("BCA")).toBe(120000);

    await call("mark_debt_repaid", { id: json.id, amount: 5000 });
    expect((await call("update_debt", { id: json.id, amount: 5000 })).isError).toBe(true);

    expect((await call("delete_debt", { id: json.id })).json).toEqual({ deleted: true, id: json.id });
    expect(await balance("BCA")).toBe(100000);
  });

  it("an account with a debt is archived, not deleted", async () => {
    await call("add_account", { name: "BCA", type: "bank" });
    await call("add_account", { name: "Tunai", type: "cash" });
    await call("add_debt", { creditor: "Budi", amount: 1000, account: "Tunai" });
    expect((await call("remove_account", { account: "Tunai" })).json.result).toBe("archived");
  });
});
