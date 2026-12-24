-- Пірамідинг у Channel 20/10 і два нові боти родини каналу: Channel Multi 5 (cm5) і Channel Multi 10 (cm10).
--
-- Пірамідинг: раніше бот тримав одну позицію на монету й ігнорував наступні пробої того самого тренду — на BTC так
-- відкидалось 163 сигнали з 242. Тепер кожен наступний пробій додає позицію зі своїм входом, стопом і своїм R.
-- За бектестом 2020-01 — 2026-11 це 78 → 158 угод і +0.250R → +0.363R на угоду (2/3/4 позиції дають +0.340/+0.363/+0.365R,
-- тож 3 — середина плато). Ризик росте пропорційно: 3 позиції по 0.5% це 1.5% депозиту на одній монеті.
--
-- Channel Multi — ті самі правила 20/10 на кількох монетах, по черзі позицій на монету. Списки не перетинаються:
-- cm5 — перша п'ятірка за капіталізацією, cm10 — наступна десятка, щоб боти можна було порівнювати на різних монетах.
-- Таблиць не треба: ордери йдуть у bot_orders з власним bot, як у Channel 20/10.
--
-- chn_symbol (один контракт) замінено на chn_symbols (список): поле тепер однакове в усієї родини.

INSERT INTO settings (key, value)
SELECT 'chn_symbols', '["' || COALESCE(json_extract(value, '$'), 'BTCUSDT') || '"]' FROM settings WHERE key = 'chn_symbol'
ON CONFLICT (key) DO NOTHING;
INSERT INTO settings (key, value) VALUES ('chn_symbols', '["BTCUSDT"]') ON CONFLICT (key) DO NOTHING;
DELETE FROM settings WHERE key = 'chn_symbol';

INSERT INTO settings (key, value) VALUES
  ('chn_max_units', '3'),
  ('chn_max_positions', '3'),

  ('cm5_enabled', '"on"'),
  ('cm5_symbols', '["BTCUSDT","ETHUSDT","BNBUSDT","SOLUSDT","XRPUSDT"]'),
  ('cm5_entry_days', '20'),
  ('cm5_exit_days', '10'),
  ('cm5_entry_window_hours', '2'),
  ('cm5_max_units', '2'),
  ('cm5_max_positions', '5'),

  ('cm10_enabled', '"on"'),
  ('cm10_symbols', '["DOGEUSDT","ADAUSDT","TRXUSDT","AVAXUSDT","LINKUSDT","DOTUSDT","BCHUSDT","LTCUSDT","ATOMUSDT","ETCUSDT"]'),
  ('cm10_entry_days', '20'),
  ('cm10_exit_days', '10'),
  ('cm10_entry_window_hours', '2'),
  ('cm10_max_units', '2'),
  ('cm10_max_positions', '10')
ON CONFLICT (key) DO NOTHING;

-- Channel 20/10 вимкнули міграцією 0031 разом зі збитковими ботами, хоча він за 17 діб не закрив жодної угоди:
-- вимикали його за відсутність результату, а не за збиток. Пірамідинг змінює саме це — угод стає вдвічі більше, —
-- тож бот вмикається назад на прохання користувача, паперово, поруч із двома новими.
UPDATE settings SET value = '"on"' WHERE key = 'chn_enabled';
