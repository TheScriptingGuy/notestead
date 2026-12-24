#!/bin/sh
# Entrypoint of the Notestead `web` image (ADR-0002 §Configuration, ADR-0006). It checks the environment, derives
# JOPLIN_SERVER_HOST's default from JOPLIN_SERVER_PUBLIC_URL, then runs Caddy on /etc/caddy/Caddyfile, which reads
# these variables as {$VAR}. Caddy substitutes them before parsing, so a value must not carry Caddyfile syntax.
set -eu

fail() {
	printf 'notestead-web: %s\n' "$1" >&2
	exit 64
}

# Refuses whitespace, braces, quotes, backslashes and '#': they would change the Caddyfile's tokens. Whitespace has its
# own bracket expression: shellcheck reads a named class inside a longer one as a mistake (SC2101).
plain() {
	case $2 in
		*[[:space:]]* | *[{}\"\'\`\\#]*) fail "$1 must not contain whitespace, braces, quotes, backslashes or '#'" ;;
	esac
}

http_url() {
	case $2 in
		http://?* | https://?*) ;;
		*) fail "$1 must be an http:// or https:// URL" ;;
	esac
	plain "$1" "$2"
}

# Sets $stripped to $1 without its trailing '/'s.
strip_trailing_slashes() {
	stripped=$1
	while :; do
		case $stripped in
			*/) stripped=${stripped%/} ;;
			*) break ;;
		esac
	done
}

# The host[:port] that upstream's isValidOrigin compares: WHATWG URL.host (lower case, no default port). WHATWG
# lower-cases ASCII only, so tr runs in the C locale, where [:upper:] is exactly A-Z whatever the container's locale.
url_host() {
	rest=${1#*://}
	authority=$(printf '%s' "${rest%%/*}" | LC_ALL=C tr '[:upper:]' '[:lower:]')
	case $1 in
		[Hh][Tt][Tt][Pp][Ss]://*) authority=${authority%:443} ;;
		*) authority=${authority%:80} ;;
	esac
	printf '%s' "$authority"
}

JOPLIN_SERVER_URL=${JOPLIN_SERVER_URL:-}
JOPLIN_SERVER_PUBLIC_URL=${JOPLIN_SERVER_PUBLIC_URL:-}
[ -n "$JOPLIN_SERVER_URL" ] || fail 'JOPLIN_SERVER_URL is required: the direct address of your Joplin Server, e.g. http://192.168.1.10:22300'
[ -n "$JOPLIN_SERVER_PUBLIC_URL" ] || fail "JOPLIN_SERVER_PUBLIC_URL is required: your Joplin Server's APP_BASE_URL"
http_url JOPLIN_SERVER_URL "$JOPLIN_SERVER_URL"
# http://host:22300/ is the same server as http://host:22300, but Caddy refuses an upstream address with a path, so
# trailing '/'s are removed (as for JOPLIN_SERVER_PUBLIC_URL); the result is checked again.
strip_trailing_slashes "$JOPLIN_SERVER_URL"
JOPLIN_SERVER_URL=$stripped
http_url JOPLIN_SERVER_URL "$JOPLIN_SERVER_URL"
case ${JOPLIN_SERVER_URL#*://} in
	*[@?#]* | */?*) fail 'JOPLIN_SERVER_URL must be scheme://host[:port], without credentials, path or query' ;;
esac
http_url JOPLIN_SERVER_PUBLIC_URL "$JOPLIN_SERVER_PUBLIC_URL"
case ${JOPLIN_SERVER_PUBLIC_URL#*://} in
	*[@?#]*) fail 'JOPLIN_SERVER_PUBLIC_URL must not contain credentials, a query or a fragment' ;;
esac
strip_trailing_slashes "$JOPLIN_SERVER_PUBLIC_URL"
JOPLIN_SERVER_PUBLIC_URL=$stripped
http_url JOPLIN_SERVER_PUBLIC_URL "$JOPLIN_SERVER_PUBLIC_URL"

JOPLIN_SERVER_HOST=${JOPLIN_SERVER_HOST:-$(url_host "$JOPLIN_SERVER_PUBLIC_URL")}
case $JOPLIN_SERVER_HOST in
	'' | *[!]A-Za-z0-9.:[-]*) fail "JOPLIN_SERVER_HOST must be a host[:port] (got '$JOPLIN_SERVER_HOST')" ;;
esac

COEP=${COEP:-credentialless}
case $COEP in
	credentialless | require-corp) ;;
	*) fail "COEP must be credentialless or require-corp (got '$COEP')" ;;
esac

TRUSTED_PROXIES=${TRUSTED_PROXIES:-}
CLIENT_IP_HEADER=${CLIENT_IP_HEADER:-}
case $TRUSTED_PROXIES in
	*[!0-9A-Za-z.:/_\ ]*) fail 'TRUSTED_PROXIES must be IP addresses or CIDR ranges separated by spaces' ;;
