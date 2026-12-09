#!/bin/sh
# Running sub-agents of every Claude session in a herdr terminal, read from Claude's own files (no hooks).
# Usage: subagents.sh <claude dir>. One line each: terminal, agent id, started (s), then its .meta.json, tab-separated.
# Each session also gets a line: S, terminal, status, statusUpdatedAt (ms), session id, 1 when its last turn ended.
# A sub-agent has ended when its meta says finished, or its transcript's last line ends a turn (end_turn) or is Claude's
# interrupt line (a stopped one is never marked finished). One last written before this Claude process started died with
# an earlier one. An idle session runs nothing in the background, so it is not looked into.
c=$1
for s in "$c"/sessions/*.json; do
  [ -f "$s" ] || continue
  pid=${s##*/}
  pid=${pid%.json}
  case $pid in '' | *[!0-9]*) continue ;; esac
  if [ -r "/proc/$pid/environ" ]; then
    t=$(tr '\0' '\n' <"/proc/$pid/environ" | sed -n 's/^HC_TERMINAL_ID=//p')
  else
    t=$(ps eww -o command= -p "$pid" 2>/dev/null | tr ' ' '\n' | sed -n 's/^HC_TERMINAL_ID=//p' | head -n 1)
  fi
  [ -n "$t" ] || continue
  sid= born= st= at= line=
  # One line without a newline at its end: read it here, so sed ends each field it prints with one.
  IFS= read -r line <"$s" || [ -n "$line" ] || continue
  while IFS='=' read -r k v; do
    case $k in sid) sid=$v ;; born) born=$v ;; st) st=$v ;; at) at=$v ;; esac
  done <<EOF
$(sed -n -e h -e 's/.*"sessionId": *"\([A-Za-z0-9-]*\)".*/sid=\1/p' -e g -e 's/.*"startedAt": *\([0-9]*\).*/born=\1/p' \
  -e g -e 's/.*"status": *"\([a-z]*\)".*/st=\1/p' -e g -e 's/.*"statusUpdatedAt": *\([0-9]*\).*/at=\1/p' <<J
$line
J
)
EOF
  [ -n "$sid" ] || continue
  ended=0
  if [ "$st" != idle ]; then
    # Claude still reports working while background work runs after its turn: the transcript's last turn marker says.
    for f in "$c"/projects/*/"$sid".jsonl; do
      [ -f "$f" ] || continue
      last=$(tail -c 262144 "$f" | grep -o '"subtype":"turn_duration"\|"type":"api-request"\|"text":"\[Request interrupted by user' | tail -n 1)
      case $last in '' | *api-request*) ;; *) ended=1 ;; esac
    done
  fi
  printf 'S\t%s\t%s\t%s\t%s\t%s\n' "$t" "$st" "$at" "$sid" "$ended"
  [ "$st" != idle ] || continue
  born=$((${born:-0} / 1000))
  for d in "$c"/projects/*/"$sid"/subagents; do
    [ -d "$d" ] || continue
    grep -L '"finished": *true' "$d"/agent-*.meta.json 2>/dev/null | while IFS= read -r m; do
      j=${m%.meta.json}.jsonl
      [ -f "$j" ] || continue
      tail -n 1 "$j" | grep -q '"stop_reason":"end_turn"\|"text":"\[Request interrupted by user' && continue
      [ "$(stat -c %Y "$j" 2>/dev/null || stat -f %m "$j")" -ge "$born" ] || continue
      id=${m##*/agent-}
      printf '%s\t%s\t%s\t' "$t" "${id%.meta.json}" "$(stat -c %W "$m" 2>/dev/null || stat -f %B "$m")"
      tr -d '\n' <"$m"
      echo
    done
  done
done
