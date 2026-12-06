import { readFileSync } from "node:fs";
import { describe, expect, it } from "vitest";
import { PGlite } from "@electric-sql/pglite";

describe("schema.sql", () => {
  it("carrega no Postgres, impõe idempotência por external_id e calcula as views", async () => {
    const db = new PGlite();
    await db.exec(readFileSync("db/schema.sql", "utf8"));

    await db.exec(`
      INSERT INTO account (id, type, name) VALUES
        ('cc','checking','Conta'),('card','credit_card','Cartão'),('inv','investment','Inv');
      INSERT INTO balance_snapshot VALUES
        ('cc','2026-03-30',300000,NULL),('card','2026-03-30',-80000,NULL),('inv','2026-03-30',1000000,NULL),
        ('cc','2026-03-01',999,NULL);
      INSERT INTO manual_entry (id,name,side,value_cents) VALUES
        ('m1','Carro','asset',3000000),('m2','Financiamento','liability',1200000);
      INSERT INTO ledger_transaction (id,account_id,external_id,date,amount_cents,raw_description,kind) VALUES
        ('t1','cc','e1','2026-03-05',500000,'Salário','income'),
        ('t2','card','e2','2026-03-06',-30000,'Mercado','expense'),
        ('t3','card','e3','2026-03-12',-15000,'Tênis','expense'),
        ('t4','card','e4','2026-03-20',15000,'Estorno','refund'),
        ('t5','cc','e5','2026-03-25',-45000,'Fatura','card_payment'),
        ('t6','cc','e6','2026-03-26',-100000,'TED','transfer_internal'),
        ('t7','cc','e7','2026-03-27',-9000,'Removida','expense');
      UPDATE ledger_transaction SET removed_at = now() WHERE id = 't7';
    `);

    const totals = await db.query<{ month: string; spent_cents: string; income_cents: string }>("SELECT * FROM v_month_totals");
    expect(totals.rows).toHaveLength(1);
    expect(Number(totals.rows[0]!.spent_cents)).toBe(30000); // 30000 + 15000 - 15000; fatura, TED e removida fora
    expect(Number(totals.rows[0]!.income_cents)).toBe(500000);

    const nw = await db.query<{ gross_cents: string; liabilities_cents: string; liquid_cents: string }>("SELECT * FROM v_net_worth");
    expect(Number(nw.rows[0]!.gross_cents)).toBe(300000 + 1000000 + 3000000); // snapshot mais recente por conta
    expect(Number(nw.rows[0]!.liabilities_cents)).toBe(80000 + 1200000);
    expect(Number(nw.rows[0]!.liquid_cents)).toBe(300000);

    await expect(
      db.exec(`INSERT INTO ledger_transaction (id,account_id,external_id,date,amount_cents,raw_description) VALUES ('dup','cc','e1','2026-03-05',1,'x')`),
    ).rejects.toThrow();
    await db.close();
  });
});
