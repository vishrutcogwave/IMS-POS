#!/usr/bin/env bash
# Run as root from the private staging directory containing the three uploaded files.
set -Eeuo pipefail
umask 077
step='checking the release'
trap 'rc=$?; printf "Waiter deployment failed while %s (line %s, exit %s)\n" "$step" "$LINENO" "$rc" >&2; exit "$rc"' ERR
cd "$(dirname "$0")"
test "$(id -u)" = 0
stage=$PWD
cleanup() {
    if [[ "$stage" =~ ^/root/waiter-[0-9a-f]{32}$ ]]; then
        rm -f -- "$stage/waiter-service.json" "$stage/google-services.json"
    fi
}
trap cleanup EXIT
sha256sum -c SHA256SUMS
step='checking the running POS service and backend'
systemctl is-active --quiet restaurant-pos.service
target=/opt/restaurant-pos/backend/hearth-pos-1.0.0.jar
test -s "$target"
config=/etc/restaurant-pos/waiter
step='validating the uploaded Firebase files'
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
step='installing private Firebase files'
install -d -m 0700 -o root -g root "$config"
install -m 0600 -o root -g root google-services.json waiter-service.json "$config/"

# systemd reads the root-only originals and provides per-service copies. The
# POS user does not need access to the staging directory or any /etc parent.
step='checking Firebase access through systemd as the POS user'
systemd-run --quiet --wait --pipe --collect --property=User=pos \
    --property="LoadCredential=google-services.json:$config/google-services.json" \
    --property="LoadCredential=waiter-service.json:$config/waiter-service.json" \
    /usr/bin/python3 -c '
import os, pathlib
directory = pathlib.Path(os.environ["CREDENTIALS_DIRECTORY"])
for name in ("google-services.json", "waiter-service.json"):
    if not (directory / name).read_bytes():
        raise SystemExit("Empty systemd credential: " + name)
print("Firebase credential access verified")
'
step='configuring restaurant-pos.service'
install -d -m 0755 /etc/systemd/system/restaurant-pos.service.d
cat > /etc/systemd/system/restaurant-pos.service.d/waiter.conf <<'END'
[Service]
LoadCredential=google-services.json:/etc/restaurant-pos/waiter/google-services.json
LoadCredential=waiter-service.json:/etc/restaurant-pos/waiter/waiter-service.json
Environment=WAITER_FIREBASE_CONFIG=%d/google-services.json
Environment=WAITER_FIREBASE_CREDENTIALS=%d/waiter-service.json
END
chmod 0644 /etc/systemd/system/restaurant-pos.service.d/waiter.conf
step='installing the POS backend'
install -m 0640 -o pos -g pos backend.jar "$target.new"
mv -f "$target.new" "$target"
step='restarting restaurant-pos.service'
systemctl daemon-reload
systemctl restart restaurant-pos.service
step='waiting for the local POS API'
code=
for attempt in $(seq 1 75); do
    code=$(curl -sS -o /dev/null -w '%{http_code}' --max-time 3 http://127.0.0.1:8082/api/auth/me 2>/dev/null || true)
    [ "$code" = 401 ] && break
    sleep 1
done
echo "Backend check HTTP $code (expected 401)"
test "$code" = 401
step='checking Flyway migration 70'
version=$(cd / && sudo -u postgres psql -XAt -v ON_ERROR_STOP=1 -d restaurant_pos -c 'select version from flyway_schema_history where success order by installed_rank desc limit 1')
echo "Migration $version (expected 70)"
test "$version" = 70
step='checking Firebase startup in the new service instance'
systemctl is-active --quiet restaurant-pos.service
invocation=$(systemctl show -p InvocationID --value restaurant-pos.service)
if ! journalctl --no-pager "_SYSTEMD_INVOCATION_ID=$invocation" | grep -F 'Waiter Firebase configuration loaded'; then
    echo 'Check the service log for Firebase configuration before using background alerts.' >&2
    exit 1
fi
step='checking the public waiter API'
code=$(curl -sS -o /dev/null -w '%{http_code}' --max-time 15 https://pos.hiremathwebstudio.in/api/waiter/alerts)
echo "Public waiter API HTTP $code (expected 401)"
test "$code" = 401
echo 'POS backend installed. Verify a real QR order on two phones.'
