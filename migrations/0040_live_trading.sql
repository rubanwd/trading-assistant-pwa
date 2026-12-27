-- Розділ «Трейдінг»: ті самі боти, але їхні ордери йдуть на біржу через API, а не лише в базу.
--
-- На прохання користувача: «боти ... ті що будуть реально торгувати фючерсами на ByBit і Binance
-- через API ... Має бути налаштування плеча, а все інше має працювати точно по стратегії бота».
-- Це свідоме скасування правила «автоторгівлі немає», яке стояло в CLAUDE.md і README від початку
-- проєкту; README переписано разом з цією міграцією, разом із розділом «Перехід на реальні гроші».
--
-- ЯК ЦЕ ПРАЦЮЄ. Шар реальної торгівлі не ухвалює торгових рішень. Бот, як і раніше, рахує свій цикл
-- і пише намір у свої паперові таблиці (`bot_orders`, `ctr_orders`/`ctr_positions`, `evt_positions`,
-- `spk_positions`, `trend_holdings`). Новий крок циклу `live:<бот>` читає той самий намір і повторює
-- його на рахунку біржі: ставить ті самі ордери з тими самими стопами й тейками, знімає те, чого в
-- намірі вже немає, закриває позицію, яку бот закрив. Тому «все інше працює точно по стратегії»:
-- зміна правил бота міняє й реальну торгівлю, без жодного рядка в шарі.
--
-- ЧОГО ШАР НАВМИСНО НЕ РОБИТЬ:
--   * не наздоганяє пропущений вхід. Паперова лімітка «виконується» дотиком свічки, а на біржі вона
--     стоїть у черзі й часто не наливається — саме на тих угодах, які в папері найкращі (для
--     контртрендової родини це поміряно: вимога проходу лімітки коштувала 22 пункти річних, див.
--     міграцію 0038 і бота `cte`). Пропущений вхід позначається `missed` і не добирається ринком.
--     Виняток — боти, які й у папері входять за ринком (подія, стрибок, пробій каналу): їм дається
--     вікно `entry_grace_min` хвилин, бо пізній вхід за ринком — та сама угода з гіршою ціною;
--   * не додає своїх виходів: стоп і тейк ідуть на біржу разом із входом (нативні TP/SL Bybit), щоб
--     спрацювати навіть тоді, коли воркер спить;
--   * не чіпає чужого: ордер без нашого `client_id` на тому самому рахунку лишається як є.
--
-- ЗАПОБІЖНИКИ. Три незалежні: головний вимикач `live_enabled` (off зупиняє мирроринг усіх ботів
-- одразу), стан кожного бота (off / paused / running) і стеля обсягу одного ордера в доларах.
-- Стартові значення свідомо дрібні: капітал $100, стеля ордера $50, стан off, плече 1 — щоб перша
-- помилка коштувала копійки. Плече 5 лише в контртрендової родини, бо там воно частина правил
-- (від нього рахується ціна ліквідації).
--
-- Funding Carry у розділ не входить: його позиція — спот плюс шорт контракту на той самий обсяг,
-- а ф'ючерсний рахунок повторив би лише шортову ногу, тобто голий шорт замість нейтральної позиції.
--
-- КЛЮЧІ РАХУНКУ тільки через `wrangler secret put`: BYBIT_API_KEY, BYBIT_API_SECRET,
-- BINANCE_API_KEY, BINANCE_API_SECRET. Ключ має бути без права виведення коштів. У базу, в
-- налаштування, у відповіді API й у журнал ключі не потрапляють ніколи.
--
-- ЗАСТЕРЕЖЕННЯ ПРО BINANCE: публічний Binance відповідає рушію в ЄС HTTP 451, а приватні запити
-- йдуть з того самого Durable Object у юрисдикції `eu`. Тому вибір біржі в налаштуваннях є, але
-- робочою очікувано лишається Bybit; відмову 451 видно в журналі бота на сторінці «Трейдінг».
--
-- ЗАСТЕРЕЖЕННЯ ПРО РЕЗУЛЬТАТ: жоден бот проєкту не має підтвердженої переваги. За перший місяць
-- форвард-тесту чотири R-боти дали −37.33R на 365 угодах, і саме тому п'ять із них вимкнено
-- міграцією 0031. Увімкнення реальної торгівлі не робить стратегію прибутковою — воно лише робить
-- збиток справжнім. Починати варто з одного бота, найменшого капіталу й стану paused.

