-- Schema PostgreSQL do CFO pessoal. Valores em centavos (bigint), nunca float.
-- Convenção de sinal: negativo reduz o valor da conta; em cartão, compra é negativa.

CREATE TABLE institution (
  id        text PRIMARY KEY,
  name      text NOT NULL,
  logo_url  text,
  provider  text NOT NULL DEFAULT 'meupluggy'
);

CREATE TABLE connection (
  id               text PRIMARY KEY,
  institution_id   text NOT NULL REFERENCES institution(id),
  pluggy_item_id   text NOT NULL UNIQUE,
  status           text NOT NULL,
  execution_status text,
  -- quando o provedor leu o banco pela última vez (MeuPluggy atualiza uma vez por dia)
  provider_updated_at timestamptz,
  -- quando este app leu o provedor pela última vez
  last_sync_at     timestamptz,
  last_error       text
);

CREATE TABLE account (
  id             text PRIMARY KEY,
  connection_id  text REFERENCES connection(id),
  type           text NOT NULL CHECK (type IN ('checking','savings','credit_card','investment','loan','manual')),
  name           text NOT NULL,
  currency       text NOT NULL DEFAULT 'BRL',
  external_id    text,
  -- só para cartão: datas do ciclo informadas pelo emissor
  credit_close_date date,
  credit_due_date   date,
  credit_limit_cents bigint,
  UNIQUE (connection_id, external_id)
);

CREATE TABLE balance_snapshot (
  account_id        text NOT NULL REFERENCES account(id),
  day               date NOT NULL,
  balance_cents     bigint NOT NULL,
  available_cents   bigint,
  PRIMARY KEY (account_id, day)
);

CREATE TABLE merchant (
  id                  text PRIMARY KEY,
  normalized_name     text NOT NULL UNIQUE,
  description_patterns text[] NOT NULL DEFAULT '{}'
);

CREATE TABLE category (
  id         text PRIMARY KEY,
  name       text NOT NULL,
  parent_id  text REFERENCES category(id),
  type       text NOT NULL CHECK (type IN ('fixed','variable','income','neutral'))
);

CREATE TABLE card_bill (
  id                      text PRIMARY KEY,
  account_id              text NOT NULL REFERENCES account(id),
  closing_date            date,
  due_date                date NOT NULL,
  total_cents             bigint NOT NULL,
  paid_at                 date,
  outstanding_cents       bigint,
  payment_transaction_id  text
);

CREATE TABLE ledger_transaction (
  id                  text PRIMARY KEY,
  account_id          text NOT NULL REFERENCES account(id),
  external_id         text NOT NULL,
  date                date NOT NULL,
  competence          date,
  amount_cents        bigint NOT NULL,
  raw_description     text NOT NULL,
  merchant_id         text REFERENCES merchant(id),
  category_id         text REFERENCES category(id),
  kind                text NOT NULL DEFAULT 'unclassified'
                      CHECK (kind IN ('expense','income','transfer_internal','card_payment','investment_move','refund','unclassified')),
  kind_locked         boolean NOT NULL DEFAULT false,
  transfer_group_id   text,
  bill_id             text REFERENCES card_bill(id) DEFERRABLE INITIALLY DEFERRED,
  refund_of_id        text REFERENCES ledger_transaction(id) DEFERRABLE INITIALLY DEFERRED,
  installment_number  int,
  installment_total   int,
  status              text NOT NULL DEFAULT 'POSTED',
  removed_at          timestamptz,
  raw                 jsonb,
  -- idempotência da leitura diária: o mesmo lançamento do provedor nunca entra duas vezes
  UNIQUE (account_id, external_id)
);
CREATE INDEX ledger_transaction_date_idx ON ledger_transaction (date) WHERE removed_at IS NULL;
CREATE INDEX ledger_transaction_group_idx ON ledger_transaction (transfer_group_id) WHERE transfer_group_id IS NOT NULL;

ALTER TABLE card_bill
  ADD CONSTRAINT card_bill_payment_fk FOREIGN KEY (payment_transaction_id) REFERENCES ledger_transaction(id) DEFERRABLE INITIALLY DEFERRED;

CREATE TABLE categorization_rule (
  id           text PRIMARY KEY,
  merchant_id  text REFERENCES merchant(id),
  text_match   text,
  min_cents    bigint,
  max_cents    bigint,
  category_id  text NOT NULL REFERENCES category(id),
  origin       text NOT NULL CHECK (origin IN ('user','system')),
  priority     int NOT NULL DEFAULT 100
);

CREATE TABLE recurrence (
  id               text PRIMARY KEY,
  merchant_id      text REFERENCES merchant(id),
  description      text,
  expected_cents   bigint NOT NULL,
  period           text NOT NULL CHECK (period IN ('weekly','monthly','yearly')),
  next_date        date,
  confidence       numeric(4,3) NOT NULL DEFAULT 0,
  confirmed        boolean NOT NULL DEFAULT false
);

CREATE TABLE scheduled_item (
  id             text PRIMARY KEY,
  type           text NOT NULL,
  amount_cents   bigint NOT NULL,
  date           date NOT NULL,
  recurrence_id  text REFERENCES recurrence(id),
  origin         text NOT NULL CHECK (origin IN ('installment','manual_bill','planned_contribution','bill','recurrence')),
  certain        boolean NOT NULL DEFAULT true,
  label          text NOT NULL
);

