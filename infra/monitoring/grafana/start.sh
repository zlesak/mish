#!/bin/sh
# Grafana with our provisioning. A contact point is added only when it has an address: without one nothing is sent and
# Grafana still starts (an empty address in a provisioning file would stop it).
set -eu
target=/tmp/provisioning
rm -rf "$target"
cp -R /etc/mish/provisioning "$target"
mkdir -p "$target/plugins"
# Grafana does not expand variables inside a rule's query, so the rules are filled in here.
rules="$target/alerting/rules.yaml"
for name in MONITORING_BACKUP_MAX_AGE MONITORING_CERT_MIN_SECONDS MONITORING_DENIED_MAX MONITORING_DISK_MIN_FREE \
  MONITORING_ERRORS_MIN MONITORING_EVAL_INTERVAL MONITORING_FOR_LONG MONITORING_FOR_SHORT MONITORING_FOR \
  MONITORING_LOGIN_ERRORS_MAX MONITORING_WINDOW; do
  eval "value=\${$name:?$name is not set}"
  case "$value" in *[!0-9a-z.]*) echo "$name: '$value' is not a number or a duration" >&2; exit 1 ;; esac
  sed -i "s/\$$name/$value/g" "$rules"
done
policy=no
if [ -n "${MONITORING_ALERT_WEBHOOK_URL:-}" ]; then
  cp /etc/mish/contact-points/webhook.yaml "$target/alerting/"
  policy=yes
fi
if [ -n "${MONITORING_ALERT_EMAIL:-}" ]; then
  cp /etc/mish/contact-points/email.yaml "$target/alerting/"
  policy=yes
fi
if [ "$policy" = yes ]; then cp /etc/mish/contact-points/policies.yaml "$target/alerting/"; fi
exec /run.sh
