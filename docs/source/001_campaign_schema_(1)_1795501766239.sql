-- PostgreSQL 16+. Initial migration. Run once in an empty application schema.

BEGIN;

-- Учётная запись
CREATE TABLE author_account (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  identity text NOT NULL UNIQUE,
  password_hash text NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  CHECK (identity = lower(btrim(identity)) AND identity <> '')
);


-- Кампания
CREATE TABLE campaign (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  owner_id uuid REFERENCES author_account(id),
  guest_hash text UNIQUE,
  guest_until timestamptz,
  title text NOT NULL DEFAULT '',
  goal text NOT NULL DEFAULT '',
  offer text NOT NULL DEFAULT '',
  terms text NOT NULL DEFAULT '',
  starts_at timestamptz,
  ends_at timestamptz,
  status text NOT NULL DEFAULT 'draft',
  revision integer NOT NULL DEFAULT 1,
  step smallint NOT NULL DEFAULT 1,
  use_email boolean NOT NULL DEFAULT false,
  use_sms boolean NOT NULL DEFAULT false,
  use_promo boolean NOT NULL DEFAULT false,
  use_game boolean NOT NULL DEFAULT false,
  created_at timestamptz NOT NULL DEFAULT now(),
  updated_at timestamptz NOT NULL DEFAULT now(),
  released_at timestamptz,
  CHECK ((owner_id IS NULL AND guest_hash IS NOT NULL AND guest_until IS NOT NULL AND status='draft') OR (owner_id IS NOT NULL AND guest_hash IS NULL AND guest_until IS NULL)),
CHECK (status IN ('draft','released','stopped') AND ((status='draft')=(released_at IS NULL))),
CHECK (revision>0 AND step BETWEEN 1 AND 6),
CHECK (ends_at IS NULL OR starts_at IS NULL OR ends_at>starts_at)
);
CREATE INDEX campaign_owner_idx ON campaign(owner_id, updated_at DESC);

-- Сегмент
CREATE TABLE segment (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  campaign_id uuid NOT NULL REFERENCES campaign(id) ON DELETE CASCADE,
  key varchar(64) NOT NULL,
  name text NOT NULL,
  criteria text NOT NULL DEFAULT '',
  UNIQUE(campaign_id,id), UNIQUE(campaign_id,key), CHECK (key ~ '^[A-Za-z0-9_-]+$')
);


-- Участник
CREATE TABLE participant (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  campaign_id uuid NOT NULL REFERENCES campaign(id) ON DELETE CASCADE,
  segment_id uuid NOT NULL,
  external_id varchar(128) COLLATE "C" NOT NULL,
  origin text NOT NULL,
  game_token uuid UNIQUE,
  visits integer NOT NULL DEFAULT 0,
  UNIQUE(campaign_id,id), UNIQUE(campaign_id,external_id),
FOREIGN KEY(campaign_id,segment_id) REFERENCES segment(campaign_id,id),
CHECK (external_id <> '' AND external_id=btrim(external_id) AND origin IN ('csv','generated') AND visits>=0)
);
CREATE INDEX participant_segment_idx ON participant(campaign_id,segment_id);

-- Изображение
CREATE TABLE asset (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  campaign_id uuid NOT NULL REFERENCES campaign(id) ON DELETE CASCADE,
  filename text NOT NULL,
  mime text NOT NULL,
  data bytea NOT NULL,
  UNIQUE(campaign_id,id), CHECK (mime IN ('image/png','image/jpeg') AND octet_length(data) BETWEEN 1 AND 5242880)
);


-- Материал сегмента
CREATE TABLE material (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  campaign_id uuid NOT NULL REFERENCES campaign(id) ON DELETE CASCADE,
  segment_id uuid NOT NULL,
  channel text NOT NULL,
  subject text,
  preheader text,
  headline text,
  body text NOT NULL DEFAULT '',
  cta_label text,
  cta_url text,
  accent varchar(7) NOT NULL DEFAULT '#24565A',
  asset_id uuid,
  UNIQUE(campaign_id,segment_id,channel),
FOREIGN KEY(campaign_id,segment_id) REFERENCES segment(campaign_id,id),
FOREIGN KEY(campaign_id,asset_id) REFERENCES asset(campaign_id,id),
CHECK(channel IN ('email','sms') AND accent ~ '^#[0-9A-Fa-f]{6}$')
);