CREATE TABLE asset (
  id         text PRIMARY KEY,
  class      text NOT NULL,
  name       text NOT NULL,
  issuer     text,
  index_name text,
  maturity   date
);

CREATE TABLE investment_operation (
  id            text PRIMARY KEY,
  asset_id      text NOT NULL REFERENCES asset(id),
  account_id    text REFERENCES account(id),
  date          date NOT NULL,
  type          text NOT NULL CHECK (type IN ('buy','sell','income','amortization')),
  quantity      numeric(24,8),
  amount_cents  bigint NOT NULL
);

CREATE TABLE position_snapshot (
  asset_id            text NOT NULL REFERENCES asset(id),
  day                 date NOT NULL,
  quantity            numeric(24,8),
  market_value_cents  bigint NOT NULL,
  source              text NOT NULL,
  PRIMARY KEY (asset_id, day)
);

CREATE TABLE manual_entry (
  id            text PRIMARY KEY,
  name          text NOT NULL,
  side          text NOT NULL CHECK (side IN ('asset','liability')),
  value_cents   bigint NOT NULL,
  updated_at    timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE budget (
  month        text NOT NULL CHECK (month ~ '^\d{4}-\d{2}$'),
  category_id  text NOT NULL REFERENCES category(id),
  limit_cents  bigint NOT NULL,
  PRIMARY KEY (month, category_id)
);

CREATE TABLE goal (
  id            text PRIMARY KEY,
  name          text NOT NULL,
  target_cents  bigint NOT NULL,
  deadline      date,
  account_id    text REFERENCES account(id),
  asset_id      text REFERENCES asset(id),
  priority      int NOT NULL DEFAULT 100
);

CREATE TABLE projection_run (
  id           text PRIMARY KEY,
  generated_at timestamptz NOT NULL DEFAULT now(),
  horizon_days int NOT NULL,
  assumptions  jsonb NOT NULL,
  series       jsonb NOT NULL
);

CREATE TABLE insight (
  id            text PRIMARY KEY,
  type          text NOT NULL,
  impact_cents  bigint,
  payload       jsonb NOT NULL,
  text          text,
  status        text NOT NULL DEFAULT 'new' CHECK (status IN ('new','seen','dismissed')),
  generated_at  timestamptz NOT NULL DEFAULT now()
);

CREATE TABLE app_setting (
  key    text PRIMARY KEY,
  value  jsonb NOT NULL
);

CREATE TABLE sync_run (
  id          bigserial PRIMARY KEY,
  started_at  timestamptz NOT NULL,
  finished_at timestamptz,
  ok          boolean,
  report      jsonb
);

CREATE TABLE audit_log (
  id          bigserial PRIMARY KEY,
  actor       text NOT NULL,
  action      text NOT NULL,
  entity      text NOT NULL,
  before      jsonb,
  after       jsonb,
  at          timestamptz NOT NULL DEFAULT now()
);

-- Indicadores derivados ficam em views, não em tabelas.

-- Despesa líquida e receita por mês de competência. Fatura paga, transferência e aplicação ficam de fora.
CREATE VIEW v_month_totals AS
SELECT
  to_char(COALESCE(competence, date), 'YYYY-MM') AS month,
  COALESCE(sum(-amount_cents) FILTER (WHERE kind = 'expense'), 0)
    - COALESCE(sum(amount_cents) FILTER (WHERE kind = 'refund'), 0) AS spent_cents,
  COALESCE(sum(amount_cents) FILTER (WHERE kind = 'income'), 0) AS income_cents
FROM ledger_transaction
WHERE removed_at IS NULL
GROUP BY 1;

-- Saldo mais recente por conta.
CREATE VIEW v_latest_balance AS
SELECT DISTINCT ON (account_id) account_id, day, balance_cents
FROM balance_snapshot
ORDER BY account_id, day DESC;

-- Patrimônio: bruto, passivos e líquido. Cartão e empréstimo com saldo negativo são obrigação.
CREATE VIEW v_net_worth AS
WITH b AS (
  SELECT a.type, l.balance_cents
  FROM v_latest_balance l JOIN account a ON a.id = l.account_id
),
manual AS (
  SELECT
    COALESCE(sum(value_cents) FILTER (WHERE side = 'asset'), 0)     AS assets,
    COALESCE(sum(value_cents) FILTER (WHERE side = 'liability'), 0) AS liabilities
  FROM manual_entry
)
SELECT
  (SELECT COALESCE(sum(balance_cents), 0) FROM b WHERE type NOT IN ('credit_card','loan'))
    + (SELECT COALESCE(sum(balance_cents), 0) FROM b WHERE type IN ('credit_card','loan') AND balance_cents > 0)
    + manual.assets AS gross_cents,
  (SELECT COALESCE(sum(-balance_cents), 0) FROM b WHERE type IN ('credit_card','loan') AND balance_cents < 0)
    + manual.liabilities AS liabilities_cents,
  (SELECT COALESCE(sum(balance_cents), 0) FROM b WHERE type IN ('checking','savings')) AS liquid_cents
FROM manual;
