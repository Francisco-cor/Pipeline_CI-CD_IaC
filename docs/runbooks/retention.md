# Runbook — Retención y archivado de eventos

> Política por tabla, ejecución dry-run/apply, archivado NDJSON, programación y
> restauración. Decisión: [ADR-009](../adr/ADR-009-retention.md). Script:
> [`scripts/retention.js`](../../scripts/retention.js). Modelo:
> [`docs/data-model.md`](../data-model.md).

## 1. Política por tabla

| Clase              | Tabla           | Columna de edad | Variable / flag                                           | Default | Qué borra                              |
| ------------------ | --------------- | --------------- | --------------------------------------------------------- | ------- | -------------------------------------- |
| `audit_log`        | `audit_log`     | `occurred_at`   | `RETENTION_AUDIT_DAYS` / `--audit-days`                   | 90 d    | Toda fila más vieja que la ventana     |
| `outbox_published` | `outbox_events` | `published_at`  | `RETENTION_OUTBOX_DAYS` / `--outbox-days`                 | 7 d     | Publicadas y no muertas, más viejas    |
| `outbox_dead`      | `outbox_events` | `dead_at`       | `RETENTION_OUTBOX_DEAD_DAYS` / `--outbox-dead-days`       | 30 d    | Muertas (`dead_at`), más viejas        |
| `outbox_pending`   | `outbox_events` | `created_at`    | `RETENTION_OUTBOX_PENDING_DAYS` / `--outbox-pending-days` | 30 d    | **Solo con `--include-pending`**       |
| `inbox_events`     | `inbox_events`  | `received_at`   | `RETENTION_INBOX_DAYS` / `--inbox-days`                   | 30 d    | Deduplicación más vieja que la ventana |

- La ventana es una **edad mínima**: no se toca ninguna fila más nueva, aunque
  el job se ejecute muchas veces.
- Las clases de outbox no se solapan: una fila con `dead_at` pertenece a
  `outbox_dead` aunque también tuviera `published_at`; `outbox_published`
  excluye las muertas.
- `idempotency_keys` **no** forma parte de este job: `cleanupIdempotencyKeys()`
  ya corre por timer en `ordenes`/`stock`
  (`packages/shared/src/idempotency.js`).
- Los índices que sostienen estas consultas están en
  `migrations/sql/019_retention_indexes.sql`; `audit_log`, `outbox_dead` e
  `idempotency_keys` reutilizan los índices existentes (011, 015 y 014).

## 2. Dry-run y apply

`scripts/retention.js` es **dry-run por defecto**. Solo borra con `--apply`:

```bash
export DATABASE_URL=postgresql://...

make retention-dry-run          # node scripts/retention.js --dry-run
node scripts/retention.js --dry-run --json

make retention                  # node scripts/retention.js --apply
node scripts/retention.js --apply --archive-dir /var/lib/erp-retention
```

Opciones útiles:

```bash
# Ventanas distintas sin tocar .env
node scripts/retention.js --dry-run --audit-days 120 --outbox-days 14

# Borrar el backlog nunca publicado (ver riesgos antes)
node scripts/retention.js --apply --include-pending --outbox-pending-days 30

# Lotes pequeños y tope bajo para una primera pasada controlada
node scripts/retention.js --apply --batch 500 --max-batches 10

# Esquema temporal de test (SET search_path)
node scripts/retention.js --dry-run --schema test_retention_1234
```

El dry-run imprime candidatos por clase, `skippedPending`, si hay truncamiento y
la duración; `--json` devuelve `dryRun`, `deleted`, `archived`, `skippedPending`
y `duration` además de `cutoffs`, `candidates` (solo dry-run) y `batches`. No
imprime payloads ni credenciales: solo conteos, rutas de archivo y errores
redactados.

Códigos de salida: `0` si la ejecución termina (aunque no haya filas), `1` si
hay un error de conexión, una tabla/columna ausente, el lock ocupado o falla el
archivado.

## 3. Archivado antes de borrar

Sin `--archive-dir` las filas se borran **sin copia** y la operación es
irreversible. Con `--archive-dir`:

1. El directorio se crea antes de cualquier borrado (`0700` para uno nuevo).
2. Cada clase escribe su propio NDJSON (`<clase>-<UTC>-<pid>-<random>.ndjson`),
   una fila JSON por línea y sin `ctid`.
3. El archivo se crea/abre en modo `0600`, se hace `fsync` del lote y recién
   entonces se ejecuta el `DELETE` del mismo lote en la misma transacción.
