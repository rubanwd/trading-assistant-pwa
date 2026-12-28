import { useEffect, useState } from "react";
import { AI_BACKTEST, aiBotInfo, type AiBotId } from "../shared/aiBots";
import { Fold } from "./botParts";
import { PickCard, type PickResponse } from "./Pick";
import { PickHistory } from "./PickHistory";
import { api, c, card, dim, h2, label, p, secondary, signed, tone, useDesk } from "./ui";
import { Pill, Skeleton, Stat } from "./viz";

/**
 * Сторінка бота родини «AI Analyst», крім самого AI Analyst: у нього окремий екран (огляд ринку),
 * бо він єдиний працює в обох режимах і показує пульс усієї системи.
 *
 * Тут усе про один набір правил: чим він відрізняється, що показав бектест, остання ідея й історія.
 * Бот нічого не виставляє навіть на папері — це пропозиція, угоду відкриває користувач.
 */
export function AiBotView({ id, onBack }: { id: Exclude<AiBotId, "ai">; onBack: () => void }) {
  const desk = useDesk();
  const info = aiBotInfo(id);
  const bt = AI_BACKTEST[id];
  const [data, setData] = useState<PickResponse | null>(null);
  const [history, setHistory] = useState(false);
  useEffect(() => {
    setData(null);
    api<PickResponse>(`/api/pick?bot=${id}`).then(setData, () => setData(null));
  }, [id, desk]);
  const cfg = data?.config ?? null;

  if (history) {
    return <PickHistory bot={id} botName={info.name} onBack={() => setHistory(false)} />;
  }
  return (
    <>
      <button type="button" style={{ ...secondary, alignSelf: "flex-start" }} onClick={onBack}>
        ← Усі боти
      </button>

      <section style={{ ...card, borderColor: `${c.violet}55` }} className="rise">
        <div style={{ display: "flex", alignItems: "center", gap: 8, flexWrap: "wrap" }}>
          <span style={{ fontSize: 24, fontWeight: 800 }}>{info.name}</span>
          <Pill color={c.blue}>рішення за тобою</Pill>
          <Pill color={data?.enabled === false ? c.faint : c.up} style={{ marginLeft: "auto" }}>
            {data?.enabled === false ? "вимкнено" : "працює"}
          </Pill>
        </div>
        <Fold brief={info.summary}>
          <p style={{ ...p, fontSize: 13 }}>{info.edge}</p>
        </Fold>
        {cfg && (
          <div style={{ display: "grid", gridTemplateColumns: "repeat(3, minmax(0, 1fr))", gap: 10 }}>
            <Stat label="Фільтр імпульсу" value={cfg.minRsi1h ? `RSI 1h ≥ ${cfg.minRsi1h}` : "вимкнено"} sub="у бік угоди" />
            <Stat label="Стоп і ціль" value={`${cfg.stopAtr} ATR → ${cfg.targetR}R`} sub={`ATR ${cfg.stopTf}`} />
            <Stat label="Горизонт" value={`${cfg.horizonHours} год`} sub="далі закриває час" />
          </div>
        )}
      </section>

      <section style={card}>
        <h2 style={h2}>Що показав бектест</h2>
        <p style={{ ...dim, fontSize: 12 }}>
          2023-11 — 2026-11, 15 монет стартового списку, крок скану 30 хв, після комісій. Модель у бектесті участі не брала: це результат самих правил коду.
        </p>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(3, minmax(0, 1fr))", gap: 10 }}>
          <Stat label="На ідею" value={`${signed(bt.avgR, 3)}R`} color={tone(bt.avgR)} sub={`ДІ ${signed(bt.ci[0], 3)}…${signed(bt.ci[1], 3)}`} />
          <Stat label="Ідей на добу" value={String(bt.perDay)} sub={`разом ${bt.totalR}R`} />
          <Stat label="Просадка" value={`${bt.drawdownR}R`} sub={`ціль беруть ${Math.round(bt.targetRate * 100)}%`} />
        </div>
        <div style={{ display: "grid", gridTemplateColumns: "repeat(2, minmax(0, 1fr))", gap: 10 }}>
          <Stat label="Навчання до 2025-07" value={`${signed(bt.trainR, 3)}R`} color={tone(bt.trainR)} sub="на ідею" />
          <Stat label="Тест після 2025-07" value={`${signed(bt.testR, 3)}R`} color={tone(bt.testR)} sub="на ідею" />
        </div>
        <p style={{ ...p, fontSize: 12, color: c.orange }}>
          Головне застереження: за останні 12 місяців окремо середнє {signed(bt.lastYearR, 3)}R, а довірчий інтервал {signed(bt.lastYearCi[0], 3)}…
          {signed(bt.lastYearCi[1], 3)} накриває нуль. Перевага виміряна на трьох роках, на свіжому ринку її ще не видно — чекати варто ближче до нуля.
        </p>
        <p style={{ ...dim, fontSize: 12 }}>{bt.note}</p>
      </section>

      {data === null ? <section style={card}><Skeleton height={140} /></section> : <PickCard bot={id} onOpenHistory={() => setHistory(true)} />}

      <section style={card}>
        <span style={label}>Чим він відрізняється від решти родини</span>
        <p style={{ ...p, fontSize: 13 }}>
          База спільна: той самий скан, той самий бал технічного аналізу й той самий облік за свічками 1h. Різні — геометрія угоди (поріг імпульсу, ширина
          стопа, відстань цілі, горизонт) і питання, яке ставлять моделі. Усі четверо йдуть поруч на тому самому живому ринку, тож через місяць-другий буде
          видно, яка з конфігурацій чогось варта.
        </p>
        <p style={{ ...dim, fontSize: 12 }}>
          Застереження до порівняння: у бектесті всі троє програють в ті самі місяці. Це не три незалежні ставки, а одна ідея з різною гучністю.
        </p>
      </section>
    </>
  );
}
