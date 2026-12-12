"use client";
import { emotionLabel, getCampaignIdea, type Emotion } from "@/lib/campaign-idea";

type Flags = { use_email: boolean; use_sms: boolean; use_promo: boolean; use_game: boolean };
type Props = Flags & {
  emotion: Emotion | null; goal: string; offer: string; terms: string; ends_at: string;
  onToggle: (k: keyof Flags) => void;
};

export function ModulePicker(p: Props) {
  const idea = p.emotion ? getCampaignIdea({ emotion: p.emotion, goal: p.goal, offer: p.offer, terms: p.terms, ends_at: p.ends_at }) : null;
  return (
    <div>
      <p className="mod-intro" data-testid="text-modules-intro">Выберите каналы и дополнительные элементы кампании.</p>
      {p.emotion && idea && (
        <aside className="idea" aria-label="Рекомендация" data-testid="card-campaign-idea">
          <div className="eyebrow">Подсказка по правилам · без генерации</div>
          <h3>Идея кампании · {emotionLabel(p.emotion)}</h3>
          <p data-testid="text-idea">{idea.text}</p>
          {idea.modules.length > 0 && (
            <div className="idea-mods"><span>Подойдут:</span>
              {idea.modules.map((m) => <span key={m} className="tag tag-mute" data-testid="tag-idea-module">{m}</span>)}
            </div>
          )}
        </aside>
      )}
      <h3 className="mod-group">Каналы коммуникации</h3>
      <div className="modules">
        <Module on={p.use_email} onToggle={() => p.onToggle("use_email")} id="email" title="Email-рассылка" text="Письмо с предложением, подробностями или напоминанием." />
        <Module on={p.use_sms} onToggle={() => p.onToggle("use_sms")} id="sms" title="SMS" text="Короткое сообщение с предложением или напоминанием." />
      </div>
      <h3 className="mod-group">Дополнительные элементы</h3>
      <div className="modules">
        <Module on={p.use_promo} onToggle={() => p.onToggle("use_promo")} id="promo" title="Промокоды" text="Подключите, если нужно создать коды. Готовый код можно добавить в сообщение." />
        <Module on={p.use_game} onToggle={() => p.onToggle("use_game")} id="game" title="Игровая механика" badge="Колесо призов"
          text="Настройте секторы, вероятности и призовые коды на шаге «Механики». Рабочие ссылки появятся только после выпуска." />
      </div>
    </div>
  );
}

function Module({ on, onToggle, id, title, text, badge }: { on: boolean; onToggle: () => void; id: string; title: string; text: string; badge?: string }) {
  return (
    <button type="button" role="switch" className="module" aria-checked={on} onClick={onToggle} data-testid={"toggle-module-" + id}>
      <span className="check" aria-hidden>{on && <svg width="12" height="12" viewBox="0 0 12 12"><path d="M2 6.5 5 9l5-6" stroke="currentColor" strokeWidth="2" fill="none" /></svg>}</span>
      <h4>{title}{badge && <span className="tag tag-guest mod-badge" data-testid={"badge-module-" + id}>{badge}</span>}</h4>
      <p>{text}</p>
      <span className="mod-state" aria-hidden>{on ? "Включено" : "Выключено"}</span>
    </button>
  );
}
