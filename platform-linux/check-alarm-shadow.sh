#!/bin/sh
# Check packaging without starting a SCADA stack or connecting to any database.
set -eu
cd "$(dirname "$0")/.."
image=${1:?Supply a locally built JSON-SCADA image for the Supervisor smoke test}
unset COMPOSE_PROFILES SHADOW_SOURCE_URI SHADOW_STORE_URI SHADOW_MANIFEST
export JS_JWT_SECRET=unused-compose-validation-only
check_profile() {
    file=$1
    service=$2
    defaults=$(docker compose --env-file /dev/null -f "$file" config --services)
    if printf '%s\n' "$defaults" | grep -Fxq "$service"; then
        echo "$service enabled by default" >&2
        exit 1
    fi
    enabled=$(docker compose --env-file /dev/null -f "$file" --profile alarm-shadow config --services)
    printf '%s\n' "$enabled" | grep -Fxq "$service"
}
check_profile compile-docker/docker-compose.yaml alarm_shadow_compile
check_profile demo-docker/docker-compose.yaml alarm_shadow

# No operator services, installed programs, manifest or network. Test the
# template even when an administrator has explicitly added it to the includes.
docker run --rm -i --pull=never --network none --no-healthcheck \
    --tmpfs /app/json-scada/bin --tmpfs /app/json-scada/conf \
    -v "$PWD/conf-templates/alarm-shadow.ini:/tmp/alarm-shadow.ini:ro" \
    -v "$PWD/conf-templates/alarm-shadow.json:/tmp/example.json:ro" \
    -v "$PWD/platform-windows/service-templates/alarm-shadow/JSON_SCADA_alarm_shadow.xml:/tmp/winsw.xml:ro" \
    --entrypoint /bin/sh "$image" -eu <<'CONTAINER'
unset SHADOW_SOURCE_URI SHADOW_STORE_URI
python3 - <<'PYTHON'
import configparser, json, xml.etree.ElementTree as ET
config = configparser.ConfigParser()
config.read('/tmp/alarm-shadow.ini')
program = config['program:alarm-shadow']
assert not program.getboolean('autostart') and not program.getboolean('autorestart')
assert program.getint('startretries') == 0
assert program['command'].endswith('/bin/alarm-shadow /home/jsonscada/json-scada/conf/alarm-shadow.json')
service = ET.parse('/tmp/winsw.xml')
assert service.findtext('id') == 'JSON_SCADA_alarm_shadow'
assert service.findtext('startmode') == 'Manual' and not service.findall('onfailure')
assert service.findtext('executable') == r'{root}\bin\alarm-shadow.exe'
assert service.findtext('arguments') == r'"{root}\conf\alarm-shadow.json"'
with open('/tmp/example.json') as f:
    manifest = json.load(f)
assert set(manifest) == {'sourceDB', 'sourceSet', 'storeSet', 'bindings'}
assert manifest['sourceSet'] != manifest['storeSet']
assert 1 <= len(manifest['bindings']) <= 64
PYTHON
cat > /tmp/test.conf <<'CONF'
[supervisord]
pidfile=/tmp/test.pid
logfile=/tmp/test.log
[unix_http_server]
file=/tmp/test.sock
[supervisorctl]
serverurl=unix:///tmp/test.sock
[rpcinterface:supervisor]
supervisor.rpcinterface_factory=supervisor.rpcinterface:make_main_rpcinterface
[include]
files=/tmp/alarm-shadow.ini
CONF
supervisord -c /tmp/test.conf
status=$(supervisorctl -c /tmp/test.conf status alarm-shadow || true)
printf '%s\n' "$status"
printf '%s\n' "$status" | grep -Eq '^alarm-shadow[[:space:]]+STOPPED'
supervisorctl -c /tmp/test.conf shutdown
CONTAINER
