-- Сьомий бот Counter Trend (bot = 'ctr'): контртренд на найрухливіших монетах топ-50 з плечем і добором.
-- Капітал ділиться на 4 частини; щогодини, поки позиції немає, 4 найрухливіші монети отримують по лімітці
-- проти тренду на рівні з найбільшим обсягом у горизонтальному профілі. Перша виконана лімітка скасовує решту:
-- позиція завжди одна. Тейк — 10% від суми позиції, стопа немає; на −20% бот добирає другу частину й переставляє
-- тейк на 1%. Позиція в плюсі, що прожила 4 години, закривається за ринком. Єдиний примусовий вихід — ліквідація.
-- Облік у % капіталу бота (як Funding Carry і Trend Basket), а не в R: стопа немає, тож R не визначений.
CREATE TABLE ctr_orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  created_at TEXT NOT NULL,              -- UTC, коли лімітку поставлено
  symbol TEXT NOT NULL,
  side TEXT NOT NULL CHECK (side IN ('long', 'short')),
  kind TEXT NOT NULL CHECK (kind IN ('entry', 'add')),  -- entry: вхід у нову позицію; add: добір до відкритої
  position_id INTEGER,                   -- позиція, до якої належить ордер (для add одразу, для entry після виконання)
  rank INTEGER NOT NULL,                 -- місце монети в рейтингу руху, від 1
  price REAL NOT NULL,                   -- ціна монети в момент постановки
  atr REAL NOT NULL,                     -- ATR(14) 1h
  entry REAL NOT NULL,                   -- лімітна ціна
  target REAL NOT NULL,                  -- тейк, яким був би вхід за цією ліміткою
  basis TEXT NOT NULL CHECK (basis IN ('profile', 'level', 'trend')), -- звідки рівень
  offset_atr REAL NOT NULL,              -- відстань лімітки від ціни, ATR
  expires_at TEXT,                       -- NULL: добір живе, поки жива позиція
  status TEXT NOT NULL DEFAULT 'pending' CHECK (status IN ('pending', 'cancelled', 'filled')),
  resolved_at TEXT,
  body TEXT NOT NULL                     -- JSON: ознаки монети й рівні профілю в момент постановки
);
CREATE INDEX ctr_orders_active ON ctr_orders (status) WHERE status = 'pending';
CREATE INDEX ctr_orders_created ON ctr_orders (created_at DESC);

CREATE TABLE ctr_positions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  opened_at TEXT NOT NULL,               -- UTC, свічка 15m, на якій виконалась лімітка
  symbol TEXT NOT NULL,
  side TEXT NOT NULL CHECK (side IN ('long', 'short')),
  leverage REAL NOT NULL,
  share REAL NOT NULL,                   -- маржа, частка капіталу бота: 0.25 на вході, +0.25 за кожен добір
  entry REAL NOT NULL,                   -- середня ціна входу
  target REAL NOT NULL,                  -- чинний тейк
  liq REAL NOT NULL,                     -- розрахункова ціна ліквідації
  adds INTEGER NOT NULL DEFAULT 0,
  tracked_to TEXT,                       -- до якого часу свічки 15m уже пораховано (щоб не зарахувати подію двічі)
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'closed')),
  closed_at TEXT,
  exit_price REAL,
  reason TEXT,                           -- target | timeout | liquidation
  pnl_pct REAL NOT NULL DEFAULT 0,       -- % капіталу бота до комісій і фандингу
  fee_pct REAL NOT NULL DEFAULT 0,       -- комісії входів і виходу, % капіталу
  funding_pct REAL NOT NULL DEFAULT 0,   -- фандинг за час позиції, % капіталу (нараховується на виході)
  funding_events INTEGER NOT NULL DEFAULT 0,
  body TEXT NOT NULL                     -- JSON: ознаки монети на вході, рівень лімітки, добори
);
CREATE INDEX ctr_positions_status ON ctr_positions (status);
CREATE INDEX ctr_positions_opened ON ctr_positions (opened_at DESC);

-- Денний облік у % капіталу бота: для підсумків за 7 / 30 / 90 днів.
CREATE TABLE ctr_days (
  day TEXT PRIMARY KEY,                  -- YYYY-MM-DD UTC
  pnl_pct REAL NOT NULL,                 -- закриті позиції доби до комісій
  fee_pct REAL NOT NULL,
  funding_pct REAL NOT NULL,
  trades INTEGER NOT NULL,               -- скільки позицій закрито
  open INTEGER NOT NULL                  -- чи лишилась позиція відкритою після циклу
);

INSERT INTO settings (key, value) VALUES
  ('ctr_enabled', '"off"'),
  ('ctr_top_n', '50'),
  ('ctr_parts', '4'),
  ('ctr_pick_n', '4'),
  ('ctr_leverage', '5'),
  ('ctr_take_pct', '10'),
  ('ctr_add_loss_pct', '20'),
  ('ctr_add_after_hours', '1'),
  ('ctr_add_take_pct', '1'),
  ('ctr_max_adds', '1'),
  ('ctr_max_hold_hours', '4'),
  ('ctr_profile_hours', '240'),
  ('ctr_bins', '50'),
  ('ctr_min_entry_atr', '1'),
  ('ctr_max_entry_atr', '4'),
  ('ctr_trend_factor', '0.5')
ON CONFLICT (key) DO NOTHING;
