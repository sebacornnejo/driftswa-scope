-- Tiempos en milisegundos UTC. brief es JSON y queda vacío en los pedidos cerrados.
CREATE TABLE IF NOT EXISTS jobs (
  id       TEXT PRIMARY KEY,
  name     TEXT NOT NULL,
  owner    TEXT NOT NULL,
  state    TEXT NOT NULL,
  progress INTEGER NOT NULL DEFAULT 0,
  fail     TEXT,
  tries    INTEGER NOT NULL DEFAULT 0,
  created  INTEGER NOT NULL,
  updated  INTEGER NOT NULL,
  done     INTEGER,
  expires  INTEGER NOT NULL,
  spec     TEXT,
  brief    TEXT,
  salt     TEXT,
  key      TEXT,
  visitor  TEXT,
  -- bytes de cada parte ya guardada en KV
  summary  INTEGER,
  tracks   INTEGER,
  fields   INTEGER
);
CREATE UNIQUE INDEX IF NOT EXISTS jobs_owner ON jobs (owner);
CREATE INDEX IF NOT EXISTS jobs_queue ON jobs (state, created);
CREATE INDEX IF NOT EXISTS jobs_state ON jobs (state, expires);
CREATE INDEX IF NOT EXISTS jobs_expires ON jobs (expires);
CREATE INDEX IF NOT EXISTS jobs_created ON jobs (created);
CREATE INDEX IF NOT EXISTS jobs_visitor ON jobs (visitor, state) WHERE visitor IS NOT NULL;

-- pedidos aceptados por día UTC: borrar un pedido no devuelve cupo
CREATE TABLE IF NOT EXISTS daily (
  day TEXT PRIMARY KEY,
  n   INTEGER NOT NULL
);

-- cupo diario por visitante; la huella cambia cada día y no se enlaza con los pedidos
CREATE TABLE IF NOT EXISTS visits (
  day     TEXT NOT NULL,
  visitor TEXT NOT NULL,
  n       INTEGER NOT NULL,
  PRIMARY KEY (day, visitor)
);

CREATE TABLE IF NOT EXISTS meta (
  k TEXT PRIMARY KEY,
  v TEXT NOT NULL
);

-- Descargas autorizadas. mail es la huella que calcula el navegador: aquí nunca llega un correo.
CREATE TABLE IF NOT EXISTS asks (
  id      TEXT PRIMARY KEY,
  mail    TEXT NOT NULL,
  job     TEXT,
  created INTEGER NOT NULL
);

-- enlaces enviados (solo la huella del código) y cuántos equipos pueden habilitar todavía
CREATE TABLE IF NOT EXISTS links (
  hash    TEXT PRIMARY KEY,
  who     TEXT NOT NULL,
  uses    INTEGER NOT NULL,
  expires INTEGER NOT NULL
);

-- equipos habilitados; who es un seudónimo que solo el servidor de cálculo puede asociar a una persona
CREATE TABLE IF NOT EXISTS devices (
  hash TEXT PRIMARY KEY,
  who  TEXT NOT NULL,
  seen INTEGER NOT NULL
);
