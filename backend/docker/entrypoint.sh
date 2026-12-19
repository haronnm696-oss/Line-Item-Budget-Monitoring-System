#!/bin/sh
set -eu

PORT="${PORT:-80}"

# Render assigns a port at runtime; point Apache at it.
sed -ri "s/^Listen 80$/Listen ${PORT}/" /etc/apache2/ports.conf
sed -ri "s/<VirtualHost \*:80>/<VirtualHost *:${PORT}>/" /etc/apache2/sites-available/000-default.conf

# Aiven requires TLS. Resolve a usable CA certificate file:
#   1. Honor MYSQL_ATTR_SSL_CA if it already points at a valid PEM file.
#   2. Otherwise decode AIVEN_CA_CERT_BASE64 into /tmp/aiven-ca.pem (converting
#      DER to PEM if needed).
#   3. Otherwise fall back to the CA certificate bundled with the image.
# Never leave MYSQL_ATTR_SSL_CA pointing at a missing/empty file, which would
# make PDO fail with "no valid certs found cafile stream".
# Helper: return success if the given file looks like a PEM certificate.
is_pem_cert() {
    [ -s "$1" ] && grep -q "BEGIN CERTIFICATE" "$1" 2>/dev/null
}

CA_FILE=""
# 1. Honor an explicit MYSQL_ATTR_SSL_CA if it points at a valid PEM file.
if [ -n "${MYSQL_ATTR_SSL_CA:-}" ] && is_pem_cert "${MYSQL_ATTR_SSL_CA}"; then
    CA_FILE="${MYSQL_ATTR_SSL_CA}"
fi
# 2. Decode AIVEN_CA_CERT_BASE64; convert DER to PEM if needed.
if [ -z "${CA_FILE}" ] && [ -n "${AIVEN_CA_CERT_BASE64:-}" ]; then
    if printf '%s' "${AIVEN_CA_CERT_BASE64}" | base64 -d > /tmp/aiven-ca.pem 2>/dev/null; then
        if ! is_pem_cert /tmp/aiven-ca.pem; then
            # The secret may be a base64-encoded DER certificate; convert it.
            if command -v openssl >/dev/null 2>&1; then
                openssl x509 -inform DER -in /tmp/aiven-ca.pem -out /tmp/aiven-ca-converted.pem 2>/dev/null && \
                    mv /tmp/aiven-ca-converted.pem /tmp/aiven-ca.pem || true
            fi
        fi
        if is_pem_cert /tmp/aiven-ca.pem; then
            CA_FILE=/tmp/aiven-ca.pem
        fi
    fi
fi
# 3. Fall back to the CA certificate bundled with the image (Aiven's), unless
#    DB_SSL=true: then config/database.php uses the system CA bundle, which
#    publicly trusted servers such as TiDB Cloud need.
DB_SSL_ON=0
case "$(printf '%s' "${DB_SSL:-}" | tr '[:upper:]' '[:lower:]')" in
    1|true|yes|on) DB_SSL_ON=1 ;;
esac
if [ -z "${CA_FILE}" ] && [ "${DB_SSL_ON}" = "1" ]; then
    if [ -n "${DB_SSL_CA:-}" ] && is_pem_cert "${DB_SSL_CA}"; then
        echo "[db-tls] DB_SSL=true, using DB_SSL_CA"
    elif is_pem_cert /etc/ssl/certs/ca-certificates.crt; then
        echo "[db-tls] DB_SSL=true, using the system CA bundle"
    else
        echo "[db-tls] WARNING: DB_SSL=true but no CA bundle found; TLS connections will fail."
    fi
fi
if [ -z "${CA_FILE}" ] && [ "${DB_SSL_ON}" != "1" ]; then
    if is_pem_cert /var/www/html/ca.pem; then
        CA_FILE=/var/www/html/ca.pem
    fi
fi
if [ -n "${CA_FILE}" ] && is_pem_cert "${CA_FILE}"; then
    export MYSQL_ATTR_SSL_CA="${CA_FILE}"
else
    unset MYSQL_ATTR_SSL_CA || true