-- Журнал дій на біржі: по рядку на кожну відправлену дію. Потрібен, щоб на сторінці «Трейдінг»
-- було видно, що саме пішло на рахунок і чим відповіла біржа.
CREATE TABLE live_orders (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  bot TEXT NOT NULL,
  ts TEXT NOT NULL,                      -- UTC
  exchange TEXT NOT NULL CHECK (exchange IN ('bybit', 'binance')),
  action TEXT NOT NULL CHECK (action IN ('place', 'cancel', 'protect', 'resize', 'close', 'skip')),
  symbol TEXT NOT NULL,
  side TEXT CHECK (side IN ('long', 'short')),
  kind TEXT CHECK (kind IN ('limit', 'stop', 'market')),
  client_id TEXT,                        -- '<бот>-<ключ наміру>'; за ним ордер упізнається на біржі
  qty REAL,
  price REAL,
  stop REAL,
  target REAL,
  status TEXT NOT NULL CHECK (status IN ('sent', 'error', 'skipped')),
  note TEXT                              -- причина пропуску або текст відмови біржі
);
CREATE INDEX live_orders_bot_id ON live_orders (bot, id DESC);

-- Підсумок кроку `live:<бот>` іде в `runs` (kind = 'live', detail.bot = <бот>), як у паперових
-- ботів. Індекс по виразу — щоб сторінка не читала весь журнал: див. міграцію 0037, де такий самий
-- запит без індексу коштував 5 096 рядків на один виклик.
CREATE INDEX runs_live_id ON runs (json_extract(detail, '$.bot'), id DESC) WHERE kind = 'live';

