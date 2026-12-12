/**
 * Local suggestions, not AI-generated promises. Nothing here changes modules.
 * Values and captions follow the supplied brief specification and wheel sketch.
 */
export const EMOTIONS = [
  { id: "gratitude", label: "Благодарность", quote: "Спасибо, что вовремя напомнили" },
  { id: "joy", label: "Радость", quote: "Это меня порадовало!" },
  { id: "surprise", label: "Удивление", quote: "Вот этого я не ожидал!" },
  { id: "care", label: "Ощущение заботы", quote: "Приятно, что обо мне подумали" },
  { id: "curiosity", label: "Любопытство", quote: "Интересно, что там дальше?" },
  { id: "calm", label: "Спокойствие", quote: "Теперь понятно, что делать" },
] as const;

export type Emotion = typeof EMOTIONS[number]["id"];

export function emotionLabel(emotion: Emotion | null | undefined): string {
  return EMOTIONS.find(item => item.id === emotion)?.label ?? "";
}

export type IdeaBrief = {
  emotion: Emotion | null;
  goal: string;
  offer: string;
  terms: string;
  ends_at?: string | null;
};
export type CampaignIdea = { text: string; modules: string[] };

/**
 * Event intent takes precedence over promo wording. A ready code never implies
 * enabling code generation. Mechanics are suggested only with an actual action.
 */
export function getCampaignIdea(brief: IdeaBrief): CampaignIdea | null {
  if (!brief.emotion) return null;
  const context = `${brief.goal} ${brief.offer} ${brief.terms}`.toLocaleLowerCase("ru");
  const event = /мероприяти|вебинар|встреч|семинар|конференц|приглаш|регистрац.*участ/.test(context);
  const code = /промо[\s-]?код|купон/.test(`${brief.offer} ${brief.terms}`.toLocaleLowerCase("ru"));
  const constrained = brief.terms.trim().length > 0;
  const deadline = Boolean(brief.ends_at) || /действует до|срок|до \d|окончан/.test(brief.terms.toLocaleLowerCase("ru"));
  const modules = ["Email"];
  let text: string;

  if (event) {
    switch (brief.emotion) {
      case "gratitude":
        text = "Напомните участнику время и место встречи из брифа. Добавьте ссылку на вход и действие «В календарь», если эти данные уже подготовлены.";
        break;
      case "joy":
        text = "Добавьте в приглашение короткую добрую шутку по теме встречи. Сохраните в письме важные детали участия из брифа.";
        break;
      case "surprise":
        text = "Начните приглашение с неожиданного вопроса по теме встречи. Предложите выбрать ответ и сразу покажите пояснение.";
        modules.push("Игровая механика · Планируется");
        break;
      case "care":
        text = "Помогите участнику подготовиться к встрече: выделите полезные детали и ограничения из брифа. Соберите их в короткое письмо, чтобы не пришлось искать информацию.";
        break;
      case "curiosity":
        text = "Предложите участнику ответить на вопрос по теме встречи и открыть разгадку. Свяжите пояснение с содержанием приглашения.";
        modules.push("Игровая механика · Планируется");
        break;
      case "calm":
        text = "Разложите участие во встрече по простым шагам. Укажите только известные из брифа условия и подготовленные данные для входа.";
        break;
    }
  } else if (code) {
    switch (brief.emotion) {
      case "gratitude":
        text = `Покажите готовый промокод прямо в письме и объясните, где его ввести.${deadline ? " Рядом укажите срок действия из брифа." : " Не обещайте скидку или срок, которых нет в брифе."}`;
        break;
      case "joy":
        text = "Сделайте акцент на приятной стороне предложения и покажите готовый промокод в письме. Опишите выгоду только в объёме, указанном в брифе.";
        break;
      case "surprise":
        text = "Представьте предложение с неожиданной, но достоверной стороны. Затем покажите готовый промокод и объясните его применение.";
        break;
      case "care":
        text = `Соберите в письме готовый промокод и понятную инструкцию по применению.${constrained ? " Выделите ограничения из условий, чтобы клиент заранее знал о них." : " Не добавляйте неподтверждённых обещаний."}`;
        break;
      case "curiosity":
        text = "Начните письмо с вопроса о пользе предложения, затем раскройте ответ и покажите готовый промокод. Не скрывайте существенные условия.";
        break;
      case "calm":
        text = "Покажите готовый промокод и по шагам объясните его применение. Укажите существенные условия из брифа, не добавляя новых ограничений.";
        break;
    }
  } else {
    switch (brief.emotion) {
      case "gratitude":
        text = "Подготовьте полезное напоминание, связанное с целью и предложением из брифа. Помогите клиенту выполнить следующий шаг без лишних поисков.";
        break;
      case "joy":
        text = "Подчеркните приятную сторону предложения из брифа и добавьте доброжелательную подачу. Завершите письмо одним понятным действием.";
        break;
      case "surprise":
        text = "Начните сообщение с неожиданного вопроса о предложении из брифа и сразу дайте пояснение. Используйте только подтверждённые сведения.";
        break;
      case "care":
        text = `Покажите, как предложение помогает клиенту в его ситуации.${constrained ? " Объясните важные условия из брифа простым языком." : " Добавьте понятный следующий шаг без дополнительных обещаний."}`;
        break;
      case "curiosity":
        text = "Заинтересуйте клиента вопросом, связанным с целью кампании, и раскройте ответ в сообщении. Предложение и существенные условия должны оставаться понятными.";
        break;
      case "calm":
        text = "Объясните предложение простыми шагами: что получает клиент и что ему нужно сделать. Опирайтесь на цель, оффер и условия из брифа.";
        break;
    }
  }
  return { text, modules };
}
