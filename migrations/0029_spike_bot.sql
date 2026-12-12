-- Дев'ятий бот Volume Spike (bot = 'spk'): стрибок обсягу на свічці 5m замість новини.
--
-- Навіщо він. Бот подій чекає на новину, а новини приходять нерівно: 9–18 придатних за добу в будні
-- й 0–6 на вихідних, 85% з них про BTC. Щоб дати йому 3–4 угоди на добу (міграція 0026), довелось
-- зняти цінове підтвердження — тобто саме ту частину правил, яку перевіряв бектест. Цей бот іде
-- іншим шляхом: пороги лишаються перевіреними, а частота набирається шириною списку. Стрибок обсягу
-- в 20 разів до звичайного сам собою є слідом події: хтось уже знає новину й торгує.
--
-- Правила: свічка 5m з обсягом ≥ 20× середнього за добу й рухом 3…10 типових рухів свічки (і ≥ 1%),
-- вхід за ринком у бік стрибка, стоп 3 ATR(14) 1h (не ближче 1%), тейк 2R, горизонт 12 годин,
-- до 4 позицій, пауза по монеті 12 годин. Моделі немає зовсім: заголовків бот не читає, рахує лише код.
-- Облік у R. Паперова торгівля: на біржу нічого не йде.
--
-- Бектест (npm run backtest:spike, 2023-11 — 2026-11, 83 монети широкого списку — з тими, що за цей
-- час обвалились чи зникли, бо саме на таких бот у проді й натрапить). Головне, що він показав:
-- 3–4 угоди на добу з цієї стратегії дістати НЕ ВИХОДИТЬ. Частота й перевага пов'язані жорстко, і
-- в'яже їх ліквідність монети:
--   без порога обігу   2.65 угоди/добу   +0.001R   навчання +0.012R   тест −0.014R   просадка 45R
--   обіг ≥ 50 млн      1.35              +0.034R            +0.044R        +0.011R           28R
--   обіг ≥ 100 млн     0.94              +0.033R            +0.050R        −0.014R           24R
--   обіг ≥ 250 млн     0.45              +0.086R            +0.105R        +0.031R           23R
-- Сітка порогів детектора (48 комбінацій обсягу й руху) на широкому списку дає мінус на тестовому
-- році В УСІХ 48, зокрема найкращі на навчанні (30× і 5…7σ: навчання +0.092R, тест −0.036R). Те саме
-- видно й через розмір списку: топ-30 за капіталізацією 0.99 угоди/добу й +0.055R, топ-50 1.66 і
-- +0.036R, широкі 83 — 2.65 і +0.001R. Але рейтинг капіталізації на листопад 2026 — це вибір заднім
-- числом, якого в проді немає, а поріг обігу бот перевіряє наперед, тож сито саме в обігу.
-- Пауза й кількість місць частоти не дають: з 12 годин до 1 частота росте з 2.65 до 2.77 угоди/добу.
--
-- Стартово взято обіг ≥ 50 млн: єдина точка, де на добу є більше ніж одна угода, а тестовий рік ще
-- не в мінусі (+0.011R). Це 1.35 угоди на добу, а не 3–4. Хто хоче частоти — ставить spk_min_turnover_m
-- у 0 і отримує 2.65 угоди на добу з нульовим очікуванням; проміжні значення є теж.
--
-- Бот увімкнено: він єдиний, чий тригер бектест бачить повністю (ціна, а не недоступний архів
-- заголовків), і працює незалежно від новинних стрічок — зокрема на вихідних. Перевага тонка:
-- 95% ДІ на весь період −0.020…0.080 перетинає нуль, тож це форвард-тест, а не підтверджена стратегія.

