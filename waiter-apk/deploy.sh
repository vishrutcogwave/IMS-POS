#!/usr/bin/env bash
# Run as root from the private staging directory containing the three uploaded files.
set -euo pipefail
umask 077
cd "$(dirname "$0")"
test "$(id -u)" = 0
sha256sum -c SHA256SUMS
systemctl is-active --quiet restaurant-pos.service
target=/opt/restaurant-pos/backend/hearth-pos-1.0.0.jar
test -s "$target"
config=/etc/restaurant-pos/waiter
python3 - <<'PY'
import json, pathlib
app = json.loads(pathlib.Path("google-services.json").read_text())
key = json.loads(pathlib.Path("waiter-service.json").read_text())
project = app["project_info"]["project_id"]
if key.get("type") != "service_account" or key.get("project_id") != project or not key.get("private_key") or not key.get("client_email"):
    raise SystemExit("Use a Firebase service account from the same project")
if not any(c["client_info"]["android_client_info"]["package_name"] == "in.hiremathwebstudio.poswaiter"
           and c.get("api_key") and c["api_key"][0].get("current_key") for c in app["client"]):
    raise SystemExit("Check the Android package name and download the matching google-services.json")
print("Firebase project", project)
PY
install -d -m 0750 -o root -g pos "$config"
install -m 0640 -o root -g pos google-services.json waiter-service.json "$config/"
sudo -u pos test -r "$config/waiter-service.json"
sudo -u pos test -r "$config/google-services.json"
if [[ "$PWD" =~ ^/root/waiter-[0-9a-f]{32}$ ]]; then
    rm -f -- waiter-service.json google-services.json
fi
install -d -m 0755 /etc/systemd/system/restaurant-pos.service.d
cat > /etc/systemd/system/restaurant-pos.service.d/waiter.conf <<'END'
[Service]
Environment=WAITER_FIREBASE_CONFIG=/etc/restaurant-pos/waiter/google-services.json
Environment=WAITER_FIREBASE_CREDENTIALS=/etc/restaurant-pos/waiter/waiter-service.json
END
chmod 0644 /etc/systemd/system/restaurant-pos.service.d/waiter.conf
install -m 0640 -o pos -g pos backend.jar "$target.new"
mv -f "$target.new" "$target"
systemctl daemon-reload
systemctl restart restaurant-pos.service
code=
for attempt in $(seq 1 75); do
    code=$(curl -sS -o /dev/null -w '%{http_code}' --max-time 3 http://127.0.0.1:8082/api/auth/me 2>/dev/null || true)
    [ "$code" = 401 ] && break
    sleep 1
done
echo "Backend check HTTP $code (expected 401)"
test "$code" = 401
version=$(sudo -u postgres psql -XAt -d restaurant_pos -c 'select version from flyway_schema_history where success order by installed_rank desc limit 1')
echo "Migration $version (expected 70)"
test "$version" = 70
systemctl is-active --quiet restaurant-pos.service
invocation=$(systemctl show -p InvocationID --value restaurant-pos.service)
if ! journalctl --no-pager "_SYSTEMD_INVOCATION_ID=$invocation" | grep -F 'Waiter Firebase configuration loaded'; then
    echo 'Check the service log for Firebase configuration before using background alerts.' >&2
    exit 1
fi
code=$(curl -sS -o /dev/null -w '%{http_code}' https://pos.hiremathwebstudio.in/api/waiter/alerts)
echo "Public waiter API HTTP $code (expected 401)"
test "$code" = 401
echo 'POS backend installed. Verify a real QR order on two phones.'
