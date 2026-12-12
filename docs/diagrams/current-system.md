# Текущие технические схемы CampoView

28.11.2026. Схемы относятся к реализации; авторские изображения в DOCX не заменены.

## 1. Архитектура

```mermaid
flowchart LR
  U[Автор / гость] --> W[Next.js + React]
  P[Участник по секретной ссылке] --> W
  W --> A[NestJS API /api/v1]
  A --> D[(PostgreSQL + Prisma)]
  A --> O[OpenAI: свой серверный ключ]
  A --> F[CSV / HTML / SMS / ZIP / JSON]
  C[Внешняя CRM] -->|ключ чтения одной кампании| A
  F --> C
  C --> T[Внешняя отправка и события]
```

## 2. Основные данные

```mermaid
erDiagram
  AUTHOR_ACCOUNT ||--o{ CAMPAIGN : owns
  CAMPAIGN ||--o{ CAMPAIGN_PROPOSAL : versions
  CAMPAIGN_PROPOSAL ||--o{ PROPOSAL_EVENT : approvals
  CAMPAIGN ||--o{ SEGMENT : groups
  SEGMENT ||--o{ PARTICIPANT : includes
  SEGMENT ||--o{ MATERIAL : email_sms
  ASSET ||--o{ MATERIAL : image
  CAMPAIGN ||--o{ ASSET : stores_bytes
  CAMPAIGN ||--o| WHEEL : configures
  WHEEL ||--o{ SECTOR : weights
  CAMPAIGN ||--o{ PROMO_RULE : direct_or_prize
  PARTICIPANT ||--o{ SPIN : attempts
  SECTOR ||--o{ SPIN : outcome
  PARTICIPANT ||--o{ PERSONAL_CODE : assigned
  SPIN ||--o| PERSONAL_CODE : prize_code
  CAMPAIGN ||--o{ API_KEY : read_scope
  CAMPAIGN_JOB ||--o{ AI_CALL : reserved_and_used
```

campaign_job/assistant_usage намеренно не зависят внешним ключом от срока
жизни гостевой кампании. Выбранная редакция ограничена той же кампанией.
Ключи, игровые токены и внешние ID не входят в контекст модели.

## 3. Полный ИИ-проект

```mermaid
flowchart TD
  B[Бриф + эмоция + сроки + явное уточнение] --> Q[Проверка прав / revision / request_id / резерв]
  Q --> G[Подготовка по JSON Schema]
  G --> V[Программные доменные проверки]
  V --> R[Отдельная модельная сверка с брифом]
  R --> S[Сохранить версию, замечания и снимок основы]
  S --> U[Пользователь проверяет предложения и вопросы]
  U -->|ручная правка / уточнение| S2[Новая версия и новая проверка]
  S2 --> U
  U --> OK[Явно согласовать редакцию]
  OK --> ALT[По запросу ещё 2–3 варианта]
  ALT --> V
  OK --> APPLY[Отдельно применить к черновику]
  APPLY --> RELEASE[Отдельно выпустить]
```

Платные вызовы не повторяются автоматически. Сбой проверки оставляет
подготовленное непроверенным. Дополнительные варианты не заменяют исходный.

## 4. Выпуск и попытка

```mermaid
sequenceDiagram
  actor A as Автор
  participant API as NestJS
  participant DB as PostgreSQL
  actor P as Участник
  A->>API: Выпуск + If-Match + request_id
  API->>DB: FOR UPDATE кампании, доменная проверка
  API->>DB: Снимок конфигурации, токены, прямые коды
  DB-->>API: COMMIT released
  P->>API: POST попытки + request_id
  API->>DB: FOR SHARE кампании, FOR UPDATE участника
  API->>DB: Сначала поиск прежней попытки
  alt Повтор
    DB-->>P: Сохранённый исход, даже после остановки
  else Новая разрешённая попытка
    API->>API: Статус, даты, лимит, криптографический выбор
    API->>DB: Попытка и призовой код одной транзакцией
    DB-->>P: COMMIT и серверный исход
  end
  A->>API: Экспорт
  API->>DB: Repeatable Read без новых назначений
  DB-->>A: Согласованный CSV/ZIP/JSON
```
