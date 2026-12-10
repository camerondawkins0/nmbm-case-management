#!/usr/bin/env bash
# Turn staging on while building a feature, and off the rest of the time.
#
#   ./deploy/staging.sh off      # stop paying for staging's database
#   ./deploy/staging.sh on       # start it, and deploy the latest dev
#   ./deploy/staging.sh status   # what's on and what's off right now
#
# Run it from Cloud Shell, signed in as someone who can administer
# nmbm-dev-cms. It only ever touches nmbm-dev-cms: every command names
# that project, and none of them changes gcloud's default project, so a
# shell pointed at production is left pointed at production and nothing
# here reaches it.
#
# Why these two things and nothing else: staging's Cloud SQL instance is
# almost all of its bill, and it charges by the hour whether anyone uses
# it or not. Cloud Run already scales to zero (min instances 0), and the
# registry, secrets and bucket cost cents. Stopping the database
# keeps every row; only the hourly compute charge stops. Disk, backups
# and the instance's IP address are still billed while it's stopped.
#
# The dev trigger is paused while the database is stopped, because a push
# to dev would otherwise build and then fail at the release step, which
# needs the database. GitHub's CI still tests every push either way.

set -euo pipefail

PROJECT=nmbm-dev-cms
REGION=us-west2
SQL_INSTANCE=nmbm-db
SERVICE=nmbm-app
TRIGGER="${TRIGGER:-nmbm-staging}"
BRANCH=dev

g() { gcloud --project="$PROJECT" --quiet "$@"; }
step() { printf '\n==> %s\n' "$*"; }

sql_policy() { g sql instances describe "$SQL_INSTANCE" --format='value(settings.activationPolicy)'; }
sql_state() { g sql instances describe "$SQL_INSTANCE" --format='value(state)'; }
trigger_disabled() {
  local d
  d="$(g builds triggers describe "$TRIGGER" --region="$REGION" --format='value(disabled)')"
  [ "${d,,}" = true ]
}

# gcloud has no "disable trigger" flag. Its documented route is to write
# the trigger out, flip `disabled`, and import it back; import replaces
# the trigger by name, so every other setting (branch, substitutions,
# service account) goes back exactly as it came out.
set_trigger_disabled() {
  local want="$1" file
  file="$(mktemp --suffix=.yaml)"
  g builds triggers describe "$TRIGGER" --region="$REGION" --format=yaml |
    grep -v '^disabled:' > "$file"
  printf 'disabled: %s\n' "$want" >> "$file"
  g builds triggers import --source="$file" --region="$REGION" >/dev/null
  rm -f "$file"
}

status() {
  local policy state min
  policy="$(sql_policy)"
  state="$(sql_state)"
  if [ "$policy" = NEVER ]; then
    echo "Database:  stopped ($state) — not billed by the hour"
  else
    echo "Database:  running ($state, policy $policy) — billed by the hour"
  fi
  if trigger_disabled; then
    echo "Trigger:   $TRIGGER paused — pushes to $BRANCH do not deploy staging"
  else
    echo "Trigger:   $TRIGGER active — every push to $BRANCH deploys staging"
  fi
  # The app costs nothing idle only while it may scale to zero. If someone
  # set _MIN_INSTANCES on the trigger, an instance runs all month.
  min="$(g run services describe "$SERVICE" --region="$REGION" \
    --format='yaml(spec.template.metadata.annotations)' 2>/dev/null |
    sed -n 's/.*minScale.*: *.\{0,1\}\([0-9]*\).*/\1/p')"
  if [ -n "$min" ] && [ "$min" != 0 ]; then
    echo "App:       min instances $min — runs (and bills) even with nobody using it"
  else
    echo "App:       scales to zero — not billed while idle"
  fi
}

off() {
  step "Pausing the $TRIGGER trigger"
  if trigger_disabled; then echo "already paused"; else set_trigger_disabled true; echo "paused"; fi

  step "Stopping Cloud SQL instance $SQL_INSTANCE (a minute or two)"
  if [ "$(sql_policy)" = NEVER ]; then
    echo "already stopped"
  else
    g sql instances patch "$SQL_INSTANCE" --activation-policy=NEVER
  fi

  step "Staging is off"
  status
  echo
  echo "Data is kept. The staging URL will show an error until it's turned on again."
}

on() {
  local deploy="${1:-deploy}"

  step "Starting Cloud SQL instance $SQL_INSTANCE (a minute or two)"
  if [ "$(sql_policy)" = ALWAYS ] && [ "$(sql_state)" = RUNNABLE ]; then
    echo "already running"
  else
    g sql instances patch "$SQL_INSTANCE" --activation-policy=ALWAYS
  fi

  step "Resuming the $TRIGGER trigger"
  if trigger_disabled; then set_trigger_disabled false; echo "resumed"; else echo "already active"; fi

  if [ "$deploy" = deploy ]; then
    # Pushes made while staging was off never built, so what's running is
    # whatever dev was when it was turned off. Catch it up now; the build
    # migrates the database first, the same as any push.
    step "Deploying the latest $BRANCH (the build takes about ten minutes)"
    g builds triggers run "$TRIGGER" --region="$REGION" --branch="$BRANCH" \
      --format='value(metadata.build.logUrl)'
    echo "Follow it at the link above, or Console → Cloud Build → History (region $REGION)."
  fi

  step "Staging is on"
  status
}

case "${1:-}" in
  on) on deploy ;;
  on-no-deploy) on skip ;;
  off) off ;;
  status) status ;;
  *)
    echo "usage: $0 on | off | status | on-no-deploy" >&2
    exit 2
    ;;
esac