4. Si el `mkdir`, el `write` o el `fsync` fallan, la transacción hace rollback y
   el proceso aborta; no se borra ese lote. Los lotes anteriores ya
   confirmados quedan archivados y borrados.

El NDJSON contiene las columnas de la tabla, incluidos payloads y datos de
auditoría. Tratalo como datos sensibles: volumen cifrado, permisos restringidos,
retención propia y copia fuera de la instancia. No es una prueba de
inmutabilidad (WORM); para evidencia regulatoria exportá a S3 Object Lock u otro
almacén inmutable.

El job escribe el archivo por lotes, así que un fallo a mitad de una pasada
puede dejar en el archivo filas que todavía están en la tabla (superconjunto).
Al restaurar, usá `ON CONFLICT DO NOTHING` o verificá duplicados.

## 4. Programación recomendada

La app **no** programa este job: no hay un timer en los servicios ni un task
programado en el Terraform actual. Las opciones soportadas son:

1. **EventBridge Scheduler → ECS `RunTask` (recomendado).** Crear un task
   dedicado con una imagen que incluya `scripts/retention.js`,
   `migrations/run.js` (el script reutiliza `getSslConfig`) y `pg`, y el mismo
   acceso a RDS que el resto de tareas (security group, secreto
   `DATABASE_URL`). Programar una vez al día en hora de baja carga (por ejemplo
   `cron(17 3 * * ? *)` UTC), con reintentos y alarma sobre task fallida. No
   existe todavía un módulo de Terraform para ese task: agregarlo es trabajo
   aparte de este runbook.
2. **Cron en un host operativo** con checkout del repo, Node 24 y acceso a la
   DB:
   ```cron
   17 3 * * * /opt/erp/bin/retention-wrapper.sh >> /var/log/erp-retention.log 2>&1
   ```
   El wrapper lee `DATABASE_URL` de SSM/Secrets Manager y ejecuta
   `node scripts/retention.js --apply --archive-dir /var/lib/erp-retention`.
   No pongas la URL con credenciales en el crontab.
3. **GitHub Actions programado** con `schedule:` y un runner con acceso a la
   DB. Solo si el runner puede alcanzar RDS de forma privada y el secreto está
   en un environment protegido.

Recomendaciones operativas:

- Una ejecución diaria alcanza para las ventanas por defecto. El
  `pg_try_advisory_lock(727727729)` impide que dos instancias corran a la vez;
  si el lock está ocupado, la segunda sale `1` sin tocar datos.
- Programá la tarea fuera de la ventana de backups/PITR y de picos de tráfico.
- `--max-batches` (1000 por clase) acota una pasada. Si el resumen trae
  `truncated: true`, volvé a ejecutar o subí el tope en una ventana
  controlada.
- Alarmá las task fallidas y revisá el resumen (`deleted`, `archived`,
  `duration`) al menos semanalmente.
- No agregues este job a `make verify`: muta datos.

## 5. Restauración desde NDJSON

Los archivos son NDJSON puro, sin encabezado. Cada línea es un objeto JSON con
las columnas de la tabla. Para `audit_log` (PK con secuencia):

```bash
psql "$DATABASE_URL" <<'SQL'
CREATE TEMP TABLE archive_rows (line JSONB);
\copy archive_rows (line) FROM '/var/lib/erp-retention/audit_log-<run>.ndjson'

INSERT INTO audit_log
SELECT *
FROM jsonb_populate_recordset(
  NULL::audit_log,
  (SELECT jsonb_agg(line) FROM archive_rows)
)
ON CONFLICT (id) DO NOTHING;

SELECT setval(
  pg_get_serial_sequence('audit_log', 'id'),
  GREATEST((SELECT COALESCE(MAX(id), 1) FROM audit_log), 1)
);
SQL
```

Para `outbox_events` / `inbox_events` la PK es `event_id` (UUID), sin secuencia:

```bash
psql "$DATABASE_URL" <<'SQL'
CREATE TEMP TABLE archive_rows (line JSONB);
\copy archive_rows (line) FROM '/var/lib/erp-retention/outbox_published-<run>.ndjson'

INSERT INTO outbox_events
SELECT *
FROM jsonb_populate_recordset(
  NULL::outbox_events,
  (SELECT jsonb_agg(line) FROM archive_rows)
)
ON CONFLICT (event_id) DO NOTHING;
SQL
```

