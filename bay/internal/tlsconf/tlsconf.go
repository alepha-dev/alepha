// Package tlsconf wires CertMagic in.
//
// Bay writes no TLS or ACME code of its own on purpose: ACME fails *silently*
// and the failure surfaces 90 days later as an expired certificate. CertMagic
// is the library Caddy runs on, and it handles account creation, renewal,
// concurrency, OCSP stapling and Let's Encrypt rate limits.
package tlsconf

import (
	"context"
	"crypto/tls"
	"crypto/x509"
	"encoding/pem"
	"fmt"
	"log/slog"
	"net/http"
	"time"

	"github.com/caddyserver/certmagic"
)

// Options configures certificate management for one Bay instance.
type Options struct {
	// Domains to obtain certificates for.
	Domains []string
	// Email registered with the ACME account (renewal notices).
	Email string
	// CADirectory overrides the ACME directory URL. Empty means Let's Encrypt
	// production. Point it at Pebble for tests, or at LetsEncryptStagingCA
	// before ever touching production — staging has its own, far larger quota.
	CADirectory string
	// TrustedRoots lets the client trust a test CA (Pebble). Never set in
	// production: Pebble's CA private key is public.
	TrustedRoots *x509.CertPool
	// StoragePath is where certificates and the ACME account live.
	StoragePath string
	// HTTPPort / TLSPort move the challenge listeners off 80/443, which is what
	// makes this testable without root.
	HTTPPort int
	TLSPort  int
	// Allow decides whether a hostname may have a certificate issued lazily, at
	// handshake time. This is what makes `*.bay.example.com` work with a single
	// DNS wildcard and no DNS API token: each app gets its own certificate on
	// first request.
	//
	// It is NOT optional. Without it, anyone pointing a DNS name at this machine
	// triggers an issuance attempt, and Let's Encrypt allows only 5 failed
	// validations per hour — a trivial way to lock the whole server out of
	// getting certificates.
	Allow func(host string) bool
	// Skip names the domains Bay holds no certificate for at all, asked at
	// every turn: a domain a front door adopted (#Q4874), which Cloudflare
	// terminates TLS for and whose DNS no longer points here, so an issuance
	// could only fail. A skipped domain is never obtained, never issued on
	// demand and never reported; its stored certificate is left to expire.
	// Nil skips nothing.
	Skip   func(host string) bool
	Logger *slog.Logger
}

// Manager owns the certificate lifecycle.
type Manager struct {
	cfg    *certmagic.Config
	cache  *certmagic.Cache
	issuer *certmagic.ACMEIssuer
	skip   func(string) bool
}

// kept is domains without the ones Skip names, in order.
func (m *Manager) kept(domains []string) []string {
	if m.skip == nil {
		return domains
	}
	out := make([]string, 0, len(domains))
	for _, d := range domains {
		if !m.skip(d) {
			out = append(out, d)
		}
	}
	return out
}

// New builds a Manager and synchronously obtains certificates for Domains.
//
// Synchronous on purpose: if a certificate cannot be obtained, the operator
// must find out now, at startup — not from a browser warning in three months.
func New(ctx context.Context, opts Options) (*Manager, error) {
	if len(opts.Domains) == 0 && opts.Allow == nil {
		return nil, fmt.Errorf("nothing to manage: pass Domains, Allow, or both")
	}

	var cfg *certmagic.Config
	cache := certmagic.NewCache(certmagic.CacheOptions{
		GetConfigForCert: func(certmagic.Certificate) (*certmagic.Config, error) {
			return cfg, nil
		},
	})
	cfg = certmagic.New(cache, certmagic.Config{
		Storage: &certmagic.FileStorage{Path: opts.StoragePath},
	})

	issuer := certmagic.NewACMEIssuer(cfg, certmagic.ACMEIssuer{
		CA:             opts.CADirectory,
		Email:          opts.Email,
		Agreed:         true,
		TrustedRoots:   opts.TrustedRoots,
		AltHTTPPort:    opts.HTTPPort,
		AltTLSALPNPort: opts.TLSPort,
	})
	cfg.Issuers = []certmagic.Issuer{issuer}

	m := &Manager{cfg: cfg, cache: cache, issuer: issuer, skip: opts.Skip}
	if opts.Allow != nil {
		allow := opts.Allow
		cfg.OnDemand = &certmagic.OnDemandConfig{
			DecisionFunc: func(_ context.Context, name string) error {
				if m.skip != nil && m.skip(name) {
					return fmt.Errorf("host %q is served through the front door; Bay holds no certificate for it", name)
				}
				if allow(name) {
					return nil
				}
				// Denied hosts must not reach the CA at all, otherwise a stray
				// DNS record burns the failed-validation quota.
				return fmt.Errorf("host %q is not registered with Bay", name)
			},
		}
	}

	// Known domains are obtained eagerly so a restart never makes the first
	// visitor wait. Unknown ones fall through to on-demand issuance.
	//
	// Failure here is loud but NOT fatal: Bay is the reverse proxy, so refusing
	// to start over one app whose DNS is not ready yet would take every other
	// app down with it. Certificates already in storage keep serving, and
	// on-demand retries the rest on the next handshake.
	domains := m.kept(opts.Domains)
	if len(domains) > 0 {
		if err := cfg.ManageSync(ctx, domains); err != nil {
			if opts.Allow == nil {
				return nil, fmt.Errorf("obtain certificates: %w", err)
			}
			if opts.Logger != nil {
				opts.Logger.Error("some certificates could not be obtained at startup; "+
					"on-demand will retry per request", "domains", domains, "err", err)
			}
		} else if opts.Logger != nil {
			opts.Logger.Info("certificates ready", "domains", domains)
		}
	}
	return m, nil
}

