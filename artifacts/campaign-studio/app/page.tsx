"use client";
import { useEffect, useState } from "react";
import Link from "next/link";
import { useRouter } from "next/navigation";
import { useQueries, useQueryClient } from "@tanstack/react-query";
import {
  getCampaign,
  getGetCampaignQueryKey,
  getListCampaignsQueryKey,
  useCreateCampaign,
  useListCampaigns,
  type Campaign,
} from "@workspace/api-client-react";
import { Topbar } from "@/components/topbar";
import { useAuth } from "@/components/auth";
import { STATUS_LABEL, STEPS, fmtDate, forgetRecent, problem, readRecent, rememberRecent } from "@/lib/util";

export default function Home() {
  const { session, sessionLoading, sessionError, retrySession } = useAuth();
  const router = useRouter();
  const qc = useQueryClient();
  const signedIn = !!session?.user;
  const create = useCreateCampaign({
    mutation: {
      onSuccess: (c) => {
        rememberRecent(c.id);
        qc.setQueryData(getGetCampaignQueryKey(c.id), c);
        void qc.invalidateQueries({ queryKey: getListCampaignsQueryKey() });
        router.push("/campaigns/" + c.id);
      },
    },
  });

  return (
    <main className="shell">
      <Topbar />
      <section className="hero">
        <div>
          <div className="eyebrow">Конструктор маркетинговых кампаний</div>
          <h1 className="display">Из идеи - в <em>запуск</em></h1>
          <p className="lede">Опишите цель, оффер и условия. Всё остальное сделает AI помощник</p>
          <div style={{ display: "flex", gap: 12, marginTop: 24, flexWrap: "wrap" }}>
            <button className="btn btn-signal" onClick={() => create.mutate()} disabled={create.isPending || sessionLoading} data-testid="button-create-campaign">
              {create.isPending ? "Создаём черновик…" : "Начать новую кампанию"}
            </button>
          </div>
          {create.isError && (
            <div className="notice notice-error" role="alert">
              <div><strong>Не удалось создать черновик</strong>{problem(create.error).message}
                <div className="actions"><button className="btn btn-sm" onClick={() => create.mutate()}>Повторить</button></div></div>
            </div>
          )}
        </div>
        <aside className="ticket" aria-label="Шаги конструктора">
          <div className="eyebrow">Маршрут кампании</div>
          <ol>
            {STEPS.map((s) => (
              <li key={s.n} className={s.ready ? "" : "off"}>
                {s.label}
                <span className={"tag " + (s.ready ? "tag-ok" : "tag-mute")}>{s.ready ? "доступно" : "позже"}</span>
              </li>
            ))}
          </ol>
          <div style={{ fontSize: 13, color: "hsl(var(--ink-soft))", lineHeight: 1.5 }}>
            Подготовьте кампанию с AI-помощником или вручную: бриф, аудитория, Email/SMS, промокоды и колесо. Согласуйте результат и выгрузите материалы для вашей CRM.
          </div>
        </aside>
      </section>

      {sessionError ? (
        <div className="notice notice-error" role="alert"><div><strong>Не удалось проверить сессию</strong>Список кампаний недоступен.
          <div className="actions"><button className="btn btn-sm" onClick={retrySession}>Повторить</button></div></div></div>
      ) : sessionLoading ? (
        <><div className="skel" /><div className="skel" /></>
      ) : signedIn ? (
        <OwnCampaigns onCreate={() => create.mutate()} creating={create.isPending} />
      ) : (
        <GuestDrafts />
      )}
      <div className="foot">CampoView · первая итерация</div>
    </main>
  );
}

