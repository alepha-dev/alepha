package tlsconf

import (
	"context"
	"crypto/ecdsa"
	"crypto/elliptic"
	"crypto/rand"
	"crypto/x509"
	"crypto/x509/pkix"
	"encoding/pem"
	"math/big"
	"strings"
	"testing"
	"time"

	"github.com/caddyserver/certmagic"
)

// TestSkipHoldsNoCertificate pins #Q4874: a domain a front door adopted is
// never obtained, never issued on demand and never reported, and Release
// stops the maintenance of one Bay already held.
func TestSkipHoldsNoCertificate(t *testing.T) {
	ctx := context.Background()
	adopted := map[string]bool{"app.example.com": true}
	m, err := New(ctx, Options{
		StoragePath: t.TempDir(),
		// Obtained at startup if it were not skipped: the CA is unreachable,
		// so an attempt would fail New's eager pass loudly.
		Domains:     []string{"app.example.com"},
		Allow:       func(string) bool { return true },
		Skip:        func(d string) bool { return adopted[d] },
		CADirectory: "https://ca.invalid/directory",
	})
	if err != nil {
		t.Fatal(err)
	}
	if err := m.Manage(ctx, []string{"app.example.com"}); err != nil {
		t.Fatalf("a skipped domain reached the CA: %v", err)
	}
	if err := m.cfg.OnDemand.DecisionFunc(ctx, "app.example.com"); err == nil ||
		!strings.Contains(err.Error(), "front door") {
		t.Fatalf("on-demand issuance allowed for an adopted domain: %v", err)
	}
	if err := m.cfg.OnDemand.DecisionFunc(ctx, "other.example.com"); err != nil {
		t.Fatalf("on-demand refused a domain nobody adopted: %v", err)
	}

	// A certificate Bay held before the domain was adopted: reported until
	// then, managed in the cache, and released.
	certPEM, keyPEM := selfSignedPair(t, "app.example.com", time.Now().Add(60*24*time.Hour))
	issuerKey := m.issuer.IssuerKey()
	for key, raw := range map[string][]byte{
		certmagic.StorageKeys.SiteCert(issuerKey, "app.example.com"):       certPEM,
		certmagic.StorageKeys.SitePrivateKey(issuerKey, "app.example.com"): keyPEM,
		certmagic.StorageKeys.SiteMeta(issuerKey, "app.example.com"):       []byte("{}"),
	} {
		if err := m.cfg.Storage.Store(ctx, key, raw); err != nil {
			t.Fatal(err)
		}
	}
	if got := m.Expiries(ctx, []string{"app.example.com"}); len(got) != 0 {
		t.Fatalf("an adopted domain's expiry was reported: %+v", got)
	}
	delete(adopted, "app.example.com")
	if got := m.Expiries(ctx, []string{"app.example.com"}); len(got) != 1 {
		t.Fatalf("want the expiry of a domain nobody adopted, got %+v", got)
	}
	if _, err := m.cfg.CacheManagedCertificate(ctx, "app.example.com"); err != nil {
		t.Fatal(err)
	}
	if n := len(m.cache.AllMatchingCertificates("app.example.com")); n != 1 {
		t.Fatalf("want the certificate cached, got %d", n)
	}
	m.Release([]string{"app.example.com"})
	if n := len(m.cache.AllMatchingCertificates("app.example.com")); n != 0 {
		t.Fatalf("a released certificate is still maintained: %d in the cache", n)
	}
}

func selfSignedPair(t *testing.T, domain string, notAfter time.Time) (certPEM, keyPEM []byte) {
	t.Helper()
	key, err := ecdsa.GenerateKey(elliptic.P256(), rand.Reader)
	if err != nil {
		t.Fatal(err)
	}
	tmpl := &x509.Certificate{
		SerialNumber: big.NewInt(2),
		Subject:      pkix.Name{CommonName: domain},
		DNSNames:     []string{domain},
		NotBefore:    notAfter.Add(-90 * 24 * time.Hour),
		NotAfter:     notAfter,
	}
	der, err := x509.CreateCertificate(rand.Reader, tmpl, tmpl, &key.PublicKey, key)
	if err != nil {
		t.Fatal(err)
	}
	keyDER, err := x509.MarshalECPrivateKey(key)
	if err != nil {
		t.Fatal(err)
	}
	return pem.EncodeToMemory(&pem.Block{Type: "CERTIFICATE", Bytes: der}),
		pem.EncodeToMemory(&pem.Block{Type: "EC PRIVATE KEY", Bytes: keyDER})
}
