-- Шостий бот Volume Profile (bot = 'vp'): горизонтальний профіль обсягу за останні 10 діб свічок 1h.
-- Код рахує POC (смуга з найбільшим обсягом) і зону вартості (70% обсягу, межі VAH і VAL), далі щогодини
-- ставить ордери на краях зони: у режимі fade лімітки (лонг на VAL, шорт на VAH) з тейком на POC,
-- у режимі break стоп-ордери за краями з тейком у R. Ордери в bot_orders, як у ботів «труби»: near завжди NULL,
-- body містить рівні профілю й висоти смуг для графіка. Облік у R після комісій, як в інших ботів з ордерами.
INSERT INTO settings (key, value) VALUES
  ('vp_enabled', '"on"'),
  ('vp_top_n', '20'),
  ('vp_pick_n', '3'),
  ('vp_profile_hours', '240'),
  ('vp_bins', '50'),
  ('vp_value_area_pct', '70'),
  ('vp_entry_mode', '"break"'),
  ('vp_stop_atr', '2'),
  ('vp_target_r', '3'),
  ('vp_min_target_r', '0.5'),
  ('vp_min_stop_pct', '0.5'),
  ('vp_max_edge_atr', '1.5'),
  ('vp_balance_max', '0'),
  ('vp_max_hold_hours', '24'),
  ('vp_max_positions', '6'),
  ('vp_trend_only', '"off"'),
  ('vp_skip_neutral', '"off"')
ON CONFLICT (key) DO NOTHING;
