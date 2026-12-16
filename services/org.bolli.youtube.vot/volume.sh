#!/bin/sh
# Fast BusyBox /bin/sh helper for ducking LG webOS Starfish media pipelines and hardware ADEC inputs.

PCT="${1:-100}"
APP_ID="${2:-org.bolli.youtube}"
STATE="${VOT_VOL_STATE:-/tmp/bolli-vot-vol.state}"
LUNA="${LUNA_SEND:-/usr/bin/luna-send}"

VOL=$(awk -v v="$PCT" 'BEGIN { n = int(v + 0.5); if (n < 0) n = 0; if (n > 100) n = 100; print n }')
MUTED="false"
if [ "$VOL" -le 0 ]; then
    MUTED="true"
fi

P_TMP="/tmp/bolli-vot-p.$$"
A_TMP="/tmp/bolli-vot-a.$$"
"$LUNA" -n 1 luna://com.webos.media/getActivePipelines '{}' >"$P_TMP" 2>/dev/null &
"$LUNA" -n 1 luna://com.webos.service.audiooutput/audio/getStatus '{}' >"$A_TMP" 2>/dev/null &
wait

P_JSON=$(cat "$P_TMP" 2>/dev/null)
A_JSON=$(cat "$A_TMP" 2>/dev/null)
rm -f "$P_TMP" "$A_TMP"

CUR_TARGETS=$(awk -v appId="$APP_ID" -v pjson="$P_JSON" -v ajson="$A_JSON" '
function jstr(obj, key,    pat, rest, idx) {
    pat = "\"" key "\"[ \t]*:[ \t]*\""
    if (!match(obj, pat)) return ""
    rest = substr(obj, RSTART + RLENGTH)
    idx = index(rest, "\"")
    return idx > 0 ? substr(rest, 1, idx - 1) : ""
}
BEGIN {
    s = pjson
    gsub(/"resource"[ \t]*:[ \t]*\[[^\]]*\]/, "", s)
    np = split(s, objs, /\}[ \t]*,[ \t]*\{/)
    na = 0; nm = 0
    for (i = 1; i <= np; i++) {
        o = objs[i]
        id = jstr(o, "id")
        if (id == "") continue
        typ = jstr(o, "type")
        aid = jstr(o, "currentAppId")
        if (aid == "") aid = jstr(o, "appId")
        if (aid == appId) {
            if (!seenA[id]++) byApp[++na] = id
            continue
        }
        if (typ == "tv" || typ == "vtclient" || typ == "avconnector" || index(aid, "com.webos.app.hdmi") == 1) continue
        if (typ == "media" || typ == "video") {
            if (!seenM[id]++) byMedia[++nm] = id
        }
    }
    if (na > 0) {
        for (i = 1; i <= na; i++) print "M " byApp[i]
    } else {
        for (i = 1; i <= nm; i++) print "M " byMedia[i]
    }

    as = ajson
    naObjs = split(as, aobjs, /\{/)
    for (i = 1; i <= naObjs; i++) {
        o = aobjs[i]
        src = jstr(o, "source")
        snk = jstr(o, "sink")
        if (src == "" || snk == "") continue
        lsrc = tolower(src)
        if (lsrc ~ /^(amixer|pcm|alsa|pulse|system|tts|bt|hdmi|atv|dtv)/) continue
        if (!(lsrc ~ /^(adec|media)/)) continue
        key = src " " snk
        if (!seenIn[key]++) print "A " key
    }
}
')

PREV_TARGETS=""
if [ -f "$STATE" ]; then
    PREV_TARGETS=$(cat "$STATE" 2>/dev/null)
fi

if [ "$VOL" -lt 100 ]; then
    MERGED=$(printf "%s\n%s\n" "$CUR_TARGETS" "$PREV_TARGETS" | awk 'NF && !seen[$0]++')
    if [ -n "$MERGED" ]; then
        printf "%s\n" "$MERGED" >"$STATE" 2>/dev/null || true
    fi
    TARGETS="$CUR_TARGETS"
else
    TARGETS=$(printf "%s\n%s\n" "$CUR_TARGETS" "$PREV_TARGETS" | awk 'NF && !seen[$0]++')
    rm -f "$STATE"
fi

APPLIED=0
if [ -n "$TARGETS" ]; then
    APPLIED=$(printf "%s\n" "$TARGETS" | awk 'NF { c++ } END { print c + 0 }')
    OLD_IFS="$IFS"
    IFS='
'
    for line in $TARGETS; do
        IFS="$OLD_IFS"
        set -- $line
        kind="$1"
        arg1="$2"
        arg2="$3"
        if [ "$kind" = "M" ] && [ -n "$arg1" ]; then
            "$LUNA" -n 1 luna://com.webos.media/setVolume "{\"mediaId\":\"$arg1\",\"volume\":$VOL,\"ease\":{\"duration\":50,\"type\":\"Linear\"}}" >/dev/null 2>&1 &
            "$LUNA" -n 1 luna://com.webos.media/setAudioMute "{\"mediaId\":\"$arg1\",\"isMuteOn\":$MUTED}" >/dev/null 2>&1 &
        elif [ "$kind" = "A" ] && [ -n "$arg1" ] && [ -n "$arg2" ]; then
            "$LUNA" -n 1 luna://com.webos.service.audiooutput/audio/setInputVolume "{\"source\":\"$arg1\",\"sink\":\"$arg2\",\"volume\":$VOL}" >/dev/null 2>&1 &
            "$LUNA" -n 1 luna://com.webos.service.audiooutput/audio/mute "{\"source\":\"$arg1\",\"sink\":\"$arg2\",\"mute\":$MUTED}" >/dev/null 2>&1 &
        fi
        IFS='
'
    done
    IFS="$OLD_IFS"
    wait
fi

printf '{"ok":true,"applied":%d,"volume":%d,"muted":%s}\n' "$APPLIED" "$VOL" "$MUTED"
