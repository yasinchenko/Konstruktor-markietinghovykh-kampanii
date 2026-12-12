// Loaded ONLY by the isolated assistant HTTP test process. No app-side test
// endpoint, provider override or production fallback is introduced.
if (process.env.OPENAI_API_KEY !== "synthetic-http-key") throw new Error("Mock requires isolated synthetic credentials");
const original = globalThis.fetch;
let calls = 0;
globalThis.fetch = async (url, init) => {
  if (!String(url).startsWith("https://api.openai.com/v1/responses")) return original(url, init);
  const body = JSON.parse(init.body);
  const ctx = JSON.parse(body.input[0].content);
  if (body.text?.format?.name === "organization_research") {
    return new Response(JSON.stringify({
      id: "resp_research_synthetic", object: "response", status: "completed", model: body.model, created_at: 1,
      output: [{ type: "message", id: "msg_research", role: "assistant", status: "completed",
        content: [{ type: "output_text", text: JSON.stringify({ status: "ambiguous", website: null, facts: [] }), annotations: [] }] }],
    }), { status: 200, headers: { "content-type": "application/json" } });
  }
  calls++;
  if (/"(?:external_id|participant|campaign_id|owner_id|guest_hash|request_id)"\s*:/.test(JSON.stringify(ctx))) throw new Error("Forbidden model context");
  if (!ctx.operation) {
    const fields = { subject: "", preheader: "", headline: "", body: "Текст", cta_label: "", cta_url: "", accent: "#24565A" };
    const answer = ctx.plans ? { findings: [] } : { plans: Array.from({ length: ctx.number_of_new_plans }, (_, i) => ({
      concept: `Концепция ${i + 1}`, appeal: ["Забота", "Интерес", "Выгода"][i % 3], rationale: "Вернуть покупателей",
      offer: ctx.brief.offer || "Скидка 10%", terms: ctx.brief.terms || "Предложенные условия",
      channels: ["email", "sms"], email: { ...fields, subject: `Письмо ${i + 1}`,
        body: (ctx.brief.organization_name === "FORCE_PLATFORM_BRAND" ? "В CampoView действует акция. " : "") +
          `${ctx.brief.offer}. Предлагаем снова выбрать подходящие товары и познакомиться с предложением магазина.\n\n` +
          "Выберите интересующие вас позиции с учётом условий акции и подготовьте заказ, проверив его состав.\n\n" +
          `Для участия воспользуйтесь предложением при оформлении заказа. ${ctx.brief.terms}` },
      sms: { ...fields, body: ctx.brief.offer || "Скидка 10%" },
      audience: [{ key: "all", name: "Вся аудитория", criteria: "Все подходящие клиенты" },
        { key: `variant_${i + 1}`, name: `Сегмент ${i + 1}`, criteria: `Рекомендация ${i + 1}` }],
      cascade: [{ id: "start", channel: "email", delay_hours: 0, condition: "Запуск", external_event: "" }],
      mechanics: { direct: { kind: "common", common_value: `OFFER${i + 1}`, prefix: "", suffix_len: 8 }, wheel: null },
      assumptions: [], questions: [],
    })) };
    return new Response(JSON.stringify({
      id: `resp_full_synthetic_${calls}`, object: "response", status: "completed", model: body.model, created_at: 1,
      usage: { input_tokens: 3, output_tokens: 5, total_tokens: 8 },
      output: [{ type: "message", id: "msg_synthetic", role: "assistant", status: "completed", content: [{ type: "output_text", text: JSON.stringify(answer), annotations: [] }] }],
    }), { status: 200, headers: { "content-type": "application/json" } });
  }
  if (/"id"\s*:/.test(JSON.stringify(ctx))) throw new Error("Forbidden legacy context");
  if (ctx.material?.body === "FORCE_MODEL_QUOTA") return new Response(JSON.stringify({ error: { message: "DO-NOT-EXPOSE-PROVIDER-DETAIL", code: "insufficient_quota" } }), { status: 429, headers: { "content-type": "application/json" } });
  const p = { summary: `Синтетический ответ ${calls}`, brief: null, material: null, findings: [] };
  if (ctx.operation === "brief") p.brief = { goal: "Уточнённая цель", offer: ctx.brief.offer, terms: ctx.brief.terms };
  else if (ctx.operation !== "check") p.material = {
    subject: ctx.channel === "email" ? "Предложение магазина" : "", preheader: "", headline: "", body: ctx.brief.organization_name === "FORCE_PLATFORM_BRAND" ?
      "В CampoView действует акция" : ctx.channel === "email"
        ? `${ctx.brief.offer}. Предлагаем снова выбрать подходящие товары и познакомиться с предложением магазина.\n\nВыберите интересующие вас позиции с учётом условий акции и подготовьте заказ, проверив его состав.\n\nДля участия воспользуйтесь предложением при оформлении заказа. ${ctx.brief.terms}`
        : [ctx.brief.offer, ctx.brief.terms].filter(Boolean).join("\n"),
    cta_label: "", cta_url: "", accent: "#24565A",
  };
  return new Response(JSON.stringify({
    id: "resp_synthetic", object: "response", status: "completed", model: body.model, created_at: 1,
    output: [{ type: "message", id: "msg_synthetic", role: "assistant", status: "completed", content: [{ type: "output_text", text: JSON.stringify(p), annotations: [] }] }],
  }), { status: 200, headers: { "content-type": "application/json" } });
};