fi

mkdir -p \
    storage/framework/sessions \
    storage/framework/views \
    storage/framework/cache/data \
    storage/logs \
    bootstrap/cache
chown -R www-data:www-data storage bootstrap/cache || true
chmod -R ug+rwx storage bootstrap/cache || true

php artisan package:discover --ansi
php artisan config:cache
# Route and view caches: faster boot of every request. The closure routes
# (web.php "/" and "/up") are serialized by Laravel (SerializableClosure), so
# they do not block route:cache. Like config:cache, a route or view change
# needs a redeploy, which rebuilds both. A failure is reported and the app
# starts uncached (slower, same behavior) instead of not starting at all.
if ! php artisan route:cache; then
    echo "[route-cache] FAILED; serving routes uncached."
    php artisan route:clear || true
fi
if ! php artisan view:cache; then
    echo "[view-cache] FAILED; views compile on first use."
    php artisan view:clear || true
fi

# Run migrations on boot. Aiven Free can idle out, so retry briefly; if the DB
# is still unreachable after the last attempt, fail loudly instead of crashing
# the container without explanation.
attempt=1
max_attempts=5
until php artisan migrate --force; do
    if [ "$attempt" -ge "$max_attempts" ]; then
        echo "FATAL: database migrations failed after $max_attempts attempts."
        echo "Check the DB_* variables and that the database service is reachable."
        exit 1
    fi
    echo "Migration attempt $attempt failed; retrying in 5s..."
    attempt=$((attempt + 1))
    sleep 5
done

php artisan storage:link || true

# Opt-in: set RUN_DEMO_ASSIGN=1 on Render to run the idempotent demo backfill
# (funders, leaders, and the repair of demo titles stored as "???") once on
# boot. A failure is reported but never stops the app from starting.
if [ "${RUN_DEMO_ASSIGN:-0}" = "1" ]; then
    echo "[demo-assign] start"
    if php artisan db:seed --class=DemoProjectAssignmentsSeeder --force; then
        echo "[demo-assign] done"
    else
        echo "[demo-assign] FAILED exit=$?; the app is starting anyway."
    fi
fi

# Opt-in: set RUN_SAMPLE_DATA=1 on Render to add the sample data of project
# RP-2026-101 once on boot (LiveSampleDataSeeder: idempotent, no emails or
# notifications). Remove the variable once the log shows "done". A failure
# is reported but never stops the app from starting.
if [ "${RUN_SAMPLE_DATA:-0}" = "1" ]; then
    echo "[sample-data] start"
    if php artisan db:seed --class=LiveSampleDataSeeder --force; then
        echo "[sample-data] done"
    else
        echo "[sample-data] FAILED exit=$?; the app is starting anyway."
    fi
fi

# Opt-in: set RUN_DOCUMENT_IMPORT=1 on Render (no shell on the free plan) to
# copy document files from their old disk into the database on boot. The
# command is idempotent; remove the variable once the log shows "done".
# A failure is reported but never stops the app from starting.
if [ "${RUN_DOCUMENT_IMPORT:-}" = "1" ]; then
    echo "[document-import] start"
    import_log=/tmp/document-import.log
    if php artisan documents:import-to-database --no-interaction --no-ansi > "${import_log}" 2>&1; then
        import_status=0
    else
        import_status=$?
    fi
    cat "${import_log}"
    if [ "${import_status}" -eq 0 ]; then
        imported=$(sed -n 's/^Imported: \([0-9][0-9]*\).*/\1/p' "${import_log}" | tail -n 1)
        skipped=$(sed -n 's/^Already in the database: \([0-9][0-9]*\).*/\1/p' "${import_log}" | tail -n 1)
        missing=$(sed -n 's/^File missing[^:]*: \([0-9][0-9]*\).*/\1/p' "${import_log}" | tail -n 1)
        echo "[document-import] done imported=${imported:-?} skipped=${skipped:-?} missing=${missing:-?}"
    else
        echo "[document-import] FAILED exit=${import_status}; the app is starting anyway."
    fi
fi

exec apache2-foreground