esac
case $CLIENT_IP_HEADER in
	*[!A-Za-z0-9-]*) fail 'CLIENT_IP_HEADER must be a single header name, e.g. CF-Connecting-IP' ;;
esac
if [ -n "$CLIENT_IP_HEADER" ] && [ -z "$TRUSTED_PROXIES" ]; then
	fail 'CLIENT_IP_HEADER is only read from TRUSTED_PROXIES; set both or neither'
fi

# The opt-in plugin repackager (ADR-0011). Unset, empty or exactly `off`: the "turned off" page. Exactly `on`: the tool. Any other
# value is refused, compared exactly (no case folding, no trimming), so a typo never leaves the tool in the wrong state.
PLUGIN_REPACKAGER=${PLUGIN_REPACKAGER:-}
case $PLUGIN_REPACKAGER in
	'' | off) PLUGIN_REPACKAGER_MODE=off ;;
	on) PLUGIN_REPACKAGER_MODE=on ;;
	*) fail "PLUGIN_REPACKAGER must be on or off (got '$PLUGIN_REPACKAGER')" ;;
esac

# The opt-in Data API gateway (ADR-0003 A14 §1, §2): the same exact comparison. `true` publishes /api/* to the supervisor.
DATA_API_GATEWAY=${DATA_API_GATEWAY:-}
case $DATA_API_GATEWAY in
	'' | false) DATA_API_GATEWAY_MODE=off ;;
	true) DATA_API_GATEWAY_MODE=on ;;
	*) fail "DATA_API_GATEWAY must be true or false (got '$DATA_API_GATEWAY')" ;;
esac

# The opt-in MCP route (ADR-0004 R-M4 §6, R-S1b §1, §3): MCP_ENABLED takes the gateway's values and puts /mcp -> headless:8090 on the
# public listener. MCP_PUBLIC (same values) lets a peer in TRUSTED_PROXIES (the tunnel) use it; it needs MCP_ENABLED=true, because an
# operator who sets it expects MCP through the tunnel and a silent no-op would leave them debugging a 404. MCP_ROUTE_MODE is
# off, lan (trusted peers get the static 404) or public.
MCP_ENABLED=${MCP_ENABLED:-}
MCP_PUBLIC=${MCP_PUBLIC:-}
case $MCP_ENABLED in
	'' | false) mcp_enabled=off ;;
	true) mcp_enabled=on ;;
	*) fail "MCP_ENABLED must be true or false (got '$MCP_ENABLED')" ;;
esac
case $MCP_PUBLIC in
	'' | false) mcp_public=off ;;
	true) mcp_public=on ;;
	*) fail "MCP_PUBLIC must be true or false (got '$MCP_PUBLIC')" ;;
esac
if [ "$mcp_public" = on ] && [ "$mcp_enabled" != on ]; then
	fail 'MCP_PUBLIC=true needs MCP_ENABLED=true'
fi
if [ "$mcp_enabled" = off ]; then
	MCP_ROUTE_MODE=off
elif [ "$mcp_public" = on ]; then
	MCP_ROUTE_MODE=public
else
	MCP_ROUTE_MODE=lan
fi

export MCP_ROUTE_MODE DATA_API_GATEWAY_MODE JOPLIN_SERVER_URL JOPLIN_SERVER_PUBLIC_URL JOPLIN_SERVER_HOST COEP TRUSTED_PROXIES CLIENT_IP_HEADER PLUGIN_REPACKAGER_MODE
printf 'notestead-web: /joplin-server/api/* -> %s with Host %s; COEP %s; trusted proxies: %s; plugin repackager: %s; data api gateway: %s; mcp route: %s\n' \
	"$JOPLIN_SERVER_URL" "$JOPLIN_SERVER_HOST" "$COEP" "${TRUSTED_PROXIES:-none}" "$PLUGIN_REPACKAGER_MODE" "$DATA_API_GATEWAY_MODE" "$MCP_ROUTE_MODE" >&2
exec caddy run --config /etc/caddy/Caddyfile --adapter caddyfile
