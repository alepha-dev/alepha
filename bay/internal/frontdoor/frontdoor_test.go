package frontdoor

import "testing"

func TestTheListenerAndTheIngressNameTheGatewayByIP(t *testing.T) {
	if ListenAddr() != "10.254.254.1:7880" {
		t.Fatalf("listen addr %s", ListenAddr())
	}
	// Never localhost, which may resolve to ::1, and never the host network.
	if Origin() != "http://10.254.254.1:7880" {
		t.Fatalf("origin %s", Origin())
	}
}