INSERT INTO settings (key, value) VALUES
  ('live_enabled', '"off"'),
  ('live_tube_status', '"off"'),
  ('live_tube_exchange', '"bybit"'),
  ('live_tube_leverage', '1'),
  ('live_tube_margin', '"isolated"'),
  ('live_tube_capital_usd', '100'),
  ('live_tube_risk_pct', '0.5'),
  ('live_tube_max_order_usd', '50'),
  ('live_tube_entry_grace_min', '5'),
  ('live_brk_status', '"off"'),
  ('live_brk_exchange', '"bybit"'),
  ('live_brk_leverage', '1'),
  ('live_brk_margin', '"isolated"'),
  ('live_brk_capital_usd', '100'),
  ('live_brk_risk_pct', '0.5'),
  ('live_brk_max_order_usd', '50'),
  ('live_brk_entry_grace_min', '5'),
  ('live_chn_status', '"off"'),
  ('live_chn_exchange', '"bybit"'),
  ('live_chn_leverage', '1'),
  ('live_chn_margin', '"isolated"'),
  ('live_chn_capital_usd', '100'),
  ('live_chn_risk_pct', '0.5'),
  ('live_chn_max_order_usd', '50'),
  ('live_chn_entry_grace_min', '60'),
  ('live_cm5_status', '"off"'),
  ('live_cm5_exchange', '"bybit"'),
  ('live_cm5_leverage', '1'),
  ('live_cm5_margin', '"isolated"'),
  ('live_cm5_capital_usd', '100'),
  ('live_cm5_risk_pct', '0.5'),
  ('live_cm5_max_order_usd', '50'),
  ('live_cm5_entry_grace_min', '60'),
  ('live_cm10_status', '"off"'),
  ('live_cm10_exchange', '"bybit"'),
  ('live_cm10_leverage', '1'),
  ('live_cm10_margin', '"isolated"'),
  ('live_cm10_capital_usd', '100'),
  ('live_cm10_risk_pct', '0.5'),
  ('live_cm10_max_order_usd', '50'),
  ('live_cm10_entry_grace_min', '60'),
  ('live_trb_status', '"off"'),
  ('live_trb_exchange', '"bybit"'),
  ('live_trb_leverage', '1'),
  ('live_trb_margin', '"isolated"'),
  ('live_trb_capital_usd', '100'),
  ('live_trb_risk_pct', '0.5'),
  ('live_trb_max_order_usd', '50'),
  ('live_trb_entry_grace_min', '5'),
  ('live_vp_status', '"off"'),
  ('live_vp_exchange', '"bybit"'),
  ('live_vp_leverage', '1'),
  ('live_vp_margin', '"isolated"'),
  ('live_vp_capital_usd', '100'),
  ('live_vp_risk_pct', '0.5'),
  ('live_vp_max_order_usd', '50'),
  ('live_vp_entry_grace_min', '5'),
  ('live_ctr_status', '"off"'),
  ('live_ctr_exchange', '"bybit"'),
  ('live_ctr_leverage', '5'),
  ('live_ctr_margin', '"isolated"'),
  ('live_ctr_capital_usd', '100'),
  ('live_ctr_risk_pct', '0.5'),
  ('live_ctr_max_order_usd', '50'),
  ('live_ctr_entry_grace_min', '5'),
  ('live_ctb_status', '"off"'),
  ('live_ctb_exchange', '"bybit"'),
  ('live_ctb_leverage', '5'),
  ('live_ctb_margin', '"isolated"'),
  ('live_ctb_capital_usd', '100'),
  ('live_ctb_risk_pct', '0.5'),
  ('live_ctb_max_order_usd', '50'),
  ('live_ctb_entry_grace_min', '5'),
  ('live_cts_status', '"off"'),
  ('live_cts_exchange', '"bybit"'),
  ('live_cts_leverage', '5'),
  ('live_cts_margin', '"isolated"'),
  ('live_cts_capital_usd', '100'),
  ('live_cts_risk_pct', '0.5'),
  ('live_cts_max_order_usd', '50'),
  ('live_cts_entry_grace_min', '5'),
  ('live_csr_status', '"off"'),
  ('live_csr_exchange', '"bybit"'),
  ('live_csr_leverage', '5'),
  ('live_csr_margin', '"isolated"'),
  ('live_csr_capital_usd', '100'),
  ('live_csr_risk_pct', '0.5'),
  ('live_csr_max_order_usd', '50'),
  ('live_csr_entry_grace_min', '5'),
  ('live_ctd_status', '"off"'),
  ('live_ctd_exchange', '"bybit"'),
  ('live_ctd_leverage', '5'),
  ('live_ctd_margin', '"isolated"'),
  ('live_ctd_capital_usd', '100'),
  ('live_ctd_risk_pct', '0.5'),
  ('live_ctd_max_order_usd', '50'),
  ('live_ctd_entry_grace_min', '5'),
  ('live_cdr_status', '"off"'),
  ('live_cdr_exchange', '"bybit"'),
  ('live_cdr_leverage', '5'),
  ('live_cdr_margin', '"isolated"'),
  ('live_cdr_capital_usd', '100'),
  ('live_cdr_risk_pct', '0.5'),
  ('live_cdr_max_order_usd', '50'),
  ('live_cdr_entry_grace_min', '5'),
  ('live_cte_status', '"off"'),
  ('live_cte_exchange', '"bybit"'),
  ('live_cte_leverage', '5'),
  ('live_cte_margin', '"isolated"'),
  ('live_cte_capital_usd', '100'),
  ('live_cte_risk_pct', '0.5'),
  ('live_cte_max_order_usd', '50'),
  ('live_cte_entry_grace_min', '5'),
  ('live_evt_status', '"off"'),
  ('live_evt_exchange', '"bybit"'),
  ('live_evt_leverage', '1'),
  ('live_evt_margin', '"isolated"'),
  ('live_evt_capital_usd', '100'),
  ('live_evt_risk_pct', '0.5'),
  ('live_evt_max_order_usd', '50'),
  ('live_evt_entry_grace_min', '5'),
  ('live_spk_status', '"off"'),
  ('live_spk_exchange', '"bybit"'),
  ('live_spk_leverage', '1'),
  ('live_spk_margin', '"isolated"'),
  ('live_spk_capital_usd', '100'),
  ('live_spk_risk_pct', '0.5'),
  ('live_spk_max_order_usd', '50'),
  ('live_spk_entry_grace_min', '5')
ON CONFLICT (key) DO NOTHING;
