-- Counter Trend Real (cte) — на прохання користувача окремим ботом, а не зміною в наявному: той самий
-- Counter Trend, але його паперове виконання рахує те, що рахував би реальний рахунок. Три відмінності,
-- і жодна не міняє правил входу:
--
--   cte_min_turnover_m = 25 — монета з обігом менше 25 млн $ за добу лімітки не отримує. Це єдина зміна,
--     яка міняє набір угод, і взята вона не з бектесту (у його списку з 20 монет неліквідних немає), а з
--     перевірки першого живого місяця: 10 угод із 25 припали на монету, перп якої на Bybit ходив на 2–7%
--     осторонь Gate.io і MEXC. Паперовий результат на такій монеті реальним ордером не повторити.
--     Поріг — питання ліквідності, а не підбір: на бектесті 0, 10 і 25 млн дають одне й те саме
--     (−56, −55 і −49% річних), 50 і вище помітно гірше; узято найменш інвазивне значення, яке зрізає
--     хвіст списку (у топ-50 це монети на 4–20 млн $ за добу).
--   cte_slippage_pct = 0.05 — ринкові виходи (стоп, вихід за часом, ліквідація) коштують 0.05% ціни.
--     Бектест рахував проковзування завжди, рушій не рахував нічого, тож жива крива була кращою за
--     бектестову «безкоштовно». Лімітки (вхід, добір, тейк) проковзування не мають.
--   cte_fill_depth_pct = 0.05 — лімітка зараховується, лише коли ціна пройшла її на 0.05%, а не торкнулась.
--     На біржі ордер стоїть у черзі: дотик-з-розворотом частіше не наливається, а прохід наскрізь
--     наливається завжди. Для контртренду це зсув саме в бік переможців, бо вхід на самому екстремумі
--     відкату — це найкращі угоди. Вимога стосується й тейка: він теж лімітка.
--
-- Решта значень збігається з ctr до останнього, інакше порівняння двох кривих нічого не означає.
-- Колонки slip_pct додаються всій родині (стартово 0): у решти ботів slippagePct = 0, тож їхній облік
-- не міняється, а запит підсумку лишається спільним.
ALTER TABLE ctr_positions ADD COLUMN slip_pct REAL NOT NULL DEFAULT 0;
ALTER TABLE ctr_days ADD COLUMN slip_pct REAL NOT NULL DEFAULT 0;

INSERT INTO settings (key, value) VALUES
  ('cte_enabled', '"on"'),
  ('cte_top_n', '50'),
  ('cte_parts', '4'),
  ('cte_pick_n', '4'),
  ('cte_leverage', '5'),
  ('cte_take_pct', '10'),
  ('cte_stop_pct', '25'),
  ('cte_add_loss_pct', '20'),
  ('cte_add_after_hours', '1'),
  ('cte_add_take_pct', '1'),
  ('cte_max_adds', '1'),
  ('cte_max_hold_hours', '24'),
  ('cte_profile_hours', '240'),
  ('cte_bins', '50'),
  ('cte_min_entry_atr', '1'),
  ('cte_max_entry_atr', '4'),
  ('cte_trend_factor', '0.5'),
  ('cte_sides', '"long"'),
  ('cte_regime', '"off"'),
  ('cte_neutral', '"long"'),
  ('cte_hard_hold_hours', '0'),
  ('cte_min_turnover_m', '25'),
  ('cte_slippage_pct', '0.05'),
  ('cte_fill_depth_pct', '0.05'),
  ('ctr_min_turnover_m', '0'),
  ('ctr_slippage_pct', '0'),
  ('ctr_fill_depth_pct', '0'),
  ('ctb_min_turnover_m', '0'),
  ('ctb_slippage_pct', '0'),
  ('ctb_fill_depth_pct', '0'),
  ('cts_min_turnover_m', '0'),
  ('cts_slippage_pct', '0'),
  ('cts_fill_depth_pct', '0'),
  ('csr_min_turnover_m', '0'),
  ('csr_slippage_pct', '0'),
  ('csr_fill_depth_pct', '0'),
  ('ctd_min_turnover_m', '0'),
  ('ctd_slippage_pct', '0'),
  ('ctd_fill_depth_pct', '0'),
  ('cdr_min_turnover_m', '0'),
  ('cdr_slippage_pct', '0'),
  ('cdr_fill_depth_pct', '0')
ON CONFLICT (key) DO UPDATE SET value = excluded.value;
