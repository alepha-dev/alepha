package proxy

import (
	"net/http"
	"strings"
)

/*
stripEdgeHeaders removes the client and geo headers an edge network sets,
whoever sent them.

Alepha takes the client IP from `cf-connecting-ip` first whenever
`TRUST_PROXY` is on (its default), and reads the visitor's location from the
`cf-ip*`, `cf-region*`, `x-vercel-ip-*` and `cloudfront-viewer-*` headers with
no gate at all. On a listener the world reaches directly, every one of them is
whatever the client chose to send: a forged `cf-connecting-ip` defeats rate
limits, sign-in throttling and the IP an audit records, and a forged
`cf-ipcountry` fakes the session's location.

Bay is the only proxy in front of the app, so the only one that can drop them.
The front-door listener, which only the `cloudflared` replicas reach, keeps
the headers Cloudflare overwrites (keepCloudflareHeaders); every other
listener drops the whole set.
*/
func stripEdgeHeaders(h http.Header) {
	for name := range h {
		if isEdgeHeader(strings.ToLower(name)) {
			h.Del(name)
		}
	}
}

// isEdgeHeader reports whether a lower-case header name is one an edge network
// sets about the client.
func isEdgeHeader(name string) bool {
	switch name {
	case "cf-connecting-ip", "cf-connecting-ipv6", "true-client-ip":
		return true
	}
	for _, prefix := range []string{"cf-ip", "cf-region", "x-vercel-ip-", "cloudfront-viewer-"} {
		if strings.HasPrefix(name, prefix) {
			return true
		}
	}
	return false
}

/*
keepCloudflareHeaders is stripEdgeHeaders for the front-door listener: a
request there came through a Cloudflare Tunnel, and Cloudflare sets
`cf-connecting-ip` and the `cf-ip*` and `cf-region*` geo headers on every
request it forwards. Those stay; the headers other edges set
(`true-client-ip`, `x-vercel-ip-*`, `cloudfront-viewer-*`) and
`cf-connecting-ipv6` (set only with Pseudo IPv4, so a client's own could pass
through) are still dropped.
*/
func keepCloudflareHeaders(h http.Header) {
	for name := range h {
		lower := strings.ToLower(name)
		if isEdgeHeader(lower) && !isCloudflareHeader(lower) {
			h.Del(name)
		}
	}
}

func isCloudflareHeader(name string) bool {
	return name == "cf-connecting-ip" || strings.HasPrefix(name, "cf-ip") || strings.HasPrefix(name, "cf-region")
}
