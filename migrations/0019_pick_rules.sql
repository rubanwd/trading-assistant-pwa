-- Версія правил ідеї скану в колонках: без цього історію не можна порізати на однорідні періоди
-- (за перші два тижні правила мінялись тричі, і підсумок «за весь час» змішував різні системи).
-- hit — чи пройшла ціна +1R до закриття ідеї: подія, що справді трапляється, на відміну від цілі 2R.
ALTER TABLE picks ADD COLUMN rules_version INTEGER NOT NULL DEFAULT 1;
ALTER TABLE picks ADD COLUMN pick_style TEXT;   -- swing | short; NULL у старих рядках (тоді swing)
ALTER TABLE picks ADD COLUMN min_rsi_1h REAL;   -- поріг фільтра імпульсу на момент ідеї; 0 — вимкнено, NULL у старих
ALTER TABLE picks ADD COLUMN hit INTEGER;       -- 1 | 0 після закриття з входом; NULL, поки відкрита, без входу або в старих рядках
