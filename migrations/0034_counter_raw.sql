-- Counter Trend Short Raw (csr) і Counter Trend Dual Raw (cdr) — на прохання користувача: ті самі боти
-- cts і ctd, але з вимкненим ситом настрою ринку, щоб ціну сита можна було побачити на живому ринку,
-- а не лише в бектесті. Усі інші значення збігаються з материнськими до останнього: інакше порівняння
-- нічого не означає. Пари виходять такі: ctb ↔ ctr (той і так без сита), cts ↔ csr, ctd ↔ cdr.
--
-- Бектест 2023-11 — 2026-11, 20 монет, з комісіями й фандингом: csr −9.9% капіталу на рік проти −3.4%
-- у cts (угод 1345 замість 813, просадка 137% замість 92%), cdr −88.3% проти −0.2% у ctd. Тобто за
-- бектестом сито коштує 6 пунктів річних у шорті й 88 у двосторонньому боті — саме це й перевіряємо.
--
-- Заразом знімається CHECK з колонки bot: у SQLite його не змінити без перестворення таблиці, і кожен
-- новий бот родини інакше означав би ще одну таку міграцію. Перелік ідентифікаторів перевіряє код
-- (isCounterBot у src/shared/bots.ts), а не база. DEFAULT 'ctr' лишається, бо міграція йде перед деплоєм.
CREATE TABLE ctr_orders_new (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  bot TEXT NOT NULL DEFAULT 'ctr',
  created_at TEXT NOT NULL,              -- UTC, коли лімітку поставлено
  symbol TEXT NOT NULL,
  side TEXT NOT NULL CHECK (side IN ('long', 'short')),
  kind TEXT NOT NULL CHECK (kind IN ('entry', 'add')),  -- entry: вхід у нову позицію; add: добір до відкритої
  position_id INTEGER,                   -- позиція, до якої належить ордер
  rank INTEGER NOT NULL,                 -- місце монети в рейтингу руху, від 1
  price REAL NOT NULL,                   -- ціна монети в момент постановки
  atr REAL NOT NULL,                     -- ATR(14) 1h
  entry REAL NOT NULL,                   -- лімітна ціна
  target REAL NOT NULL,                  -- тейк, яким був би вхід за цією ліміткою
  stop REAL,                             -- стоп, яким був би вхід за цією ліміткою
  basis TEXT NOT NULL CHECK (basis IN ('profile', 'level', 'trend')), -- звідки рівень
  offset_atr REAL NOT NULL,              -- відстань лімітки від ціни, ATR
  expires_at TEXT,                       -- NULL: добір живе, поки жива позиція
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'cancelled', 'filled')),
  resolved_at TEXT,
  body TEXT NOT NULL                     -- JSON: ознаки монети й рівні профілю в момент постановки
);
INSERT INTO ctr_orders_new (id, bot, created_at, symbol, side, kind, position_id, rank, price, atr, entry, target, stop, basis, offset_atr, expires_at, status, resolved_at, body)
  SELECT id, bot, created_at, symbol, side, kind, position_id, rank, price, atr, entry, target, stop, basis, offset_atr, expires_at, status, resolved_at, body FROM ctr_orders;
DROP TABLE ctr_orders;
ALTER TABLE ctr_orders_new RENAME TO ctr_orders;
CREATE INDEX ctr_orders_active ON ctr_orders (status) WHERE status = 'pending';
CREATE INDEX ctr_orders_created ON ctr_orders (created_at DESC);
CREATE INDEX ctr_orders_bot ON ctr_orders (bot, created_at DESC);

