#!/bin/bash

JSPATH=~/json-scada
TMPPATH=$JSPATH/tmp
SVGPATH=$JSPATH/svg
mongoConnectionString=$(jq -er '.mongoConnectionString' "$JSPATH/conf/json-scada.json") || exit 1
database=$(jq -er '.mongoDatabaseName' "$JSPATH/conf/json-scada.json") || exit 1

umask 077
mkdir -p "$TMPPATH" || exit 1
stage=$(mktemp -d "$TMPPATH/project.XXXXXXXX") || exit 1
trap 'rm -rf -- "$stage"' EXIT
project_name=${1:-jsproject.zip}

for collection in realtimeData processInstances protocolDriverInstances protocolConnections users roles; do
  mongoexport --uri "$mongoConnectionString" --db "$database" --collection "$collection" --out "$stage/$collection.json" || exit 1
done
# Preserve register BSON types. Runtime and issue collections stay out.
for collection in alarmPhilosophies alarmDefinitions alarmDefinitionRevisions; do
  mongoexport --uri "$mongoConnectionString" --db "$database" --collection "$collection" --jsonFormat=canonical --out "$stage/$collection.json" || exit 1
done

shopt -s nullglob
for display in "$SVGPATH"/*.svg "$SVGPATH"/screen_list.js; do
  if [[ -f "$display" ]]; then
    cp "$display" "$stage/" || exit 1
  fi
done
zip -j "$stage/project.zip" "$stage"/*.json "$stage"/*.js "$stage"/*.svg || exit 1
mv -f -- "$stage/project.zip" "$TMPPATH/${project_name%.zip}.zip"