function Row({ c }: { c: Campaign }) {
  const [copyState, setCopyState] = useState<"idle" | "copied" | "error">("idle");

  async function copyNumber() {
    try {
      await navigator.clipboard.writeText(String(c.campaign_number));
      setCopyState("copied");
    } catch {
      setCopyState("error");
    }
  }

  return (
    <div className="row campaign-row" data-testid={"row-campaign-" + c.id}>
      <span className="row-step">{String(c.step).padStart(2, "0")}</span>
      <div>
        <div className="campaign-number campaign-number-controls">
          <span data-testid={"number-campaign-" + c.id}>Кампания №{c.campaign_number}</span>
          <button type="button" className="btn btn-ghost btn-sm" onClick={() => void copyNumber()}
            aria-label={"Скопировать номер кампании " + c.campaign_number}
            data-testid={"copy-campaign-number-" + c.id}>
            {copyState === "copied" ? "Скопировано" : "Копировать номер"}
          </button>
          <span className="campaign-copy-status" role="status">
            {copyState === "copied" ? "Номер скопирован" : copyState === "error" ? "Не удалось скопировать. Выделите номер и скопируйте вручную." : ""}
          </span>
        </div>
        <Link href={"/campaigns/" + c.id} className="row-title campaign-row-link">{c.title.trim() || "Без названия"}</Link>
        <div className="row-sub">Шаг {c.step}: {STEPS[c.step - 1]?.label ?? "—"}{c.goal.trim() ? " · " + c.goal.trim().slice(0, 80) : ""}</div>
      </div>
      <span style={{ display: "flex", gap: 6 }}>
        {c.is_guest && <span className="tag tag-guest">гостевой</span>}
        <span className="tag tag-draft">{STATUS_LABEL[c.status]}</span>
      </span>
      <span className="row-date">{fmtDate(c.updated_at)}</span>
    </div>
  );
}

function OwnCampaigns({ onCreate, creating }: { onCreate: () => void; creating: boolean }) {
  const list = useListCampaigns();
  return (
    <section>
      <div className="list-head">
        <h2 className="section">Мои кампании</h2>
        {list.data && <span className="eyebrow">{list.data.length} всего</span>}
      </div>
      {list.isLoading ? (
        <><div className="skel" /><div className="skel" /><div className="skel" /></>
      ) : list.isError ? (
        <div className="notice notice-error" role="alert"><div><strong>Список не загрузился</strong>{problem(list.error).message}
          <div className="actions"><button className="btn btn-sm" onClick={() => list.refetch()}>Повторить</button></div></div></div>
      ) : !list.data?.length ? (
        <div className="empty">
          <h3>Здесь пока пусто</h3>
          <p>Ваши сохранённые кампании появятся в этом списке. Начните с брифа — это займёт несколько минут.</p>
          <button className="btn" onClick={onCreate} disabled={creating}>Создать первую кампанию</button>
        </div>
      ) : (
        <div>{list.data.map((c) => <Row key={c.id} c={c} />)}</div>
      )}
    </section>
  );
}

function GuestDrafts() {
  const [ids, setIds] = useState<string[] | null>(null);
  useEffect(() => setIds(readRecent()), []);
  const results = useQueries({
    queries: (ids ?? []).map((id) => ({
      queryKey: getGetCampaignQueryKey(id),
      queryFn: () => getCampaign(id),
    })),
  });
  useEffect(() => {
    results.forEach((r, i) => {
      const s = problem(r.error).status;
      if (r.isError && ids && (s === 404 || s === 403 || s === 410)) forgetRecent(ids[i]);
    });
  }, [results, ids]);

  const ok = results.map((r) => r.data).filter((c): c is Campaign => !!c);
  const loading = ids === null || results.some((r) => r.isLoading);
  const failed = results.filter((r) => r.isError && ![403, 404, 410].includes(problem(r.error).status));

  return (
    <section>
      <div className="list-head">
        <h2 className="section">Черновики на этом устройстве</h2>
        <span className="eyebrow">без аккаунта</span>
      </div>
      {loading ? (
        <><div className="skel" /><div className="skel" /></>
      ) : (
        <>
          {failed.length > 0 && (
            <div className="notice notice-error" role="alert"><div><strong>Часть черновиков не загрузилась</strong>
              <div className="actions"><button className="btn btn-sm" onClick={() => failed.forEach((r) => r.refetch())}>Повторить</button></div></div></div>
          )}
          {ok.length ? (
            <>
              <div className="notice notice-warn"><div><strong>Гостевые черновики временные</strong>Они хранятся ограниченное время. Откройте черновик и нажмите «Сохранить за собой», чтобы привязать его к аккаунту.</div></div>
              {ok.map((c) => <Row key={c.id} c={c} />)}
            </>
          ) : (
            <div className="empty">
              <h3>Черновиков пока нет</h3>
              <p>Начните кампанию выше — мы запомним её на этом устройстве. Войдите, чтобы увидеть кампании, сохранённые в аккаунте.</p>
            </div>
          )}
        </>
      )}
    </section>
  );
}