// TLSConfig returns a config whose GetCertificate resolves per SNI.
//
// That callback is why rotating a certificate needs neither a restart nor a
// port handover: a renewal simply changes what the next handshake resolves to.
func (m *Manager) TLSConfig() *tls.Config {
	return m.cfg.TLSConfig()
}

/*
TCPConfig is TLSConfig for a port that is not HTTP (`x-lore.tls`). A client that
sends no SNI gets the certificate of `fallback`, since a broker's clients never
had to name it. No ALPN: a client offering its own protocol would otherwise be
refused for not speaking h2.
*/
func (m *Manager) TCPConfig(fallback string) *tls.Config {
	cfg := m.cfg.TLSConfig()
	cfg.NextProtos = nil
	get := cfg.GetCertificate
	cfg.GetCertificate = func(hello *tls.ClientHelloInfo) (*tls.Certificate, error) {
		if hello.ServerName == "" {
			hello.ServerName = fallback
		}
		return get(hello)
	}
	return cfg
}

// HTTPChallengeHandler wraps a handler so ACME HTTP-01 challenges are answered
// on the plain-HTTP listener, and everything else falls through to Bay's proxy.
func (m *Manager) HTTPChallengeHandler(next http.Handler) http.Handler {
	return m.issuer.HTTPChallengeHandler(next)
}

// Manage adds domains after startup — what happens when a new app is deployed
// with a domain Bay has never seen.
func (m *Manager) Manage(ctx context.Context, domains []string) error {
	domains = m.kept(domains)
	if len(domains) == 0 {
		return nil
	}
	return m.cfg.ManageSync(ctx, domains)
}

/*
Release stops maintaining the certificates of domains (#Q4874): no renewal from
now on, the stored file left to expire. Called when a front door adopts a
domain while Bay runs, so the renewal loop stops trying an ACME challenge that
can no longer reach this machine. What Skip names afterwards is never managed
again.
*/
func (m *Manager) Release(domains []string) {
	subjects := make([]certmagic.SubjectIssuer, 0, len(domains))
	for _, d := range domains {
		subjects = append(subjects, certmagic.SubjectIssuer{Subject: d, IssuerKey: m.issuer.IssuerKey()})
	}
	m.cache.RemoveManaged(subjects)
}

// Expiry is one served domain's certificate as Bay's TLS store holds it.
type Expiry struct {
	Domain   string
	NotAfter time.Time
	Issuer   string
}

/*
Expiries reads the certificate of each of domains from the TLS store, with no
network probe (#Q4441): Bay obtained and renews them, so the store is the
truth. A domain with no certificate stored yet (an on-demand one nobody has
visited, or one whose issuance failed) is left out, and so is one whose file
does not parse. The result follows domains' order.
*/
func (m *Manager) Expiries(ctx context.Context, domains []string) []Expiry {
	issuerKey := m.issuer.IssuerKey()
	out := make([]Expiry, 0, len(domains))
	// An adopted domain's certificate is left to expire on purpose: reporting
	// it would warn about an expiry nobody has to act on.
	for _, domain := range m.kept(domains) {
		raw, err := m.cfg.Storage.Load(ctx, certmagic.StorageKeys.SiteCert(issuerKey, domain))
		if err != nil {
			continue
		}
		block, _ := pem.Decode(raw)
		if block == nil || block.Type != "CERTIFICATE" {
			continue
		}
		leaf, err := x509.ParseCertificate(block.Bytes)
		if err != nil {
			continue
		}
		issuer := leaf.Issuer.CommonName
		if issuer == "" && len(leaf.Issuer.Organization) > 0 {
			issuer = leaf.Issuer.Organization[0]
		}
		out = append(out, Expiry{Domain: domain, NotAfter: leaf.NotAfter, Issuer: issuer})
	}
	return out
}