-- Колесо призов
CREATE TABLE wheel (
  campaign_id uuid PRIMARY KEY REFERENCES campaign(id) ON DELETE CASCADE,
  title text NOT NULL,
  description text NOT NULL DEFAULT '',
  max_attempts smallint NOT NULL DEFAULT 1,
  CHECK(max_attempts BETWEEN 1 AND 100)
);


-- Сектор колеса
CREATE TABLE sector (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  campaign_id uuid NOT NULL REFERENCES wheel(campaign_id) ON DELETE CASCADE,
  position smallint NOT NULL,
  label text NOT NULL,
  prize text,
  weight integer NOT NULL,
  color varchar(7) NOT NULL,
  UNIQUE(campaign_id,id), UNIQUE(campaign_id,position),
CHECK(position>0 AND weight BETWEEN 1 AND 10000 AND color ~ '^#[0-9A-Fa-f]{6}$')
);


-- Правило выдачи
CREATE TABLE promo_rule (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  campaign_id uuid NOT NULL REFERENCES campaign(id) ON DELETE CASCADE,
  sector_id uuid,
  kind text NOT NULL,
  common_value varchar(64),
  prefix varchar(12) NOT NULL DEFAULT '',
  suffix_len smallint NOT NULL DEFAULT 10,
  UNIQUE(campaign_id,id), UNIQUE(campaign_id,sector_id), UNIQUE(campaign_id,common_value),
FOREIGN KEY(campaign_id,sector_id) REFERENCES sector(campaign_id,id),
CHECK ((kind='common' AND common_value IS NOT NULL AND length(common_value)>0) OR (kind='individual' AND common_value IS NULL)),
CHECK(suffix_len BETWEEN 6 AND 32)
);
CREATE UNIQUE INDEX one_direct_rule ON promo_rule(campaign_id) WHERE sector_id IS NULL;

-- Игровая попытка
CREATE TABLE spin (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  campaign_id uuid NOT NULL REFERENCES campaign(id) ON DELETE CASCADE,
  participant_id uuid NOT NULL,
  sector_id uuid NOT NULL,
  number smallint NOT NULL,
  request_id uuid NOT NULL,
  created_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(campaign_id,participant_id,id), UNIQUE(participant_id,number), UNIQUE(participant_id,request_id),
FOREIGN KEY(campaign_id,participant_id) REFERENCES participant(campaign_id,id),
FOREIGN KEY(campaign_id,sector_id) REFERENCES sector(campaign_id,id), CHECK(number>0)
);


-- Индивидуальная выдача
CREATE TABLE personal_code (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  campaign_id uuid NOT NULL REFERENCES campaign(id) ON DELETE CASCADE,
  participant_id uuid NOT NULL,
  rule_id uuid NOT NULL,
  spin_id uuid UNIQUE,
  value varchar(64) NOT NULL,
  issued_at timestamptz NOT NULL DEFAULT now(),
  UNIQUE(campaign_id,value),
FOREIGN KEY(campaign_id,participant_id) REFERENCES participant(campaign_id,id),
FOREIGN KEY(campaign_id,rule_id) REFERENCES promo_rule(campaign_id,id),
FOREIGN KEY(campaign_id,participant_id,spin_id) REFERENCES spin(campaign_id,participant_id,id)
);
CREATE UNIQUE INDEX one_direct_code ON personal_code(participant_id) WHERE spin_id IS NULL;

-- Ключ интеграции
CREATE TABLE api_key (
  id uuid PRIMARY KEY DEFAULT gen_random_uuid(),
  campaign_id uuid NOT NULL REFERENCES campaign(id) ON DELETE CASCADE,
  label text NOT NULL,
  secret_hash text NOT NULL UNIQUE,
  created_at timestamptz NOT NULL DEFAULT now(),
  revoked_at timestamptz
);


COMMIT;
