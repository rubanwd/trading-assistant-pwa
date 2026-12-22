-- Три нові боти родини «AI Analyst» на прохання користувача: та сама база (бал коду → вибір агента →
-- облік за свічками 1h), інші правила й інший промпт. Докладно, чому саме такі, — у src/shared/aiBots.ts.
--
-- Колонка bot у picks: ідеї всіх чотирьох ботів живуть в одній таблиці, як ордери контртрендової родини.
-- CHECK немає навмисно: у SQLite його не змінити без перестворення таблиці, а кожен новий бот родини
-- означав би ще одну таку міграцію. Ідентифікатори перевіряє код (isAiBot).
ALTER TABLE picks ADD COLUMN bot TEXT NOT NULL DEFAULT 'ai';

-- Відкриті ідеї шукаються по (desk, bot): кожен бот не бере монету, по якій у НЬОГО вже є відкрита ідея.
CREATE INDEX picks_bot_open ON picks (desk, bot, status) WHERE status = 'open';
CREATE INDEX picks_bot ON picks (bot, desk, id DESC);

INSERT INTO settings (key, value) VALUES
  -- AI Momentum: сильний імпульс, ціль 3R, горизонт 48 год.
  ('aim_enabled', '"on"'),
  ('aim_style', '"swing"'),
  ('aim_min_rsi_1h', '70'),
  ('aim_target_r', '3'),
  ('aim_stop_atr', '1.5'),
  ('aim_stop_tf', '"4h"'),
  ('aim_horizon_hours', '48'),
  ('aim_entry', '"market"'),
  ('aim_regime', '"off"'),
  ('aim_neutral', '"both"'),
  ('aim_min_score', '0'),
  -- AI Select: те саме, але лише найсильніший імпульс — приблизно дві ідеї на добу.
  ('ais_enabled', '"on"'),
  ('ais_style', '"swing"'),
  ('ais_min_rsi_1h', '75'),
  ('ais_target_r', '3'),
  ('ais_stop_atr', '1.5'),
  ('ais_stop_tf', '"4h"'),
  ('ais_horizon_hours', '48'),
  ('ais_entry', '"market"'),
  ('ais_regime', '"off"'),
  ('ais_neutral', '"both"'),
  ('ais_min_score', '0'),
  -- AI Wide: звичайний поріг імпульсу, широкий стоп 2.5 ATR 4h, ставка на дрейф за дві доби.
  ('aiw_enabled', '"on"'),
  ('aiw_style', '"swing"'),
  ('aiw_min_rsi_1h', '65'),
  ('aiw_target_r', '3'),
  ('aiw_stop_atr', '2.5'),
  ('aiw_stop_tf', '"4h"'),
  ('aiw_horizon_hours', '48'),
  ('aiw_entry', '"market"'),
  ('aiw_regime', '"off"'),
  ('aiw_neutral', '"both"'),
  ('aiw_min_score', '0')
ON CONFLICT (key) DO NOTHING;