Notas de restauración:

- Si el esquema cambió desde el archivo, usá una lista explícita de columnas en
  lugar de `SELECT *`.
- `published_at` se preserva: el relay no va a republicar una fila restaurada
  como publicada. Para reapublicar una fila muerta, limpiá `dead_at`,
  `locked_at`, `attempts` y `last_error` en una transacción revisada.
- Restaurar `inbox_events` solo recupera la memoria de deduplicación; no
  reprocesa eventos.
- Verificá los conteos esperados y los constraints (por ejemplo el total de una
  orden) después del INSERT; los triggers de la DB siguen activos.

## 6. Riesgos

- **Pending sin SQS.** Con `enable_sqs=false` (default de staging/prod) el
  outbox no tiene relay: las filas pending son la única copia del evento.
  `--include-pending` las borra; no lo uses sin confirmar que no hace falta
  replay ni que el evento está obsoleto, y archivá antes.
- **Borrado irreversible.** Sin `--archive-dir` no hay copia. PITR/snapshots
  recuperan la base completa, no una tabla, y su ventana puede ser más corta
  que la retención que querés deshacer.
- **Ventanas demasiado cortas.** `outbox_published=7d` e `inbox=30d` asumen que
  la ventana de redelivery de SQS es menor que la de inbox. Si subís la
  retención de SQS por encima de la de inbox, un mensaje viejo podría
  reprocesarse tras borrar la fila de deduplicación.
- **Auditoría/legal.** 90 días puede ser insuficiente para una obligación
  contractual o regulatoria. Ajustá `RETENTION_AUDIT_DAYS` y exportá a un
  almacén inmutable antes del borrado.
- **Reloj.** Los cutoffs se calculan en el host del job (salvo tests con
  `now`). Host y PostgreSQL deben estar sincronizados por NTP; un reloj
  adelantado borra filas más nuevas que la ventana nominal.
- **Bloqueo.** El advisory lock solo serializa ejecuciones del job, no las
  escrituras de la aplicación. Cada lote bloquea únicamente sus filas con
  `FOR UPDATE SKIP LOCKED`; el relay puede seguir publicando.
- **Espacio.** El `DELETE` libera espacio dentro de la tabla pero no lo devuelve
  al sistema de archivos; hace falta autovacuum o `VACUUM`.

## 7. Verificación de espacio y progreso

```sql
-- Tamaño total (tabla + índices) antes/después
SELECT relname, pg_size_pretty(pg_total_relation_size(relid)) AS total,
       pg_size_pretty(pg_relation_size(relid)) AS heap
FROM pg_catalog.pg_statio_user_tables
WHERE relname IN ('audit_log', 'outbox_events', 'inbox_events')
ORDER BY pg_total_relation_size(relid) DESC;

-- Filas vivas/muertas y último vacuum
SELECT relname, n_live_tup, n_dead_tup, last_autovacuum, last_vacuum
FROM pg_stat_user_tables
WHERE relname IN ('audit_log', 'outbox_events', 'inbox_events');

-- Índices de retención
SELECT indexname, pg_size_pretty(pg_relation_size(indexname::regclass)) AS size
FROM pg_indexes
WHERE schemaname = 'public'
  AND indexname IN ('idx_outbox_published_at', 'idx_outbox_pending_created_at',
                    'idx_inbox_received_at', 'idx_outbox_dead');
```

- Después de una pasada grande, `VACUUM (VERBOSE, ANALYZE) outbox_events;`
  (y las otras tablas) permite reutilizar espacio. No hace falta `VACUUM FULL`
  salvo que el bloat sea extremo y tengas la ventana para el lock exclusivo.
- En RDS, contrastá `FreeStorageSpace` y la alarma `rds-free-storage-low` de
  [`alert.md`](alert.md). Si el job queda truncado, el espacio no baja hasta
  completar las pasadas.
- El resumen JSON es la evidencia operativa: guardá el stdout de cada ejecución
  junto con el run ID de los archivos.

## Referencias

- [`scripts/retention.js`](../../scripts/retention.js) — implementación y flags.
- [`migrations/sql/019_retention_indexes.sql`](../../migrations/sql/019_retention_indexes.sql)
- [`docs/data-model.md`](../data-model.md) — tablas e índices.
- [`docs/security/rotation.md`](../security/rotation.md) §9 — auditoría inmutable.
- [`ADR-009`](../adr/ADR-009-retention.md) — decisión de retención/archivado.