CREATE TABLE ctr_positions_new (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  bot TEXT NOT NULL DEFAULT 'ctr',
  opened_at TEXT NOT NULL,               -- UTC, свічка 15m, на якій виконалась лімітка
  symbol TEXT NOT NULL,
  side TEXT NOT NULL CHECK (side IN ('long', 'short')),
  leverage REAL NOT NULL,
  share REAL NOT NULL,                   -- маржа, частка капіталу бота
  entry REAL NOT NULL,                   -- середня ціна входу
  target REAL NOT NULL,                  -- чинний тейк
  stop REAL,                             -- чинний стоп
  liq REAL NOT NULL,                     -- розрахункова ціна ліквідації
  adds INTEGER NOT NULL DEFAULT 0,
  tracked_to TEXT,                       -- до якого часу свічки 15m уже пораховано
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
  closed_at TEXT,
  exit_price REAL,
  reason TEXT,                           -- target | stop | timeout | liquidation
  pnl_pct REAL NOT NULL DEFAULT 0,       -- % капіталу бота до комісій і фандингу
  fee_pct REAL NOT NULL DEFAULT 0,
  funding_pct REAL NOT NULL DEFAULT 0,
  funding_events INTEGER NOT NULL DEFAULT 0,
  body TEXT NOT NULL                     -- JSON: ознаки монети на вході, рівень лімітки, добори
);
INSERT INTO ctr_positions_new (id, bot, opened_at, symbol, side, leverage, share, entry, target, stop, liq, adds, tracked_to, status, closed_at, exit_price, reason, pnl_pct, fee_pct, funding_pct, funding_events, body)
  SELECT id, bot, opened_at, symbol, side, leverage, share, entry, target, stop, liq, adds, tracked_to, status, closed_at, exit_price, reason, pnl_pct, fee_pct, funding_pct, funding_events, body FROM ctr_positions;
DROP TABLE ctr_positions;
ALTER TABLE ctr_positions_new RENAME TO ctr_positions;
CREATE INDEX ctr_positions_status ON ctr_positions (status);
CREATE INDEX ctr_positions_opened ON ctr_positions (opened_at DESC);
CREATE INDEX ctr_positions_bot ON ctr_positions (bot, opened_at DESC);

CREATE TABLE ctr_days_new (
  bot TEXT NOT NULL DEFAULT 'ctr',
  day TEXT NOT NULL,                     -- YYYY-MM-DD UTC
  pnl_pct REAL NOT NULL,                 -- закриті позиції доби до комісій
  fee_pct REAL NOT NULL,
  funding_pct REAL NOT NULL,
  trades INTEGER NOT NULL,               -- скільки позицій закрито
  open INTEGER NOT NULL,                 -- чи лишилась позиція відкритою після циклу
  PRIMARY KEY (bot, day)
);
INSERT INTO ctr_days_new (bot, day, pnl_pct, fee_pct, funding_pct, trades, open)
  SELECT bot, day, pnl_pct, fee_pct, funding_pct, trades, open FROM ctr_days;
DROP TABLE ctr_days;
ALTER TABLE ctr_days_new RENAME TO ctr_days;

INSERT INTO settings (key, value) VALUES
  ('csr_enabled', '"on"'),
  ('csr_top_n', '50'),
  ('csr_parts', '4'),
  ('csr_pick_n', '4'),
  ('csr_leverage', '5'),
  ('csr_take_pct', '10'),
  ('csr_stop_pct', '25'),
  ('csr_add_loss_pct', '20'),
  ('csr_add_after_hours', '1'),
  ('csr_add_take_pct', '1'),
  ('csr_max_adds', '1'),
  ('csr_max_hold_hours', '48'),
  ('csr_profile_hours', '240'),
  ('csr_bins', '50'),
  ('csr_min_entry_atr', '1'),
  ('csr_max_entry_atr', '4'),
  ('csr_trend_factor', '0.5'),
  ('csr_sides', '"short"'),
  ('csr_regime', '"off"'),
  ('csr_neutral', '"both"'),
  ('csr_hard_hold_hours', '0'),
  ('cdr_enabled', '"on"'),
  ('cdr_top_n', '50'),
  ('cdr_parts', '4'),
  ('cdr_pick_n', '4'),
  ('cdr_leverage', '5'),
  ('cdr_take_pct', '10'),
  ('cdr_stop_pct', '25'),
  ('cdr_add_loss_pct', '20'),
  ('cdr_add_after_hours', '1'),
  ('cdr_add_take_pct', '1'),
  ('cdr_max_adds', '1'),
  ('cdr_max_hold_hours', '24'),
  ('cdr_profile_hours', '240'),
  ('cdr_bins', '50'),
  ('cdr_min_entry_atr', '1'),
  ('cdr_max_entry_atr', '4'),
  ('cdr_trend_factor', '0.5'),
  ('cdr_sides', '"both"'),
  ('cdr_regime', '"off"'),
  ('cdr_neutral', '"long"'),
  ('cdr_hard_hold_hours', '0')
ON CONFLICT (key) DO UPDATE SET value = excluded.value;
