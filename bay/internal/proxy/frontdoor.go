package proxy

import (
	"context"
	"net/http"
	"net/http/httputil"
	"net/url"
)

/*
The front door (epic #E200): the listener only `cloudflared` reaches, on the
gateway of a Docker network Bay owns (internal/frontdoor).

It routes exactly like the public proxy, by Host, with the same statics,
`_headers`, hold page and operational 404s: it is the same Proxy, reached
through FrontDoor. What differs is what the app is told:

  - the request came over HTTPS: Cloudflare terminated TLS at its edge and
    the tunnel is encrypted, so `X-Forwarded-Proto` is `https`, and nothing
    redirects to an HTTPS listener the host may no longer have;
  - the client is who Cloudflare says: `cf-connecting-ip` and the `cf-ip*` and
    `cf-region*` geo headers are kept (Cloudflare overwrites them), and
    `X-Forwarded-For` is `cf-connecting-ip` alone.
*/

type frontDoorKey struct{}

// FrontDoor is the handler of the front-door listener.
func (p *Proxy) FrontDoor() http.Handler {
	return http.HandlerFunc(func(w http.ResponseWriter, r *http.Request) {
		p.ServeHTTP(w, r.WithContext(context.WithValue(r.Context(), frontDoorKey{}, true)))
	})
}

// viaFrontDoor reports whether a request arrived on the front-door listener.
func viaFrontDoor(r *http.Request) bool {
	v, _ := r.Context().Value(frontDoorKey{}).(bool)
	return v
}

/*
frontDoorProxy is the reverse proxy of the front-door listener.

`Rewrite`, never `Director`: after a Director, ReverseProxy appends the peer it
read the request from to `X-Forwarded-For`, and the peer here is a
`cloudflared` replica on the bridge, so the app (or a stack service that reads
the last entry) would see `<client>, 10.254.254.x`. With Rewrite the outbound
request starts with no forwarding headers at all, and gets exactly the ones set
here.
*/
func frontDoorProxy(target *url.URL) *httputil.ReverseProxy {
	return &httputil.ReverseProxy{Rewrite: func(pr *httputil.ProxyRequest) {
		pr.SetURL(target)
		// SetURL points Host at the target; the app routes and builds URLs
		// from the Host the visitor asked for.
		pr.Out.Host = pr.In.Host
		h := pr.Out.Header
		h.Set("X-Forwarded-Proto", "https")
		h.Set("X-Forwarded-Host", pr.In.Host)
		h.Set("X-Request-Id", newRequestID())
		keepCloudflareHeaders(h)
		if ip := h.Get("Cf-Connecting-Ip"); ip != "" {
			h.Set("X-Forwarded-For", ip)
		} else {
			// No client address from Cloudflare: say nothing rather than
			// name the replica as the visitor.
			h.Del("X-Forwarded-For")
		}
	}}
}