-- Кожен стрибок, який бот побачив, і що він із ним зробив: рядок один на стрибок (вікно свіжості
-- довше за цикл, тож той самий стрибок бот бачить кілька циклів поспіль), рішення в ньому — останнє.
CREATE TABLE spk_spikes (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  seen_at TEXT NOT NULL,                 -- UTC, коли бот розглянув стрибок останнього разу
  spike_at TEXT NOT NULL,                -- UTC, закриття свічки 5m, на якій стрибок видно
  symbol TEXT NOT NULL,
  side TEXT CHECK (side IN ('long', 'short')),  -- бік угоди; NULL, якщо до угоди не дійшло
  age_min REAL,                          -- вік стрибка на момент рішення, хв
  move_pct REAL,                         -- рух свічки стрибка, %
  move_sigma REAL,                       -- той самий рух у типових рухах свічки
  vol_mult REAL,                         -- обсяг свічки, разів до середнього у вікні
  turnover_m REAL,                       -- обіг монети за вікно перед стрибком, млн USDT
  -- Чому стрибок став або не став угодою.
  decision TEXT NOT NULL CHECK (decision IN ('traded', 'stale', 'no_side', 'no_slot', 'cooldown', 'no_candles', 'disabled', 'error')),
  position_id INTEGER,                   -- позиція, якщо стрибок узято
  UNIQUE (symbol, spike_at)
);
CREATE INDEX spk_spikes_seen ON spk_spikes (seen_at DESC);
CREATE INDEX spk_spikes_symbol ON spk_spikes (symbol, decision);

CREATE TABLE spk_positions (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  opened_at TEXT NOT NULL,               -- UTC, вхід за ринком у момент рішення
  symbol TEXT NOT NULL,
  side TEXT NOT NULL CHECK (side IN ('long', 'short')),
  entry REAL NOT NULL,
  stop REAL NOT NULL,
  target REAL NOT NULL,
  atr_1h REAL NOT NULL,
  max_hold_hours REAL NOT NULL,
  status TEXT NOT NULL DEFAULT 'open' CHECK (status IN ('open', 'target', 'stop', 'timeout')),
  closed_at TEXT,
  exit_price REAL,
  result_r REAL,                         -- до комісій
  fee_r REAL,                            -- вхід taker, тейк maker, стоп і час taker
  body TEXT NOT NULL                     -- JSON: сам стрибок на момент входу
);
CREATE INDEX spk_positions_open ON spk_positions (status) WHERE status = 'open';
CREATE INDEX spk_positions_opened ON spk_positions (opened_at DESC);

-- Денний облік у R: для підсумків за 7 / 30 / 90 днів і кривої на сторінці бота.
CREATE TABLE spk_days (
  day TEXT PRIMARY KEY,                  -- YYYY-MM-DD UTC
  result_r REAL NOT NULL,                -- закриті позиції доби до комісій
  fee_r REAL NOT NULL,
  trades INTEGER NOT NULL,               -- скільки позицій закрито
  spikes INTEGER NOT NULL,               -- скільки стрибків розглянуто
  traded INTEGER NOT NULL,               -- скільки з них стали угодою
  open INTEGER NOT NULL                  -- скільки позицій лишилось відкритими
);

INSERT INTO settings (key, value) VALUES
  ('spk_enabled', '"on"'),
  ('spk_top_n', '100'),
  ('spk_chunk', '8'),
  ('spk_max_positions', '4'),
  ('spk_vol_window', '288'),
  ('spk_min_vol_mult', '20'),
  ('spk_min_move_mult', '3'),
  ('spk_max_move_mult', '10'),
  ('spk_min_move_pct', '1'),
  ('spk_min_turnover_m', '50'),
  ('spk_stop_atr', '3'),
  ('spk_min_stop_pct', '1'),
  ('spk_target_r', '2'),
  ('spk_max_hold_hours', '12'),
  ('spk_cooldown_hours', '12'),
  ('spk_direction', '"momentum"'),
  ('spk_sides', '"both"'),
  ('spk_max_age_min', '45')
ON CONFLICT (key) DO NOTHING;
