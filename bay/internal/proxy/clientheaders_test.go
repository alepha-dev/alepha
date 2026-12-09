package proxy

import (
	"net"
	"net/http"
	"net/http/httptest"
	"strconv"
	"strings"
	"testing"
)

// appEchoingEdgeHeaders starts a stand-in app that answers with every edge
// header it received, one per line.
func appEchoingEdgeHeaders(t *testing.T, port int) {
	t.Helper()
	l, err := net.Listen("tcp", net.JoinHostPort("127.0.0.1", strconv.Itoa(port)))
	if err != nil {
		t.Fatal(err)
	}
	srv := &httptest.Server{
		Listener: l,
		Config: &http.Server{Handler: http.HandlerFunc(
			func(w http.ResponseWriter, r *http.Request) {
				var seen []string
				for name, values := range r.Header {
					if isEdgeHeader(strings.ToLower(name)) {
						seen = append(seen, name+"="+strings.Join(values, ","))
					}
				}
				_, _ = w.Write([]byte(strings.Join(seen, "\n")))
			})},
	}
	srv.Start()
	t.Cleanup(srv.Close)
}

// forgedEdgeHeaders is one of each header an edge network sets about the
// client, as a visitor reaching Bay directly could send them.
var forgedEdgeHeaders = []string{
	"Cf-Connecting-Ip",
	"Cf-Connecting-Ipv6",
	"True-Client-Ip",
	"Cf-Ipcountry",
	"Cf-Ipcity",
	"Cf-Ipcontinent",
	"Cf-Iplatitude",
	"Cf-Iplongitude",
	"Cf-Postal-Code-Not-Edge", // not an edge header: must survive
	"Cf-Region",
	"Cf-Region-Code",
	"X-Vercel-Ip-Country",
	"X-Vercel-Ip-City",
	"X-Vercel-Ip-Latitude",
	"Cloudfront-Viewer-Country",
	"Cloudfront-Viewer-Address",
}

func TestNoForgedEdgeHeaderReachesTheApp(t *testing.T) {
	port := freePort(t)
	appEchoingEdgeHeaders(t, port)
	p := newTestProxy(t)

	req := httptest.NewRequest(http.MethodGet, "/", nil)
	for _, name := range forgedEdgeHeaders {
		req.Header.Set(name, "1.2.3.4")
	}
	rec := httptest.NewRecorder()
	p.forward(rec, req, appAt(port))

	if rec.Code != http.StatusOK {
		t.Fatalf("status %d", rec.Code)
	}
	if got := rec.Body.String(); got != "" {
		t.Fatalf("forged edge headers reached the app:\n%s", got)
	}
}

func TestIsEdgeHeaderLeavesOtherHeadersAlone(t *testing.T) {
	for _, name := range []string{"cf-ray", "cf-visitor", "cookie", "x-forwarded-for", "cf-postal-code-not-edge"} {
		if isEdgeHeader(name) {
			t.Errorf("%s is not an edge client header", name)
		}
	}
}
