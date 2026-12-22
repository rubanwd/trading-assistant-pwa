-- Два нові контртрендові боти на прохання користувача: Counter Trend Short (bot = 'cts', лише шорти)
-- і Counter Trend Dual (bot = 'ctd', обидва боки). Правила, розмір позиції й код — ті самі, що в Counter Trend;
-- тому таблиці лишаються спільними, а бота розрізняє колонка bot (ctr | cts | ctd).
--
-- Головна відмінність нових ботів — сито режиму (<prefix>_regime = market): контртрендовий вхід береться лише
-- в бік настрою ринку (тренд BTC 4h і частка монет вище EMA200 4h, той самий marketRegime, що в застосунку).
-- Без нього «обидва боки» дають −88% капіталу на рік і гірші за кожен бік окремо: ціна частіше вище EMA20 1h,
-- тож шортових ліміток удвічі більше, вони першими займають єдине місце й витісняють лонги.
-- У Dual нейтральний ринок віддано лонгам (<prefix>_neutral = long): докупівля падінь спирається на зростаючий
-- дрейф, а продаж ривків — ні, тож шорт лишається лише на підтвердженому ведмежому ринку.
-- У Short горизонт 48 год замість 24: шортам довший горизонт допомагає (−3% річних проти −14%), і 48, 72 та 96
-- год дають той самий знак, тож це не підібраний поріг.
--
-- Бектест 2023-11 — 2026-11 (20 монет, з фандингом і комісіями): обидва боти ≈ нуль, не плюс. Детально — у README
-- і в DUAL_BACKTEST (src/shared/tubeBacktest.ts). Тейк 25% і стоп 62% від суми позиції давали Dual +46% річних,
-- але це вершина сітки: сусідні значення стопа (40, 50, 75, 85%) дають від −53% до −30%, тож геометрія виходу
-- лишилась материнською (тейк 10%, стоп 25%). Жорсткий горизонт (<prefix>_hard_hold_hours) перевірено й вимкнено:
-- закриття в мінусі псує підсумок у кожному варіанті, бо ріже саме ті позиції, які система виводить у плюс відкатом.
--
-- Обидва боти вмикаються одразу — паперово, як решта: перевіряти їх треба живим ринком, бо бектест бачив
-- лише один повний цикл ринку й жодного періоду, коли ринок росте.
--
-- У CHECK колонки bot є ще 'ctb' — четвертий бот родини (Counter Trend Bull), який додає міграція 0033.
-- Значення перелічені тут, бо в SQLite CHECK не міняється без перестворення таблиці.

ALTER TABLE ctr_orders ADD COLUMN bot TEXT NOT NULL DEFAULT 'ctr' CHECK (bot IN ('ctr', 'ctb', 'cts', 'ctd'));
ALTER TABLE ctr_positions ADD COLUMN bot TEXT NOT NULL DEFAULT 'ctr' CHECK (bot IN ('ctr', 'ctb', 'cts', 'ctd'));

CREATE INDEX ctr_orders_bot ON ctr_orders (bot, created_at DESC);
CREATE INDEX ctr_positions_bot ON ctr_positions (bot, opened_at DESC);

-- Денний облік тепер по ботах: первинний ключ (bot, day) замість day. SQLite не вміє міняти ключ, тож таблиця
-- створюється заново, а наявні рядки стають рядками Counter Trend.
CREATE TABLE ctr_days_new (
  -- DEFAULT 'ctr' навмисно: міграція йде перед деплоєм нового коду, і старий код пише ctr_days без колонки bot.
  bot TEXT NOT NULL DEFAULT 'ctr' CHECK (bot IN ('ctr', 'ctb', 'cts', 'ctd')),
  day TEXT NOT NULL,                     -- YYYY-MM-DD UTC
  pnl_pct REAL NOT NULL,                 -- закриті позиції доби до комісій
  fee_pct REAL NOT NULL,
  funding_pct REAL NOT NULL,
  trades INTEGER NOT NULL,               -- скільки позицій закрито
  open INTEGER NOT NULL,                 -- чи лишилась позиція відкритою після циклу
  PRIMARY KEY (bot, day)
);
INSERT INTO ctr_days_new (bot, day, pnl_pct, fee_pct, funding_pct, trades, open)
  SELECT 'ctr', day, pnl_pct, fee_pct, funding_pct, trades, open FROM ctr_days;
DROP TABLE ctr_days;
ALTER TABLE ctr_days_new RENAME TO ctr_days;

INSERT INTO settings (key, value) VALUES
  ('cts_enabled', '"on"'),
  ('cts_top_n', '50'),
  ('cts_parts', '4'),
  ('cts_pick_n', '4'),
  ('cts_leverage', '5'),
  ('cts_take_pct', '10'),
  ('cts_stop_pct', '25'),
  ('cts_add_loss_pct', '20'),
  ('cts_add_after_hours', '1'),
  ('cts_add_take_pct', '1'),
  ('cts_max_adds', '1'),
  ('cts_max_hold_hours', '48'),
  ('cts_profile_hours', '240'),
  ('cts_bins', '50'),
  ('cts_min_entry_atr', '1'),
  ('cts_max_entry_atr', '4'),
  ('cts_trend_factor', '0.5'),
  ('cts_sides', '"short"'),
  ('cts_regime', '"market"'),
  ('cts_neutral', '"both"'),
  ('cts_hard_hold_hours', '0'),
  ('ctd_enabled', '"on"'),
  ('ctd_top_n', '50'),
  ('ctd_parts', '4'),
  ('ctd_pick_n', '4'),
  ('ctd_leverage', '5'),
  ('ctd_take_pct', '10'),
  ('ctd_stop_pct', '25'),
  ('ctd_add_loss_pct', '20'),
  ('ctd_add_after_hours', '1'),
  ('ctd_add_take_pct', '1'),
  ('ctd_max_adds', '1'),
  ('ctd_max_hold_hours', '24'),
  ('ctd_profile_hours', '240'),
  ('ctd_bins', '50'),
  ('ctd_min_entry_atr', '1'),
  ('ctd_max_entry_atr', '4'),
  ('ctd_trend_factor', '0.5'),
  ('ctd_sides', '"both"'),
  ('ctd_regime', '"market"'),
  ('ctd_neutral', '"long"'),
  ('ctd_hard_hold_hours', '0')
ON CONFLICT (key) DO NOTHING;
